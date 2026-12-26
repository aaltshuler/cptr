import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { PageRequest, PickerBook, Reply } from "../src/notebook.js";
import { initPicker } from "../src/picker.js";
import {
  isControl,
  isControlResult,
  type Control,
  type ControlResult,
  type Selection,
} from "../src/selection.js";

const shelf = [
  { asin: "B000000001", title: "An Odd Book", author: "Éva Adams" },
  { asin: "B000000002", title: "Mixed Case", author: "A. Writer" },
  { asin: "B000000003", title: "An Odd Book", author: "<img src='book'>" },
];
const destination = "/tmp/example/processed/kindle";
function page(t: TestContext, selection: Selection) {
  const { document } = parseHTML(
    readFileSync(new URL("../options.html", import.meta.url), "utf8"),
  );
  const get = (id: string) => document.getElementById(id)!;
  const button = (id: string) => get(id) as HTMLButtonElement;
  const click = (id: string) => {
    const target = button(id);
    assert.ok(!target.disabled, id + " should be enabled");
    return target.onclick!.call(target, {} as PointerEvent);
  };
  const check = (index: number) =>
    get("bookList").querySelectorAll("input")[index];
  const choose = (index: number) => {
    const box = check(index);
    assert.ok(!box.disabled);
    box.checked = !box.checked;
    box.onchange!.call(box, {} as Event);
  };
  const filter = (query: string) => {
    const field = get("filter") as HTMLInputElement;
    field.value = query;
    field.oninput!.call(field, {} as InputEvent);
  };
  const sent: Control[] = [];
  const storage = new Map<string, string>();
  const reads: string[] = [];
  const host = {
    shelf: { books: shelf } as { books: PickerBook[] } | { error: string },
    result: { selection, destination } as ControlResult,
    read: (asin: string): Reply | Promise<Reply> => {
      throw new Error("Unexpected annotation read for " + asin);
    },
    async sendMessage(message: {
      action: string;
      command: Control;
      request: PageRequest;
    }) {
      if (message.action === "library") return host.shelf;
      if (message.action === "read") {
        assert.equal(message.request.kind, "book");
        reads.push(message.request.asin);
        return host.read(message.request.asin);
      }
      assert.equal(message.action, "control");
      assert.ok(isControl(message.command));
      sent.push(message.command);
      const command = message.command;
      if (command.type === "save" && !("error" in host.result))
        host.result = { selection: command.selection, destination };
      return host.result;
    },
  };
  for (const [key, value] of Object.entries({
    document,
    chrome: { runtime: host },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { get, button, click, check, choose, filter, sent, host, reads };
}

function counted(n: number): Reply {
  return {
    page: {
      kind: "book",
      next: "",
      limit: "",
      limitWarning: false,
      expected: n,
      rows: Array.from({ length: n }, () => ({
        id: "",
        highlight: true,
        note: false,
        location: false,
        page: false,
        color: false,
      })),
    },
  };
}

test("sorting is numeric and stable, keeps unknowns last and preserves filtered drafts", async (t) => {
  const { get, host, click, choose, filter, check, sent, reads } = page(t, []);
  const books = [
    ...shelf,
    { asin: "B000000004", title: "Fourth", author: "A" },
    { asin: "B000000005", title: "Fifth", author: "B" },
  ].map((book) => ({ ...book, annotationDays: ["2026-01-20"] }));
  const ids = books.map((book) => book.asin);
  const order = () =>
    [...get("bookList").querySelectorAll("input")].map((box) =>
      ids.indexOf(box.value),
    );
  const counts = () =>
    [...get("bookList").querySelectorAll(".highlights")].map(
      (cell) => cell.textContent,
    );
  host.shelf = { books };
  const values = [2, 10, 2, 0, 8];
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 500));
  host.read = (asin) => counted(values[ids.indexOf(asin)]);
  await initPicker();
  assert.deepEqual(reads, []);
  choose(2);
  filter("odd");
  await click("countBooks");
  assert.deepEqual(reads, [ids[0], ids[2]]);
  for (const i of [1, 3]) {
    filter(ids[i]);
    await click("countBooks");
  }
  filter("");
  const heading = get("highlightHeading");
  assert.equal(heading.getAttribute("aria-sort"), "none");
  await click("sortHighlights");
  assert.equal(heading.getAttribute("aria-sort"), "descending");
  assert.deepEqual(counts(), ["10", "2", "2", "0", "—"]);
  assert.deepEqual(order(), [1, 0, 2, 3, 4]);
  await click("sortHighlights");
  assert.equal(heading.getAttribute("aria-sort"), "ascending");
  assert.deepEqual(order(), [3, 0, 2, 1, 4]);
  await click("refresh");
  assert.deepEqual(counts(), ["0", "2", "2", "10", "—"]);
  await click("countBooks");
  assert.deepEqual(reads, [ids[0], ids[2], ids[1], ids[3], ids[4]]);
  assert.deepEqual(order(), [3, 0, 2, 4, 1]);
  assert.ok(check(2).checked);
  assert.equal(get("countBooks").textContent, "Recount highlights");
  filter("odd");
  await click("sortHighlights");
  assert.deepEqual(order(), [0, 1, 2, 3, 4]);
  assert.equal(get("matchCount").textContent, "2 books shown");
  assert.deepEqual(sent, [{ type: "status" }]);
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: [ids[2]] });
});

test("counting fixes its scope on click and keeps completed books on stop or failure", async (t) => {
  const { get, host, button, click, filter, reads, sent } = page(t, null);
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 500));
  host.read = async (asin) => {
    if (asin === shelf[0].asin) filter("mixed");
    else await click("countBooks");
    return counted(3);
  };
  await initPicker();
  filter("odd");
  const scan = click("countBooks");
  assert.equal(get("countBooks").textContent, "Stop counting");
  for (const id of ["refresh", "preview", "sync", "sample", "full"])
    assert.ok(button(id).disabled);
  await scan;
  assert.deepEqual(reads, [shelf[0].asin, shelf[2].asin]);
  assert.match(get("countStatus").textContent!, /Stopped.*1 of 2/);
  assert.ok(!button("sync").disabled);
  assert.equal(get("matchCount").textContent, "1 book shown");
  filter("");
  host.read = () => ({ error: "Amazon rate limit" });
  await click("countBooks");
  assert.match(get("countStatus").textContent!, /rate limit/);
  assert.ok(get("countStatus").hasAttribute("data-error"));
  assert.deepEqual(
    [...get("bookList").querySelectorAll(".highlights")].map(
      (n) => n.textContent,
    ),
    ["3", "—", "—"],
  );
  assert.equal(reads.length, 3);
  host.read = () => counted(1);
  await click("countBooks");
  assert.deepEqual(reads.slice(3), [shelf[1].asin, shelf[2].asin]);
  assert.equal(get("countStatus").textContent, "");
  assert.equal(get("countBooks").textContent, "Recount highlights");
  filter("mixed");
  host.read = () => counted(0);
  await click("countBooks");
  assert.equal(get("highlights-" + shelf[1].asin).textContent, "0");
  assert.deepEqual(sent, [{ type: "status" }]);
});

test("covers load lazily, keep the title accessible and fall back in place", async (t) => {
  const { get, host, filter, choose, click, sent } = page(t, null);
  host.shelf = {
    books: [
      { ...shelf[0], coverId: "81TestABcLL" },
      { ...shelf[1], coverId: "https://example.org/cover.jpg" },
      shelf[2],
    ],
  };
  await initPicker();
  const list = get("bookList");
  const slots = list.querySelectorAll("label .cover");
  assert.equal(slots.length, 3);
  assert.equal(slots[0].getAttribute("aria-hidden"), "true");
  assert.equal(slots[0].parentElement?.textContent, shelf[0].title);
  assert.equal(list.querySelectorAll("img").length, 1);
  const image = slots[0].querySelector("img")!;
  assert.equal(
    image.src,
    "https://m.media-amazon.com/images/I/81TestABcLL._SY160.jpg",
  );
  assert.equal(image.alt, "");
  assert.equal(image.loading, "lazy");
  assert.equal(image.decoding, "async");
  assert.equal(image.referrerPolicy, "no-referrer");
  filter("81TestABcLL");
  assert.equal(get("matchCount").textContent, "0 books shown");
  filter("eva");
  assert.equal(slots[0].querySelector("img"), image);
  image.onerror!.call(image, "unavailable");
  assert.equal(list.querySelector("img"), null);
  assert.ok(list.contains(slots[0]));
  choose(0);
  await click("save");
  assert.deepEqual(sent.at(-1), {
    type: "save",
    selection: [shelf[1].asin, shelf[2].asin],
  });
});

test("display real covers and keep the placeholder for single-pixel images", async (t) => {
  const { get, host } = page(t, null);
  host.shelf = {
    books: [
      { ...shelf[0], coverId: "81TestABcLL" },
      { ...shelf[1], coverId: "71TestDEFLL" },
    ],
  };
  await initPicker();
  const list = get("bookList");
  const [cover, pixel] = list.querySelectorAll("img");
  for (const image of [cover, pixel]) {
    Object.defineProperties(image, {
      naturalWidth: { value: image === cover ? 100 : 1 },
      naturalHeight: { value: image === cover ? 160 : 1 },
    });
    image.dispatchEvent(new image.ownerDocument.defaultView!.Event("load"));
  }
  assert.ok(cover.classList.contains("loaded"));
  assert.equal(list.querySelector("img"), cover);
  assert.ok(!list.contains(pixel));
});

test("filtering and bulk edits preserve hidden choices and save only IDs", async (t) => {
  const { get, button, click, check, choose, filter, sent } = page(t, null);
  await initPicker();
  assert.equal(get("scope").textContent, "All 3 books");
  assert.equal(get("bookList").querySelectorAll("img").length, 0);
  await click("chooseBooks");
  assert.equal(get("scope").textContent, "0 of 3 selected");
  assert.ok(button("sync").disabled);
  filter("eva adams");
  assert.equal(get("matchCount").textContent, "1 book shown");
  await click("selectMatches");
  filter("b000000002");
  choose(1);
  filter("odd_book");
  assert.equal(get("matchCount").textContent, "2 books shown");
  await click("selectMatches");
  await click("clearMatches");
  assert.ok(!check(0).checked && check(1).checked && !check(2).checked);
  assert.deepEqual(sent, [{ type: "status" }]);
  filter("");
  await click("selectedOnly");
  assert.equal(get("matchCount").textContent, "1 book shown");
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: ["B000000002"] });
  assert.equal(get("destination").textContent, destination);
  await click("preview");
  assert.deepEqual(sent.at(-1), {
    type: "sync",
    selection: ["B000000002"],
    dryRun: true,
  });
  await click("sync");
  assert.deepEqual(sent.at(-1), {
    type: "sync",
    selection: ["B000000002"],
    dryRun: false,
  });
  await click("allBooks");
  assert.ok(button("preview").disabled);
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: null });
  assert.equal(button("sync").textContent?.trim(), "Sync all");
  assert.ok(button("sync").querySelector('[data-icon="download"]'));
});

test("keyboard users can skip the entire shelf without losing a draft", async (t) => {
  const { get, click, choose, sent } = page(t, null);
  await initPicker();
  choose(1);
  const heading = get("syncHeading");
  assert.equal(heading.getAttribute("tabindex"), "-1");
  const focus = t.mock.method(heading, "focus", () => {});
  await click("skipBooks");
  assert.equal(focus.mock.callCount(), 1);
  assert.equal(get("scope").textContent, "2 of 3 selected");
  assert.deepEqual(sent, [{ type: "status" }]);
});

test("the library keeps accessible title, author and edition columns through a search", async (t) => {
  const { get, check, filter, choose } = page(t, null);
  await initPicker();
  const scroll = get("shelfScroll");
  assert.equal(scroll.getAttribute("aria-busy"), "false");
  assert.deepEqual(
    [...scroll.querySelectorAll("thead th")].map((cell) =>
      cell.textContent?.trim(),
    ),
    ["Title", "Author", "ASIN", "Highlights"],
  );
  const rows = get("bookList").querySelectorAll("tr");
  for (const [i, book] of shelf.entries()) {
    const title = rows[i].querySelector("th label");
    assert.ok(title && title.contains(check(i)));
    assert.equal(title.textContent, book.title);
    const refs = check(i).getAttribute("aria-describedby")!.split(" ");
    assert.deepEqual(
      refs.map((id) => get(id).textContent),
      [book.author, book.asin, "—"],
    );
  }
  scroll.scrollTop = 125;
  filter(shelf[2].asin);
  assert.equal(scroll.scrollTop, 0);
  assert.ok(rows[0].hidden && rows[1].hidden && !rows[2].hidden);
  choose(2);
  filter("");
  assert.ok(check(0).checked && !check(2).checked);
});

test("clipped cells keep the full text searchable and reveal only overflow on hover", async (t) => {
  const { get, host, filter, click } = page(t, null);
  const title = "A long title ".repeat(12) + "with an afterword";
  const author = "A. Writer, ".repeat(10) + "B. Editor";
  host.shelf = { books: [{ ...shelf[0], title, author }, shelf[1]] };
  host.read = () => counted(2);
  await initPicker();
  filter("afterword editor");
  assert.equal(get("matchCount").textContent, "1 book shown");
  await click("countBooks");
  const row = get("bookList").querySelector("tr")!;
  const label = row.querySelector("label")!;
  const cells = [...row.querySelectorAll(".cell-text")];
  assert.deepEqual(
    cells.map((cell) => cell.textContent),
    [title, author, shelf[0].asin, "2"],
  );

  // Linkedom has no layout. Simulate a resize that makes the author fit.
  let authorHeight = 80;
  for (const [i, cell] of cells.entries()) {
    Object.defineProperty(cell, "clientHeight", { value: 40 });
    Object.defineProperty(cell.firstElementChild!, "clientHeight", {
      get: () => [60, authorHeight, 20, 20][i],
    });
  }
  row.onpointerenter!.call(row, {} as PointerEvent);
  assert.equal(label.title, title + "\n" + author);
  authorHeight = 40;
  row.onpointerenter!.call(row, {} as PointerEvent);
  assert.equal(label.title, title);
});

test("Select all takes a fixed snapshot and Select none clears all books even through a filter", async (t) => {
  const { get, button, click, filter, sent, host } = page(t, null);
  await initPicker();
  assert.ok(!get("bulk").hidden && get("matches").hidden);
  assert.ok(!button("selectAll").disabled && !button("selectNone").disabled);
  filter("eva");
  assert.equal(get("matches").hidden, false);
  await click("selectAll");
  assert.equal(get("scope").textContent, "3 of 3 selected");
  assert.ok(button("sync").disabled);
  await click("save");
  assert.deepEqual(sent.at(-1), {
    type: "save",
    selection: shelf.map((book) => book.asin),
  });
  host.shelf = {
    books: [...shelf, { asin: "B000000004", title: "New", author: "Test" }],
  };
  await click("refresh");
  assert.equal(get("scope").textContent, "3 of 4 selected");
  await click("allBooks");
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: null });
  await click("selectNone");
  assert.equal(get("scope").textContent, "0 of 4 selected");
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: [] });
});

test("Select none removes unavailable choices and exits Selected only", async (t) => {
  const { get, button, click, sent } = page(t, [shelf[1].asin, "B000000004"]);
  await initPicker();
  await click("selectedOnly");
  assert.equal(get("matchCount").textContent, "1 book shown");
  await click("selectNone");
  assert.ok(get("missing").hidden);
  assert.equal(button("selectedOnly").getAttribute("aria-pressed"), "false");
  assert.equal(get("matchCount").textContent, "3 books shown");
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: [] });
});

test("Deselect shown in All books mode keeps the unfiltered books checked", async (t) => {
  const { check, click, filter, sent } = page(t, null);
  await initPicker();
  filter("odd");
  await click("clearMatches");
  assert.ok(!check(0).checked && check(1).checked && !check(2).checked);
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: [shelf[1].asin] });
});

test("a full scan bypasses the index once for the saved scope", async (t) => {
  const selection = [shelf[1].asin];
  const { get, click, sent } = page(t, selection);
  await initPicker();
  const full = get("fullSync") as HTMLInputElement;
  for (const id of ["preview", "sync"]) {
    assert.ok(!full.disabled && !full.checked);
    full.checked = true;
    await click(id);
    assert.deepEqual(sent.at(-1), {
      type: "sync",
      selection,
      dryRun: id === "preview",
      full: true,
    });
    assert.ok(!full.checked);
  }
  await click("sync");
  assert.deepEqual(sent.at(-1), { type: "sync", selection, dryRun: false });
});

test("restores selection, keeps missing books until explicitly removed and treats empty as none", async (t) => {
  const { get, button, click, check, choose, sent, host } = page(t, [
    "B000000001",
    "B000000007",
  ]);
  await initPicker();
  assert.ok(check(0).checked && !check(1).checked);
  assert.equal(get("missing").hidden, false);
  choose(1);
  await click("discard");
  assert.equal(check(1).checked, false);
  choose(2);
  await click("save");
  assert.deepEqual(sent.at(-1), {
    type: "save",
    selection: ["B000000001", "B000000003", "B000000007"],
  });
  await click("removeMissing");
  await click("selectNone");
  await click("save");
  assert.deepEqual(sent.at(-1), { type: "save", selection: [] });
  assert.ok(button("sync").disabled && button("preview").disabled);
  host.shelf = { error: "Sign in to continue." };
  await click("refresh");
  assert.match(get("libraryStatus").textContent!, /Sign in/);
  assert.ok(button("chooseBooks").disabled && button("save").disabled);
  assert.equal(get("bookList").children.length, 0);
  host.shelf = { books: shelf };
  await click("refresh");
  assert.equal(get("scope").textContent, "0 of 3 selected");
});

test("disconnect and failed saves never silently enable a broader import", async (t) => {
  const { get, button, click, host, choose } = page(t, null);
  host.result = { error: "Disconnected" };
  await initPicker();
  assert.equal(get("bookList").children.length, 3);
  assert.ok(button("sync").disabled && button("save").disabled);
  host.result = { selection: null, destination };
  await click("reconnect");
  choose(2);
  host.result = { error: "Another import is running." };
  await click("save");
  assert.equal(get("changes").hidden, false);
  assert.ok(button("sync").disabled);
  assert.match(get("syncStatus").textContent!, /Another import/);
});

async function advance(t: TestContext, milliseconds = 1000) {
  t.mock.timers.tick(milliseconds);
  // A timer dispatches an asynchronous message to the native helper.
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("sync polls for progress without resubmitting, then unlocks the shelf", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const selection = [shelf[1].asin];
  const { host, sent, click, button, check, get } = page(t, selection);
  await initPicker();
  await click("selectedOnly");
  host.result = {
    selection,
    destination,
    job: { state: "running", message: "Starting" },
  };
  const started = click("sync");
  const sync = button("sync");
  assert.ok(sync.disabled);
  // Ignore an already queued second click while the first reply is pending.
  await sync.onclick!.call(sync, {} as PointerEvent);
  await started;
  const status = get("syncStatus");
  assert.ok(status.hasAttribute("data-running"));
  assert.ok(sync.disabled && button("preview").disabled && check(1).disabled);
  assert.ok((get("fullSync") as HTMLInputElement).disabled);
  assert.ok(button("selectAll").disabled && button("selectNone").disabled);
  host.result.job = { state: "running", message: "Checking book 1 of 1" };
  await advance(t);
  assert.equal(status.textContent, "Checking book 1 of 1");
  assert.equal(get("matchCount").textContent, "1 book shown");
  host.result.job = { state: "done", message: "3 new highlights" };
  await advance(t);
  assert.equal(status.textContent, "3 new highlights");
  assert.ok(!status.hasAttribute("data-running"));
  assert.ok(
    !sync.disabled && !button("preview").disabled && !check(1).disabled,
  );
  await advance(t, 5000);
  assert.deepEqual(sent, [
    { type: "status" },
    { type: "sync", selection, dryRun: false },
    { type: "status" },
    { type: "status" },
  ]);
});

test("reopening a running job resumes polling and allows an explicit preview after failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const selection = [shelf[0].asin];
  const { host, sent, click, button, get } = page(t, selection);
  host.result = {
    selection,
    destination,
    job: { state: "running", message: "Reading books" },
  };
  await initPicker();
  assert.ok(button("sync").disabled);
  host.result.job = { state: "failed", message: "Sign in to continue." };
  await advance(t);
  const status = get("syncStatus");
  assert.equal(status.textContent, "Sign in to continue.");
  assert.ok(status.hasAttribute("data-error"));
  assert.ok(!button("sync").disabled);
  await advance(t, 5000);
  assert.deepEqual(sent, [{ type: "status" }, { type: "status" }]);
  host.result.job = { state: "running", message: "Previewing" };
  await click("preview");
  assert.deepEqual(sent.at(-1), { type: "sync", selection, dryRun: true });
  assert.ok(!status.hasAttribute("data-error"));
  host.result.job = { state: "done", message: "Dry run complete" };
  await advance(t);
  assert.equal(status.textContent, "Dry run complete");
});

test("reject invalid settings, extra command fields and malformed native replies", () => {
  for (const selection of [
    undefined,
    {},
    ["B000000001", "B000000001"],
    ["bad"],
    [12],
    new Array(1),
  ]) {
    assert.equal(isControl({ type: "save", selection }), false);
    assert.equal(isControlResult({ selection, destination }), false);
  }
  assert.equal(
    isControl({ type: "sync", selection: null, dryRun: true, path: "/tmp" }),
    false,
  );
  assert.equal(isControl({ type: "sync", selection: null }), false);
  const sync = { type: "sync", selection: null, dryRun: false };
  for (const full of [true, false]) assert.ok(isControl({ ...sync, full }));
  for (const full of ["true", 1, undefined, null])
    assert.ok(!isControl({ ...sync, full }));
  assert.ok(!isControl({ ...sync, full: true, path: "/tmp" }));
  assert.ok(!isControl({ type: "save", selection: null, full: true }));
  assert.equal(
    isControlResult({
      selection: null,
      destination,
      job: { state: "unknown", message: "" },
    }),
    false,
  );
});
