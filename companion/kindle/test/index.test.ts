import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { openIndex, type Checkpoint } from "../cli/index.js";

const asin = "B000000001";
const other = "B000000002";
const mark: Checkpoint = {
  day: "2024-02-29",
  verifiedAt: Date.UTC(2024, 2, 2),
  hash: "0123456789abcdef".repeat(4),
  limited: true,
};

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cptr-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "private");
  mkdirSync(folder, { mode: 0o700 });
  const destination = join(root, "private title", "processed", "kindle");
  const key = createHash("sha256").update(resolve(destination)).digest("hex");
  const file = join(folder, `index-${key}.json`);
  return {
    root,
    folder,
    destination,
    file,
    open: () => openIndex(destination, folder),
  };
}

test("checkpoints are private and scoped to the resolved destination", (t) => {
  const { open, folder, destination, file } = fixture(t);
  const cache = open();
  assert.equal(cache.entries.size, 0);
  cache.entries.set(asin, mark);
  cache.entries.set(other, { ...mark, hash: null, limited: false });
  assert.deepEqual(readdirSync(folder), []);
  cache.flush();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const before = statSync(file).ino;
  const data = readFileSync(file, "utf8");
  assert.ok(!data.includes("private title"));
  assert.deepEqual(JSON.parse(data), {
    version: 1,
    entries: Object.fromEntries(cache.entries),
  });
  assert.deepEqual(
    openIndex(destination + "/../kindle/", folder).entries,
    cache.entries,
  );
  const separate = openIndex(destination + "-other", folder);
  assert.equal(separate.entries.size, 0);
  separate.flush();
  assert.deepEqual(open().entries, cache.entries);
  cache.entries.delete(asin);
  cache.flush();
  assert.notEqual(statSync(file).ino, before);
  assert.deepEqual(open().entries, cache.entries);
  assert.equal(readdirSync(folder).length, 2);
  assert.equal(existsSync(destination), false);
});

test("bad files fall back to an empty index and can be rebuilt", (t) => {
  const { open, file } = fixture(t);
  const records = { [asin]: mark };
  for (const invalid of [
    "invalid JSON",
    "null",
    "[]",
    "{}",
    '{"version":1,"entries":null}',
    JSON.stringify({ version: 2, entries: records }),
    JSON.stringify({ version: 1, entries: records, extra: "invalid" }),
    JSON.stringify({ version: 1, entries: [records] }),
  ]) {
    writeFileSync(file, invalid, { mode: 0o600 });
    assert.equal(open().entries.size, 0);
    assert.equal(readFileSync(file, "utf8"), invalid);
  }
  // Whitespace keeps the JSON valid, so the file-size guard must reject it.
  writeFileSync(
    file,
    JSON.stringify({ version: 1, entries: records }) +
      " ".repeat(16 * 1024 * 1024),
  );
  assert.equal(open().entries.size, 0);
  const rebuilt = open();
  rebuilt.entries.set(asin, mark);
  rebuilt.flush();
  assert.deepEqual(open().entries, rebuilt.entries);
});

test("invalid checkpoints cannot skip a book or leak arbitrary fields on flush", (t) => {
  const { open, file } = fixture(t);
  for (const invalid of [
    null,
    [],
    {},
    { ...mark, day: "2023-02-29" },
    { ...mark, day: "yesterday" },
    { ...mark, verifiedAt: -1 },
    { ...mark, verifiedAt: "1" },
    { ...mark, verifiedAt: 1.5 },
    { ...mark, verifiedAt: Date.now() + 86400000 },
    { ...mark, hash: "abc" },
    { ...mark, hash: "A".repeat(64) },
    { ...mark, hash: false },
    { ...mark, limited: "true" },
    { ...mark, notes: "private note" },
  ]) {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        entries: { [asin]: mark, [other]: invalid, bad: mark },
      }),
      { mode: 0o600 },
    );
    const cache = open();
    assert.deepEqual([...cache.entries], [[asin, mark]]);
    cache.entries.set(other, invalid as Checkpoint);
    cache.entries.set("private title", mark);
    cache.flush();
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      version: 1,
      entries: { [asin]: mark },
    });
  }
});

test("unsafe files and folders force a reread without replacing anything", (t) => {
  const { open, file, folder, root } = fixture(t);
  const cache = open();
  cache.entries.set(asin, mark);
  cache.flush();
  const blocked = () => {
    assert.equal(open().entries.size, 0);
    assert.throws(() => cache.flush());
  };
  chmodSync(file, 0o644);
  blocked();
  chmodSync(file, 0o600);
  const target = join(root, "unrelated.json");
  renameSync(file, target);
  const before = readFileSync(target);
  for (const link of [symlinkSync, linkSync]) {
    link(target, file);
    blocked();
    unlinkSync(file);
  }
  assert.deepEqual(readFileSync(target), before);
  const missing = join(root, "missing");
  symlinkSync(missing, file);
  blocked();
  assert.equal(existsSync(missing), false);
  unlinkSync(file);
  renameSync(target, file);
  chmodSync(folder, 0o755);
  blocked();
  chmodSync(folder, 0o700);
  const outside = join(root, "outside");
  renameSync(folder, outside);
  symlinkSync(outside, folder);
  blocked();
  assert.deepEqual(readFileSync(file), before);
});
