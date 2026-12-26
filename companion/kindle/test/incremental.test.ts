import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand, runImport, type Command } from "../cli/import.js";
import type { Checkpoint } from "../cli/index.js";
import type { ImportBook, ImportPage, PageRequest } from "../src/notebook.js";
import { requestPacer } from "../src/pace.js";
import { library } from "../src/library.js";

const day = 86_400_000;
const now = Date.parse("2026-06-15T12:00:00Z");
const old = "2026-06-01";
const request = { title: "", dryRun: false };

test("overlapping shelf pages cannot hide a changed annotation date", async () => {
  const first = {
    asin: "B000000001",
    title: "One",
    author: "Writer",
    annotatedDay: old,
  };
  const other = { ...first, asin: "B000000002", title: "Two" };
  const books = await library(async ({ token }) =>
    token
      ? {
          kind: "library",
          books: [{ ...first, annotatedDay: "2026-06-15" }, other],
          next: "",
        }
      : { kind: "library", books: [first], next: "next" },
  );
  assert.equal(books[0].annotatedDay, undefined);
  assert.equal(books[1].annotatedDay, old);
});

async function fixture(t: TestContext, count = 1) {
  const root = await mkdtemp(join(tmpdir(), "cptr-refresh-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "kindle");
  const entries = new Map<string, Checkpoint>();
  const books: ImportBook[] = Array.from({ length: count }, (_, i) => ({
    asin: "B" + String(i).padStart(9, "0"),
    title: "Example " + i,
    author: "Test",
    annotatedDay: old,
  }));
  const fetched: string[] = [];
  const source = {
    fail: false,
    note: "First note",
    limited: false,
    empty: false,
  };
  const read = async (req: PageRequest): Promise<ImportPage> => {
    if (req.kind === "library") return { kind: "library", books, next: "" };
    fetched.push(req.asin);
    if (source.fail) throw new Error("Failed to load annotations.");
    return {
      kind: "book",
      next: "",
      expected: source.empty ? 0 : 1,
      limit: "",
      limitWarning: source.limited,
      rows: source.empty
        ? []
        : [
            {
              text: "A quote.",
              id: "abc",
              location: "4",
              page: "",
              color: "",
              note: source.note,
            },
          ],
    };
  };
  async function run(
    options: Partial<Command> = {},
    time = now,
    selected: string[] | null = null,
  ) {
    fetched.length = 0;
    return runImport(
      read,
      directory,
      { ...request, ...options },
      undefined,
      selected,
      entries,
      time,
    );
  }
  return { books, entries, directory, fetched, source, run };
}

test("new accepts a full recheck in either flag order and rejects ambiguous requests", () => {
  for (const flags of [
    ["--full", "--dry-run"],
    ["--dry-run", "--full"],
  ])
    assert.deepEqual(parseCommand(["kindle", "new", ...flags]), {
      title: "",
      full: true,
      dryRun: true,
    });
  for (const flags of [
    ["--full", "--full"],
    ["--force"],
    ["--full", "--dry-run", "--full"],
  ])
    assert.throws(() => parseCommand(["kindle", "new", ...flags]), /Usage/);
});

test("a repeat checks only changed books, preserves publisher warnings and respects explicit overrides", async (t) => {
  const { source, run, fetched, books, entries } = await fixture(t, 3);
  source.limited = true;
  assert.equal((await run()).added, 3);
  assert.equal(entries.size, 3);
  source.limited = false;
  const result = await run();
  assert.equal(result.cached, 3);
  assert.deepEqual(fetched, []);
  assert.equal(result.limited, 3);
  books[1].annotatedDay = "2026-06-05";
  source.note = "Revised";
  assert.equal((await run()).updated, 1);
  assert.deepEqual(fetched, [books[1].asin]);
  assert.equal((await run({ full: true }, now, [books[0].asin])).updated, 1);
  assert.deepEqual(fetched, [books[0].asin]);
  assert.equal(
    (await run({ title: books[2].title }, now, [books[0].asin])).updated,
    1,
  );
  assert.deepEqual(fetched, [books[2].asin]);
});

test("same-day edits remain eligible until a later verified read, even after a gap", async (t) => {
  const { source, books, run, fetched } = await fixture(t);
  books[0].annotatedDay = "2026-06-15";
  await run();
  source.note = "Later today";
  assert.equal((await run({}, now + 3600000)).updated, 1);
  source.note = "Before midnight";
  assert.equal((await run({}, now + day * 3)).updated, 1);
  assert.equal((await run({}, now + day * 3)).cached, 1);
  delete books[0].annotatedDay;
  await run();
  assert.equal(fetched.length, 1);
  books[0].annotatedDay = "2026-06-15";
  assert.equal((await run({}, now + day * 3)).cached, 0);
});

test("preview and failed checks never advance the index, and deleted or edited Markdown is rechecked", async (t) => {
  const { directory, entries, run, source, fetched } = await fixture(t);
  await run({ dryRun: true });
  assert.equal(entries.size, 0);
  await run();
  const path = join(directory, (await readdir(directory))[0]);
  const before = await readFile(path, "utf8");
  await writeFile(path, before + "My thoughts\n");
  await run();
  assert.equal(fetched.length, 1);
  assert.equal(await readFile(path, "utf8"), before + "My thoughts\n");
  assert.equal((await run()).cached, 1);
  const snapshots = [...entries];
  source.note = "Changed";
  assert.equal((await run({ full: true, dryRun: true })).updated, 1);
  assert.deepEqual([...entries], snapshots);
  source.fail = true;
  await assert.rejects(run({ full: true }), /Failed to load/);
  assert.equal(entries.size, 0);
  source.fail = false;
  assert.equal((await run()).updated, 1);
  await rm(path);
  assert.equal((await run()).added, 1);
  assert.match(await readFile(path, "utf8"), /Changed/);
});

test("older unchanged books rotate in small groups and expire after 30 days", async (t) => {
  const { source, run, fetched, books } = await fixture(t, 12);
  source.empty = true;
  await run();
  assert.equal((await run({}, now + day - 1)).cached, 12);
  assert.equal((await run({}, now + day)).cached, 7);
  assert.deepEqual(
    fetched,
    books.slice(0, 5).map((b) => b.asin),
  );
  assert.equal((await run({}, now + day)).cached, 7);
  assert.deepEqual(
    fetched,
    books.slice(5, 10).map((b) => b.asin),
  );
  assert.equal((await run({}, now + day)).cached, 10);
  assert.equal((await run({}, now + day * 31)).cached, 0);
});

test("request pacing credits time already spent waiting for Amazon", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const pace = requestPacer();
  await pace();
  t.mock.timers.tick(250);
  let started = false;
  const next = pace().then(() => {
    started = true;
  });
  t.mock.timers.tick(149);
  await Promise.resolve();
  assert.equal(started, false);
  t.mock.timers.tick(1);
  await next;
  t.mock.timers.tick(1200);
  await pace();
});
