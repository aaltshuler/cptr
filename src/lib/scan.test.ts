import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { CaptureKind, CaptureMeta } from "./meta";
import {
  BundleEntry,
  collapseGroups,
  entryTitle,
  scanSearchRows,
  searchDetail,
  parseQuery,
  queryTerms,
  readBundleText,
  scanBundles,
  searchBundles,
  snippetAround,
  walkBundles,
} from "./scan";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cptr-scan-test-"));
}

function writeBundle(
  root: string,
  id: string,
  kind: CaptureKind,
  files: Record<string, string | Buffer>,
  group?: string,
): BundleEntry {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files))
    fs.writeFileSync(path.join(dir, name), data);
  const primary = Object.values(files)[0];
  const primaryData = Buffer.isBuffer(primary) ? primary : Buffer.from(primary);
  const meta: CaptureMeta = {
    v: 1,
    id,
    kind,
    created: "2026-07-16T12:00:00.000+03:00",
    sha256: createHash("sha256").update(primaryData).digest("hex"),
    source: {},
    text: files["content.txt"]
      ? { status: "done", chars: String(files["content.txt"]).length }
      : { status: "none" },
    tags: [],
    ...(group ? { group } : {}),
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta));
  return { meta, dir };
}

test("search reads complete text while scans retain only a preview", async () => {
  const root = tempRoot();
  const content = `${"x".repeat(2_500)} needle-at-the-end`;
  writeBundle(root, "2026-07-16/120000-abcd", "selection", {
    "content.txt": content,
  });

  const entries = scanBundles(root);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].contentPreview?.includes("needle-at-the-end"), false);
  assert.equal((await searchBundles(entries, "needle-at-the-end")).length, 1);
  assert.equal(await readBundleText(entries[0]), content);
  fs.rmSync(root, { recursive: true, force: true });
});

test("scan chooses the recorded primary artifact deterministically by kind", () => {
  const root = tempRoot();
  writeBundle(root, "2026-07-16/120000-abcd", "webpage", {
    "content.md": "# Live page",
    "content.png": Buffer.from([1, 2, 3]),
    "content.txt": "searchable",
    "page.pdf": Buffer.from([4, 5, 6]),
  });

  const [entry] = scanBundles(root);
  assert.equal(path.basename(entry.primaryPath ?? ""), "content.png");
  fs.rmSync(root, { recursive: true, force: true });
});

test("scan has no implicit archive limit", () => {
  const root = tempRoot();
  for (let index = 0; index < 1_001; index++) {
    const hash = index.toString(16).padStart(4, "0");
    writeBundle(root, `2026-07-16/120000-${hash}`, "selection", {
      "content.txt": String(index),
    });
  }
  assert.equal(scanBundles(root).length, 1_001);
  assert.equal(scanBundles(root, 1_000).length, 1_000);
  fs.rmSync(root, { recursive: true, force: true });
});

test("group collapse keeps the deliberate selection instead of newer fan-out", () => {
  const selection = writeBundle(
    tempRoot(),
    "2026-07-16/120000-abcd",
    "selection",
    { "content.txt": "selected" },
    "g-1",
  );
  const webpage = {
    ...selection,
    meta: {
      ...selection.meta,
      id: "2026-07-16/120001-dcba",
      kind: "webpage" as const,
    },
  };
  const ungrouped = {
    ...selection,
    meta: { ...selection.meta, id: "2026-07-16/120002-eeee", group: undefined },
  };

  const collapsed = collapseGroups([webpage, ungrouped, selection]);
  assert.deepEqual(
    collapsed.map((entry) => entry.meta.id),
    [selection.meta.id, ungrouped.meta.id],
  );
  fs.rmSync(path.dirname(path.dirname(selection.dir)), {
    recursive: true,
    force: true,
  });
});

test("preview never ends with a broken multibyte character", () => {
  const root = tempRoot();
  // 1,999 ASCII bytes, then a 4-byte emoji straddling the 2,000-byte cap.
  writeBundle(root, "2026-07-16/120000-feed", "selection", {
    "content.txt": "a".repeat(1_999) + "🚀 tail",
  });
  const [entry] = scanBundles(root);
  assert.ok(entry.contentPreview);
  assert.ok(!entry.contentPreview.includes("�"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("a scan removes only stale staging owned by cptr", (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const day = path.join(root, "2026-07-16");
  fs.mkdirSync(day);
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const stage = (suffix: string, marker = true, parent = day) => {
    const name = `.tmp-120000-abcd-123-${suffix}`;
    const dir = path.join(parent, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "content.txt"), "kept unless staging");
    if (marker) fs.writeFileSync(path.join(dir, ".cptr-staging"), name);
    fs.utimesSync(dir, old, old);
    return dir;
  };
  const stale = stage("Old123");
  const fresh = stage("New123");
  fs.utimesSync(fresh, new Date(), new Date());
  const unowned = stage("NoMark", false);
  const repurposed = stage("Nested");
  fs.mkdirSync(path.join(repurposed, "notes"));
  fs.utimesSync(repurposed, old, old);
  const wrongMarker = stage("Wrong1");
  fs.writeFileSync(path.join(wrongMarker, ".cptr-staging"), "mismatch");
  const other = path.join(day, ".tmp-old");
  fs.mkdirSync(other);
  fs.utimesSync(other, old, old);
  const file = path.join(day, ".tmp-notes");
  fs.writeFileSync(file, "unrelated file");
  fs.utimesSync(file, old, old);

  // A linked day must not cause a sweep inside the target directory.
  const outside = path.join(root, "other");
  fs.mkdirSync(outside);
  const linkedStage = stage("Linked", true, outside);
  fs.symlinkSync(outside, path.join(root, "2026-07-15"), "dir");
  const link = path.join(day, path.basename(linkedStage));
  fs.symlinkSync(linkedStage, link, "dir");
  const linkedMarker = stage("Marker", false);
  const target = path.join(outside, "marker");
  fs.writeFileSync(target, path.basename(linkedMarker));
  fs.symlinkSync(target, path.join(linkedMarker, ".cptr-staging"));
  fs.utimesSync(linkedMarker, old, old);

  scanBundles(root);
  assert.equal(fs.existsSync(stale), false);
  for (const dir of [
    fresh,
    unowned,
    repurposed,
    wrongMarker,
    other,
    link,
    linkedStage,
    linkedMarker,
  ])
    assert.ok(fs.existsSync(dir), dir);
  assert.equal(fs.readFileSync(file, "utf8"), "unrelated file");
  assert.ok(fs.existsSync(path.join(repurposed, "content.txt")));
});

test("damaged sidecars, mismatched IDs and links do not poison healthy captures", async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const good = writeBundle(root, "2026-07-16/120000-aaaa", "selection", {
    "content.txt": "kept",
  });
  const broken = writeBundle(root, "2026-07-16/130000-bbbb", "selection", {
    "content.txt": "broken",
  });
  const sidecar = path.join(broken.dir, "meta.json");
  for (const change of [
    { v: 2 },
    { id: good.meta.id },
    { kind: "unknown" },
    { created: "oops" },
    { sha256: 0 },
    { tags: [null] },
    { tags: "tag" },
    { source: null },
    { source: { windowTitle: {} } },
    { text: undefined },
    { text: { status: "wat" } },
    { text: { status: "done", method: 2 } },
    { group: 1 },
  ]) {
    fs.writeFileSync(sidecar, JSON.stringify({ ...broken.meta, ...change }));
    const entries = scanBundles(root);
    assert.deepEqual(entries.map(entryTitle), ["kept"]);
    assert.equal((await searchBundles(entries, "kept")).length, 1);
  }

  // Even a matching sidecar must not redirect the scan outside the archive.
  const outside = path.join(root, "outside.json");
  fs.writeFileSync(outside, JSON.stringify(broken.meta));
  fs.unlinkSync(sidecar);
  fs.symlinkSync(outside, sidecar);
  assert.deepEqual(scanBundles(root).map(entryTitle), ["kept"]);
  fs.unlinkSync(sidecar);
  fs.renameSync(outside, sidecar);
  const content = path.join(broken.dir, "content.txt");
  fs.unlinkSync(content);
  fs.symlinkSync(path.join(good.dir, "content.txt"), content);
  assert.deepEqual(scanBundles(root).map(entryTitle), ["kept"]);
  fs.unlinkSync(content);
  fs.renameSync(broken.dir, outside);
  fs.symlinkSync(outside, broken.dir, "dir");
  assert.deepEqual(scanBundles(root).map(entryTitle), ["kept"]);
});

test("search corpus is capped per file; full copy still reads everything", async () => {
  const root = tempRoot();
  const beyondCap = "y".repeat(1_100_000) + " beyond-cap-needle";
  writeBundle(root, "2026-07-16/120000-cafe", "selection", {
    "content.txt": beyondCap,
  });
  const entries = scanBundles(root);
  assert.equal((await searchBundles(entries, "beyond-cap-needle")).length, 0);
  assert.equal(
    (await readBundleText(entries[0]))?.endsWith("beyond-cap-needle"),
    true,
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("titles: text captures lead with their words, images with kind + app", () => {
  const entry = (
    kind: CaptureKind,
    source: CaptureMeta["source"],
    contentPreview?: string,
  ): BundleEntry => ({
    meta: {
      v: 1,
      id: "2026-07-16/120000-abcd",
      kind,
      created: "2026-07-16T12:00:00.000+03:00",
      sha256: "a".repeat(64),
      source,
      text: { status: "none" },
      tags: [],
    },
    dir: "/x",
    contentPreview,
  });

  assert.equal(
    entryTitle(
      entry("selection", { url: "https://a.com/" }, "\n  quoted line  \nmore"),
    ),
    "quoted line",
  );
  assert.equal(
    entryTitle(
      entry("webpage", { url: "https://a.com/", windowTitle: "A" }, "body"),
    ),
    "A",
  );
  assert.equal(
    entryTitle(entry("region", { appName: "Figma" })),
    "Region · Figma",
  );
  assert.equal(entryTitle(entry("screenshot", {})), "Full screen");
  // Text recognized in an image finds the capture but does not name it.
  const read = entry("region", { appName: "Figma" }, "File Edit View");
  read.meta.text = { status: "done", chars: 14, method: "ocr" };
  assert.equal(entryTitle(read), "Region · Figma");
  assert.equal(entryTitle(entry("selection", {}, "x".repeat(200))).length, 80);
});

test("a collapsed group row carries the siblings it hides", () => {
  const root = tempRoot();
  writeBundle(
    root,
    "2026-07-16/120000-aaaa",
    "selection",
    { "content.txt": "picked words" },
    "g-1",
  );
  writeBundle(
    root,
    "2026-07-16/120005-bbbb",
    "webpage",
    { "content.md": "# Page", "content.txt": "Page" },
    "g-1",
  );
  writeBundle(root, "2026-07-16/110000-cccc", "region", {
    "content.png": Buffer.from([1]),
  });

  const rows = collapseGroups(scanBundles(root));
  assert.deepEqual(
    rows.map((r) => r.meta.kind),
    ["selection", "region"],
  );
  // Deleting the selection row must take the hidden page archive with it.
  assert.deepEqual(rows[0].groupDirs, [
    path.join(root, "2026-07-16/120005-bbbb"),
  ]);
  assert.equal(rows[1].groupDirs, undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

test("web pages get a markdown preview cut at a line boundary", () => {
  const root = tempRoot();
  const line = "A line of reader markdown with [a link](https://x.com/y).\n";
  writeBundle(root, "2026-07-16/120000-aaaa", "webpage", {
    "content.md": line.repeat(200),
    "content.txt": "plain",
  });
  writeBundle(root, "2026-07-16/110000-bbbb", "webpage", {
    "content.md": "# Short page",
    "content.txt": "Short page",
  });
  writeBundle(root, "2026-07-16/100000-cccc", "selection", {
    "content.txt": "no markdown here",
  });

  const [long, short, selection] = scanBundles(root);
  const preview = long.markdownPreview!;
  assert.ok(preview.length > 1_000 && preview.length < 3_000);
  // Never ends inside a line (which could be half a link).
  assert.equal(preview.endsWith("(https://x.com/y)."), true);
  assert.equal(short.markdownPreview, "# Short page");
  assert.equal(selection.markdownPreview, undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

test("snippetAround shows the first hit in context, any case", () => {
  const text = `${"lead ".repeat(60)}the Quick brown fox ${"tail ".repeat(60)}`;
  const snippet = snippetAround(text, ["quick"], 30)!;
  assert.equal(snippet.match, "Quick");
  assert.equal(snippet.before.startsWith("…"), true);
  assert.equal(snippet.before.endsWith("the "), true);
  assert.equal(snippet.after.startsWith(" brown fox"), true);
  assert.equal(snippet.after.endsWith("…"), true);
  // Cut at word boundaries: no half words at either end.
  assert.match(snippet.before, /^…(lead )+the $/);
  assert.match(snippet.after, /^ brown fox( tail)+…$/);
});

test("snippetAround picks the earliest of several terms and flattens whitespace", () => {
  const snippet = snippetAround("alpha\n\nbeta   gamma", ["gamma", "beta"])!;
  assert.deepEqual(snippet, {
    before: "alpha ",
    match: "beta",
    after: " gamma",
  });
});

test("snippetAround treats terms literally and reports no hit as undefined", () => {
  assert.equal(snippetAround("costs $5 (usd)", ["$5"])?.match, "$5");
  assert.equal(snippetAround("abc", ["a.c"]), undefined);
  assert.equal(snippetAround("abc", ["zzz"]), undefined);
  assert.equal(snippetAround("abc", []), undefined);
});

test("search defers previews, keeps row titles and reads deep hits only for the selected capture", async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = "First line " + "a".repeat(120);
  writeBundle(root, "2026-07-16/120000-abcd", "selection", {
    "content.txt": `\n${first}\n${"filler ".repeat(1_000)}Needle here`,
  });
  const pdf = writeBundle(root, "2026-07-16/120001-abcd", "pdf", {
    "content.pdf": "%PDF",
    "content.txt": "Searchable words",
    "content.md": "# Document\n\nUseful details",
  });
  pdf.meta.source.file = "document.pdf";
  fs.writeFileSync(path.join(pdf.dir, "meta.json"), JSON.stringify(pdf.meta));
  const rows = await scanSearchRows(root);
  const [document, selection] = rows;
  assert.deepEqual(rows.map(entryTitle), scanBundles(root).map(entryTitle));
  assert.equal(document.markdownPreview, undefined);
  assert.equal(document.contentPreview, undefined);
  assert.equal(selection.contentPreview, first.slice(0, 80));
  assert.deepEqual(await searchBundles(rows, "needle"), [selection]);
  const selected = await searchDetail(selection, "needle");
  assert.equal(selected?.snippet?.match, "Needle");
  assert.ok(selected?.preview.contentPreview?.includes("filler"));
  assert.equal(
    (await searchDetail(selection, "selection"))?.snippet,
    undefined,
  );
  const detail = await searchDetail(document, "kind:pdf");
  assert.equal(detail?.preview.markdownPreview, "# Document\n\nUseful details");
  assert.equal(detail?.snippet, undefined);
  assert.equal(
    (await searchDetail(document, "words"))?.snippet?.match,
    "words",
  );
  assert.equal(document.markdownPreview, undefined);
  fs.unlinkSync(document.markdownPath!);
  assert.equal(
    (await searchDetail(document, ""))?.preview.contentPreview,
    "Searchable words",
  );
  fs.unlinkSync(document.contentPath!);
  assert.equal((await searchDetail(document, "needle"))?.snippet, undefined);
  assert.equal(await searchDetail(undefined, ""), undefined);
});

test("superseded queries stop scheduling work and a new query still succeeds", async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeBundle(root, "2026-07-16/120000-abcd", "selection", {
    "content.txt": "Needle",
  });
  const [entry] = await scanSearchRows(root);
  const stop = new AbortController();
  let visits = 0;
  const watched = {
    ...entry,
    get meta() {
      visits++;
      return entry.meta;
    },
  };
  const old = searchBundles(Array(200).fill(watched), "old", stop.signal);
  const started = visits;
  assert.ok(started > 0 && started < 200);
  stop.abort();
  await assert.rejects(old, { name: "AbortError" });
  assert.equal(visits, started);
  assert.deepEqual(await searchBundles([entry], "needle"), [entry]);
});

test("search yields to the event loop while scanning and keeps newest-first order", async (t) => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 75; i++) {
    writeBundle(
      root,
      "2026-07-16/120000-" + i.toString(16).padStart(4, "0"),
      "selection",
      { "content.txt": "line" },
    );
  }
  let yielded = false;
  setImmediate(() => {
    yielded = true;
  });
  const entries = await scanSearchRows(root);
  assert.ok(yielded);
  assert.equal(entries.length, 75);
  assert.equal(entries.at(-1)?.meta.id, "2026-07-16/120000-0000");
});

test("parseQuery separates words from kind:, app: and tag: filters", () => {
  assert.deepEqual(
    parseQuery("  Memory kind:PDF app:chrome tag:agents graph "),
    {
      terms: ["memory", "graph"],
      kinds: ["pdf"],
      apps: ["chrome"],
      tags: ["agents"],
    },
  );
  // Nothing after the colon, or an unknown key: an ordinary word.
  assert.deepEqual(parseQuery("kind: node:fs").terms, ["kind:", "node:fs"]);
  assert.deepEqual(queryTerms("kind:pdf routing"), ["routing"]);
});

test("filters narrow a search by kind, app and tag; words still match text", async () => {
  const root = tempRoot();
  const make = (
    id: string,
    kind: CaptureKind,
    text: string,
    over: Partial<CaptureMeta>,
  ) => {
    const { dir, meta } = writeBundle(root, id, kind, { "content.txt": text });
    fs.writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({ ...meta, ...over }),
    );
  };
  make("2026-07-16/120001-aaaa", "pdf", "routing paper", {
    source: { app: "com.google.Chrome", appName: "Google Chrome" },
    tags: ["Agents", "memory", "to read"],
  });
  make("2026-07-16/120002-bbbb", "webpage", "routing blog post", {
    source: { app: "com.apple.Safari", appName: "Safari" },
    tags: ["agents"],
  });
  make("2026-07-16/120003-cccc", "selection", "an unrelated quote", {
    source: { app: "com.apple.Notes", appName: "Notes" },
  });
  const entries = scanBundles(root);
  const ids = async (query: string) =>
    (await searchBundles(entries, query))
      .map((e) => e.meta.id.slice(-4))
      .sort();

  assert.deepEqual(await ids("kind:pdf"), ["aaaa"]);
  assert.deepEqual(await ids("kind:web"), ["bbbb"]); // a prefix is enough
  assert.deepEqual(await ids("kind:pdf kind:sel"), ["aaaa", "cccc"]);
  assert.deepEqual(await ids("app:chrome"), ["aaaa"]);
  assert.deepEqual(await ids("app:com.apple"), ["bbbb", "cccc"]);
  assert.deepEqual(await ids("tag:agents"), ["aaaa", "bbbb"]);
  assert.deepEqual(await ids("tag:agents tag:memory"), ["aaaa"]);
  assert.deepEqual(await ids('tag:"To Read" tag:memory routing'), ["aaaa"]);
  assert.deepEqual(await ids('tag:"to read" app:"Google Chrome"'), ["aaaa"]);
  assert.deepEqual(await ids('tag:"to read" app:safari'), []);
  assert.deepEqual(queryTerms('tag:"to read" kind:pdf graph'), ["graph"]);
  assert.deepEqual(await ids("routing kind:web"), ["bbbb"]);
  assert.deepEqual(await ids("routing kind:sel"), []);
  assert.deepEqual(await ids("kind:pdf app:safari"), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test("walkBundles yields every bundle with its files, newest first", () => {
  const root = tempRoot();
  writeBundle(root, "2026-07-15/090000-aaaa", "selection", {
    "content.txt": "older",
  });
  writeBundle(root, "2026-07-16/120000-bbbb", "pdf", {
    "content.pdf": "%PDF",
    "content.md": "# T",
  });
  fs.mkdirSync(path.join(root, "2026-07-16", "not-a-bundle"));
  fs.mkdirSync(path.join(root, "processed"));
  const walked = [...walkBundles(root)].map((b) => [
    b.meta.id,
    b.files.sort().join(","),
  ]);
  assert.deepEqual(walked, [
    ["2026-07-16/120000-bbbb", "content.md,content.pdf,meta.json"],
    ["2026-07-15/090000-aaaa", "content.txt,meta.json"],
  ]);
  assert.equal(scanBundles(root)[0].markdownPath?.endsWith("content.md"), true);
  assert.deepEqual([...walkBundles(path.join(root, "missing"))], []);
  fs.rmSync(root, { recursive: true, force: true });
});
