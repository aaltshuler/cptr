import { coverUrl } from "./covers.js";
import type { PickerBook } from "./notebook.js";
import { isControlResult, type Control, type Selection } from "./selection.js";

type Row = {
  asin: string;
  search: string;
  element: HTMLTableRowElement;
  checkbox: HTMLInputElement;
};

function normalize(input: string) {
  return input
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function cover(id?: string) {
  const slot = document.createElement("span");
  slot.className = "cover";
  slot.setAttribute("aria-hidden", "true");
  const url = coverUrl(id);
  if (!url) return slot;

  const image = document.createElement("img");
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.referrerPolicy = "no-referrer";
  image.draggable = false;
  image.onerror = () => image.remove();
  image.onload = () => {
    if (image.naturalWidth <= 1 || image.naturalHeight <= 1) image.remove();
    else image.className = "loaded";
  };
  image.src = url;
  slot.append(image);
  return slot;
}

function bookRow({ asin, title, author, coverId }: PickerBook): Row {
  const element = document.createElement("tr");
  element.className = "book";
  const heading = document.createElement("th");
  heading.scope = "row";
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.className = "lq-check";
  checkbox.type = "checkbox";
  checkbox.value = asin;
  const name = document.createElement("span");
  name.textContent = title || asin;
  label.append(checkbox, cover(coverId), name);
  heading.append(label);
  const by = document.createElement("td");
  by.className = "author";
  by.id = "author-" + asin;
  by.textContent = author || "Unknown author";
  const edition = document.createElement("td");
  edition.className = "asin lq-meta lq-numeric";
  edition.id = "edition-" + asin;
  edition.textContent = asin;
  checkbox.setAttribute("aria-describedby", by.id + " " + edition.id);
  element.append(heading, by, edition);
  return {
    asin,
    search: normalize([title, author, asin].join(" ")),
    element,
    checkbox,
  };
}

export function initPicker() {
  const el = (id: string) => document.getElementById(id)!;
  const button = (id: string) => el(id) as HTMLButtonElement;
  const filter = el("filter") as HTMLInputElement;
  const fullSync = el("fullSync") as HTMLInputElement;
  let rows: Row[] = [];
  let shown: Row[] = [];
  let unavailable: string[] = [];
  let loaded = false;
  let loading = false;
  let online = false;
  let pending = false;
  let running = false;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let saved: Selection | undefined;
  let all = false;
  let selectedOnly = false;
  const chosen = new Set<string>();

  function dirty() {
    if (saved === undefined) return false;
    if (all || saved === null) return all !== (saved === null);
    return chosen.size !== saved.length || saved.some((id) => !chosen.has(id));
  }

  function restore() {
    all = saved === null;
    chosen.clear();
    for (const id of saved ?? []) chosen.add(id);
    selectedOnly = false;
  }

  function selectAvailable() {
    if (all) chosen.clear();
    all = false;
    for (const row of rows) chosen.add(row.asin);
  }

  function render() {
    const locked = !loaded || !online || running || pending;
    const changed = dirty();
    const terms = normalize(filter.value || "").split(" ");
    shown = [];
    let count = 0;
    const missing = new Set(chosen);
    for (const row of rows) {
      const checked = all || chosen.has(row.asin);
      row.checkbox.checked = checked;
      row.checkbox.disabled = locked;
      if (checked) count++;
      missing.delete(row.asin);
      row.element.hidden =
        (selectedOnly && !checked) ||
        !terms.every((term) => row.search.includes(term));
      if (!row.element.hidden) shown.push(row);
    }
    unavailable = all ? [] : [...missing];
    el("missing").hidden = !unavailable.length;
    el("missingText").textContent =
      unavailable.length === 1
        ? "One selected book is unavailable. It will be skipped."
        : unavailable.length +
          " selected books are unavailable. They will be skipped.";
    button("removeMissing").disabled = locked;
    button("allBooks").disabled = button("chooseBooks").disabled = locked;
    button("allBooks").setAttribute("aria-pressed", String(all));
    button("chooseBooks").setAttribute(
      "aria-pressed",
      String(saved !== undefined && !all),
    );
    button("selectedOnly").disabled = !loaded || all || saved === undefined;
    button("selectedOnly").setAttribute("aria-pressed", String(selectedOnly));
    filter.disabled = !loaded;
    button("refresh").disabled = loading || running || pending;
    el("total").textContent = loaded ? String(rows.length) : "";
    el("matchCount").textContent = loaded
      ? shown.length + (shown.length === 1 ? " book" : " books") + " shown"
      : "";
    button("selectAll").disabled =
      locked || !rows.length || (!all && count === rows.length);
    button("selectNone").disabled =
      locked || (!all && !chosen.size && !selectedOnly);
    el("matches").hidden =
      !loaded || !shown.length || shown.length === rows.length;
    button("selectMatches").disabled =
      locked || all || shown.every((row) => chosen.has(row.asin));
    button("clearMatches").disabled =
      locked || (!all && shown.every((row) => !chosen.has(row.asin)));
    if (loaded) {
      el("libraryStatus").hidden = shown.length > 0;
      el("libraryStatus").textContent = !rows.length
        ? "No books found in Kindle Notebook."
        : selectedOnly && count === 0
          ? "No books selected. Turn off Selected only to see your library."
          : "No books match your search.";
    }
    el("changes").hidden = !changed;
    button("save").disabled = button("discard").disabled = locked || !changed;
    fullSync.disabled =
      button("preview").disabled =
      button("sync").disabled =
        locked || changed || !count;
    el("syncLabel").textContent = all ? "Sync all" : "Sync selected";
    el("scope").textContent =
      saved === undefined
        ? online
          ? "Loading settings…"
          : "Settings unavailable"
        : !loaded
          ? all
            ? "All books"
            : "Selected books"
          : all
            ? "All " + rows.length + (rows.length === 1 ? " book" : " books")
            : count + " of " + rows.length + " selected";
    el("scopeHint").textContent =
      saved === undefined
        ? ""
        : all
          ? "Includes future books. Use Select all for a fixed list of current books."
          : !chosen.size
            ? "Check the books you want. Saving an empty list pauses sync."
            : "Only checked books will sync. New books start unchecked.";
  }

  function notice(message: string, error = false) {
    const status = el("syncStatus");
    status.textContent = message;
    status.toggleAttribute("data-error", error);
    status.toggleAttribute("data-running", running);
  }

  async function control(command: Control) {
    if (pending) return;
    clearTimeout(poll);
    pending = true;
    if (command.type !== "status") render();
    try {
      const result: unknown = await chrome.runtime.sendMessage({
        action: "control",
        command,
      });
      if (!isControlResult(result))
        throw new Error("Reload the extension and reconnect the helper.");
      if ("error" in result) throw new Error(result.error);
      online = true;
      if (command.type === "sync") fullSync.checked = false;
      const keepDraft = dirty() && command.type === "status";
      saved = result.selection;
      if (!keepDraft) {
        // Status polls must not reset a user's view of the shelf.
        const oldFilter = selectedOnly;
        restore();
        selectedOnly = oldFilter && !all;
      }
      el("destination").textContent = result.destination;
      running = result.job?.state === "running";
      if (result.job && !keepDraft)
        notice(result.job.message, result.job.state === "failed");
      else if (command.type === "save") notice("Selection saved.");
      else if (!keepDraft) notice("");
      if (running)
        poll = setTimeout(() => void control({ type: "status" }), 1000);
    } catch (error) {
      if (command.type === "status") {
        online = false;
        running = false;
      }
      notice(
        error instanceof Error ? error.message : "Local helper unavailable.",
        true,
      );
    } finally {
      pending = false;
      el("connection").textContent = online
        ? "Local helper connected"
        : "Local helper unavailable";
      el("connection").toggleAttribute("data-ready", online);
      el("help").hidden = online;
      render();
    }
  }

  async function load() {
    if (loading || running) return;
    loading = true;
    loaded = false;
    const status = el("libraryStatus");
    status.hidden = false;
    status.removeAttribute("data-error");
    status.textContent = "Reading your Kindle library…";
    rows = [];
    el("bookList").replaceChildren();
    el("shelfScroll").setAttribute("aria-busy", "true");
    render();
    try {
      const response = await chrome.runtime.sendMessage({ action: "library" });
      if (!Array.isArray(response?.books))
        throw new Error(response?.error || "Could not load your library.");
      rows = response.books.map(bookRow);
      for (const row of rows) {
        row.checkbox.onchange = () => {
          if (all) selectAvailable();
          if (row.checkbox.checked) chosen.add(row.asin);
          else chosen.delete(row.asin);
          notice("");
          render();
        };
      }
      el("bookList").replaceChildren(...rows.map((row) => row.element));
      loaded = true;
    } catch (error) {
      status.textContent =
        (error instanceof Error ? error.message : "Library unavailable.") +
        " Check Kindle Notebook, then refresh the library.";
      status.toggleAttribute("data-error", true);
    } finally {
      loading = false;
      el("shelfScroll").setAttribute("aria-busy", "false");
      render();
    }
  }

  // Keep the options page URL unchanged for the worker's sender check.
  button("skipBooks").onclick = () => el("syncHeading").focus();
  button("refresh").onclick = load;
  button("reconnect").onclick = () => control({ type: "status" });
  button("allBooks").onclick = () => {
    all = true;
    selectedOnly = false;
    notice("");
    render();
  };
  button("chooseBooks").onclick = () => {
    all = false;
    notice("");
    render();
  };
  button("selectAll").onclick = () => {
    selectAvailable();
    notice("");
    render();
  };
  button("selectNone").onclick = () => {
    all = false;
    selectedOnly = false;
    chosen.clear();
    notice("");
    render();
  };
  button("selectedOnly").onclick = () => {
    selectedOnly = !selectedOnly;
    render();
  };
  filter.oninput = () => {
    el("shelfScroll").scrollTop = 0;
    render();
  };
  for (const id of ["selectMatches", "clearMatches", "removeMissing"]) {
    button(id).onclick = () => {
      if (all) selectAvailable();
      for (const asin of id === "removeMissing"
        ? unavailable
        : shown.map((row) => row.asin)) {
        if (id === "selectMatches") chosen.add(asin);
        else chosen.delete(asin);
      }
      notice("");
      render();
    };
  }
  button("discard").onclick = () => {
    restore();
    notice("");
    render();
  };
  button("save").onclick = () =>
    control({ type: "save", selection: all ? null : [...chosen].sort() });
  for (const id of ["preview", "sync"]) {
    button(id).onclick = () => {
      if (saved === undefined || dirty() || button(id).disabled) return;
      return control({
        type: "sync",
        selection: saved,
        dryRun: id === "preview",
        ...(fullSync.checked ? { full: true } : {}),
      });
    };
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void control({ type: "status" });
  });
  return Promise.all([control({ type: "status" }), load()]);
}
