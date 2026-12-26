import { coverUrl } from "./covers.js";
import { cachedCount, countReader } from "./counts.js";
import { ProbeError, type PickerBook } from "./notebook.js";
import { isControlResult, type Control, type Selection } from "./selection.js";

type Row = {
  asin: string;
  search: string;
  element: HTMLTableRowElement;
  checkbox: HTMLInputElement;
  annotationDays?: string[];
  highlights: HTMLTableCellElement;
  count?: number;
};

function cellText(value: string) {
  const clip = document.createElement("span");
  clip.className = "cell-text";
  const text = document.createElement("span");
  text.textContent = value;
  clip.append(text);
  return clip;
}

function showCount(row: Row, count?: number) {
  row.count = count;
  const cell = row.highlights;
  cell.replaceChildren(
    cellText(count === undefined ? "—" : count.toLocaleString()),
  );
  cell.toggleAttribute("data-unknown", count === undefined);
  cell.title =
    count === undefined
      ? "Choose Count highlights to check this book."
      : count.toLocaleString() +
        (count === 1 ? " readable highlight" : " readable highlights");
  cell.setAttribute(
    "aria-label",
    count === undefined ? "Highlights not counted" : cell.title,
  );
}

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

function bookRow({
  asin,
  title,
  author,
  coverId,
  annotationDays,
}: PickerBook): Row {
  const element = document.createElement("tr");
  element.className = "book";
  const heading = document.createElement("th");
  heading.scope = "row";
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.className = "lq-check";
  checkbox.type = "checkbox";
  checkbox.value = asin;
  label.append(checkbox, cover(coverId), cellText(title || asin));
  heading.append(label);
  const by = document.createElement("td");
  by.className = "author";
  by.id = "author-" + asin;
  by.append(cellText(author || "Unknown author"));
  const edition = document.createElement("td");
  edition.className = "asin lq-meta lq-numeric";
  edition.id = "edition-" + asin;
  edition.append(cellText(asin));
  const highlights = document.createElement("td");
  highlights.id = "highlights-" + asin;
  highlights.className = "highlights lq-meta lq-numeric";
  checkbox.setAttribute(
    "aria-describedby",
    [by.id, edition.id, highlights.id].join(" "),
  );
  element.append(heading, by, edition, highlights);
  // The checkbox label covers the whole row. Only measure the hovered row.
  element.onpointerenter = () => {
    label.title = [...element.querySelectorAll<HTMLElement>(".cell-text")]
      .filter(
        (clip) => clip.firstElementChild!.clientHeight > clip.clientHeight,
      )
      .map((clip) => clip.textContent)
      .join("\n");
  };
  const row = {
    asin,
    search: normalize([title, author, asin].join(" ")),
    element,
    checkbox,
    annotationDays,
    highlights,
  };
  showCount(row, cachedCount(row));
  return row;
}

export function initPicker() {
  const el = (id: string) => document.getElementById(id)!;
  const button = (id: string) => el(id) as HTMLButtonElement;
  const filter = el("filter") as HTMLInputElement;
  const fullSync = el("fullSync") as HTMLInputElement;
  let rows: Row[] = [];
  let shown: Row[] = [];
  let order: "none" | "descending" | "ascending" = "none";
  let counting: AbortController | undefined;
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

  // Keep the source order for restoring the shelf and breaking numeric ties.
  function orderBooks(changed?: Row) {
    if (changed && order === "none") return;
    const list = el("bookList");
    const sorted =
      order === "none"
        ? rows
        : [...rows].sort((a, b) => {
            if (a.count === undefined) return b.count === undefined ? 0 : 1;
            if (b.count === undefined) return -1;
            return order === "descending"
              ? b.count - a.count
              : a.count - b.count;
          });
    if (changed) {
      // Only move the book just counted. Leave other checkboxes and covers in place.
      const next = sorted[sorted.indexOf(changed) + 1]?.element ?? null;
      if (next === changed.element.nextElementSibling) return;
      const focused = document.activeElement === changed.checkbox;
      list.insertBefore(changed.element, next);
      if (focused) changed.checkbox.focus({ preventScroll: true });
    } else {
      list.replaceChildren(...sorted.map((row) => row.element));
      el("shelfScroll").scrollTop = 0;
    }
  }

  button("sortHighlights").onclick = () => {
    order =
      order === "none"
        ? "descending"
        : order === "descending"
          ? "ascending"
          : "none";
    orderBooks();
    renderCountControls();
  };

  function renderCountControls() {
    el("highlightHeading").setAttribute("aria-sort", order);
    const sort = button("sortHighlights");
    sort.disabled = !loaded || !rows.length;
    sort.title =
      order === "none"
        ? "Most highlights first"
        : order === "descending"
          ? "Fewest highlights first"
          : "Restore Kindle order";
    const action = button("countBooks");
    const missing = shown.some((row) => row.count === undefined);
    action.disabled = counting
      ? counting.signal.aborted
      : running || !shown.length;
    action.toggleAttribute("data-running", !!counting);
    action.textContent = counting
      ? "Stop counting"
      : !shown.length || missing
        ? "Count highlights"
        : "Recount highlights";
    action.title = counting
      ? "Stop and keep completed counts"
      : missing
        ? "Read missing counts for the books shown, including unchecked books. This can take several minutes."
        : "Read all shown books again, including unchecked books.";
  }

  button("countBooks").onclick = async () => {
    if (counting) {
      counting.abort();
      renderCountControls();
      return;
    }
    if (running || !shown.length) return;
    const missing = shown.filter((row) => row.count === undefined);
    const queue = missing.length ? missing : shown;
    const status = el("countStatus");
    status.removeAttribute("data-error");
    counting = new AbortController();
    const readCount = countReader(counting.signal);
    button("sample").disabled = button("full").disabled = true;
    render();
    let completed = 0;
    try {
      for (const row of queue) {
        status.textContent = `Counting highlights · ${completed + 1} of ${queue.length}`;
        const count = await readCount(row);
        showCount(row, count);
        orderBooks(row);
        completed++;
      }
      status.textContent = "";
    } catch (error) {
      status.toggleAttribute("data-error", !counting.signal.aborted);
      status.textContent = counting.signal.aborted
        ? `Stopped · ${completed} of ${queue.length} counted`
        : error instanceof ProbeError
          ? error.message
          : "Count interrupted. Try again.";
    } finally {
      counting = undefined;
      button("sample").disabled = button("full").disabled = false;
      render();
    }
  };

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
    button("refresh").disabled = loading || running || pending || !!counting;
    renderCountControls();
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
        locked || changed || !count || !!counting;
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
      if (running) counting?.abort();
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
    if (loading || running || counting) return;
    loading = true;
    loaded = false;
    const status = el("libraryStatus");
    status.hidden = false;
    status.removeAttribute("data-error");
    status.textContent = "Reading your Kindle library…";
    rows = [];
    el("countStatus").textContent = "";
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
      orderBooks();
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
