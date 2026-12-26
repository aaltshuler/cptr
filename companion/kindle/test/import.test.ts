import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchingBooks, parseCommand, runImport } from "../cli/import.js";
import type { ImportPage, PageRequest } from "../src/notebook.js";

const books = ["Déep Work", "Deep Work Journal"].map((title, i) => ({
  asin: "B00000000" + i,
  title,
  author: "Writer",
}));
const shelf = {
  kind: "library",
  books,
  next: "",
} as const satisfies ImportPage;
const first = {
  id: "a",
  text: "First",
  note: "",
  color: "blue",
  location: "8",
  page: "4",
};
const last = { ...first, id: "b", text: "Second" };
const page = {
  kind: "book",
  rows: [first],
  limit: "",
  limitWarning: false,
  expected: null,
  next: "",
} as const satisfies ImportPage;
const browse = parseCommand(["kindle", "new"]);

test("the terminal accepts new alone, title words and a literal ASIN", () => {
  assert.deepEqual(browse, { title: "", dryRun: false });
  const { title, dryRun } = parseCommand([
    "kindle",
    "Deep",
    "Work",
    "new",
    "--dry-run",
  ]);
  assert.equal(dryRun, true);
  for (const query of [
    title,
    "deep_work",
    "DEEP-WORK",
    books[0].asin.toLowerCase(),
  ]) {
    assert.deepEqual(matchingBooks(books, query), books.slice(0, 1));
  }
  assert.deepEqual(matchingBooks(books, "journal"), books.slice(1));
  assert.throws(
    () => matchingBooks(books, "work"),
    /2 books match.*B000000000.*B000000001/,
  );
  assert.throws(() => matchingBooks(books, "no matches"), /No matching/);
  for (const args of [
    [],
    ["kindle", "all"],
    ["kindle", "", "new"],
    ["kindle", "--bogus", "new"],
    ["kindle", "Deep Work --dry-run", "new"],
    ["kindle", "new", "--dry-run", "--dry-run"],
  ]) {
    assert.throws(() => parseCommand(args), /Usage/);
  }
});

test("exact title, edition and ambiguous matches are resolved before reading any books", async () => {
  const editions = [books[0], { ...books[1], title: "DEEP-WORK" }];
  assert.throws(() => matchingBooks(editions, "deep_work"), /2 books match/);
  assert.deepEqual(matchingBooks(editions, editions[1].asin), [editions[1]]);
  assert.throws(() => matchingBooks(editions, "---"), /Enter a book/);
  assert.deepEqual(
    matchingBooks([{ ...books[0], title: "日本語の本" }], "日本語").map(
      (b) => b.asin,
    ),
    [books[0].asin],
  );
  let requests = 0;
  await assert.rejects(
    runImport(
      async (request) => {
        requests++;
        assert.equal(request.kind, "library");
        return { ...shelf, books: editions };
      },
      "unused",
      { ...browse, title: "Deep Work", dryRun: true },
    ),
    /2 books match/,
  );
  assert.equal(requests, 1);
});

test("title lookup follows the full library but only reads one book, then new imports the rest", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cptr-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "processed", "kindle");
  const seen: PageRequest[] = [];
  const read = async (request: PageRequest): Promise<ImportPage> => {
    seen.push(request);
    if (request.kind === "library") {
      return request.token
        ? { ...shelf, books: [books[1]] }
        : { ...shelf, books: [books[0]], next: "more" };
    }
    if (request.asin === books[0].asin) return page;
    if (!request.token)
      return { ...page, next: "p2", limit: "state", expected: 2 };
    assert.equal(request.limit, "state");
    return { ...page, rows: [last], limitWarning: true };
  };
  const single = { ...browse, title: "journal" };
  assert.equal(
    (await runImport(read, dir, { ...single, dryRun: true })).added,
    2,
  );
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual(seen, [
    { kind: "library" },
    { kind: "library", token: "more" },
    { kind: "book", asin: books[1].asin },
    { kind: "book", asin: books[1].asin, token: "p2", limit: "state" },
  ]);
  assert.deepEqual(await runImport(read, dir, single), {
    books: 1,
    changed: 1,
    added: 2,
    updated: 0,
    limited: 1,
  });
  const [name] = await readdir(dir);
  const original = await readFile(join(dir, name), "utf8");
  assert.match(original, /First[\s\S]*Second/);
  assert.equal((await runImport(read, dir, browse)).added, 1);
  assert.equal((await readdir(dir)).length, 2);
  assert.equal((await runImport(read, dir, browse)).changed, 0);
  assert.equal(await readFile(join(dir, name), "utf8"), original);
});

test("ambiguous titles, missing and repeated cursors and failed books produce no partial files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cptr-incomplete-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const pages of [
    [{ ...shelf, next: null }],
    [shelf, { ...page, next: null }],
    [shelf, { ...page, expected: 100 }],
    [shelf, { ...page, next: "x" }, { ...page, next: "x" }],
    [shelf, { ...page, next: "x" }, page],
    [
      shelf,
      { ...page, next: "x", expected: 2 },
      { ...page, rows: [last], expected: 3 },
    ],
    [shelf, { ...page, next: "x" }],
  ]) {
    const queue: ImportPage[] = [...pages];
    await assert.rejects(
      runImport(
        async () => {
          const p = queue.shift();
          if (!p) throw new Error("Network failed");
          return p;
        },
        dir,
        browse,
      ),
      /Missing|Stopped/,
    );
  }
  await assert.rejects(
    runImport(async () => shelf, dir, { ...browse, title: "work" }),
    /2 books match/,
  );
  assert.deepEqual(await readdir(dir), []);
});

test("a failed continuation leaves earlier books committed and the next retry fills only the gap", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cptr-resume-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let fail = true;
  const read = async (request: PageRequest): Promise<ImportPage> => {
    if (request.kind === "library") return shelf;
    if (request.asin === books[0].asin) return page;
    if (!request.token) return { ...page, next: "more" };
    if (fail) throw new Error("Network failed.");
    return { ...page, rows: [last], expected: 2, next: null };
  };
  await assert.rejects(
    runImport(read, dir, { ...browse, dryRun: true }),
    /book 2 of 2\. No files changed\. Network failed/,
  );
  assert.deepEqual(await readdir(dir), []);
  await assert.rejects(
    runImport(read, dir, browse),
    /book 2 of 2\. 1 book saved/,
  );
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  const committed = join(dir, files[0]);
  const before = await readFile(committed);
  fail = false;
  assert.deepEqual(await runImport(read, dir, browse), {
    books: 2,
    changed: 1,
    added: 2,
    updated: 0,
    limited: 0,
  });
  assert.deepEqual(await readFile(committed), before);
  const complete = await readdir(dir);
  assert.equal(complete.length, 2);
  const second = join(
    dir,
    complete.find((name) => name !== files[0])!,
  );
  const original = await readFile(second);
  fail = true;
  await assert.rejects(runImport(read, dir, browse), /No files changed/);
  assert.deepEqual(await readFile(second), original);
});

test("a repeated ASIN must not silently change which title is imported", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cptr-library-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const firstPage = { ...shelf, books: [books[0]], next: "continue" };
  for (const title of ["Conflicting title", ""]) {
    const read = async (request: PageRequest): Promise<ImportPage> => {
      if (request.kind === "book") return page;
      return request.token
        ? { ...shelf, books: [{ ...books[0], title }, books[1]] }
        : firstPage;
    };
    const attempt = runImport(read, dir, { title: "Deep Work", dryRun: true });
    if (title) await assert.rejects(attempt, /different titles/);
    else assert.equal((await attempt).books, 1);
  }
  assert.deepEqual(await readdir(dir), []);
});
