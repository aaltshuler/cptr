import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { bookHash, saveBook } from "../cli/store.js";

const book = { asin: "B000000001", title: "A Small Book", author: "A. Writer" };
const first = {
  id: "one",
  text: "A passage.\r\nA second line.",
  note: "Thinking",
  location: "42",
  page: "5",
  color: "blue",
};
const second = {
  ...first,
  id: "two",
  location: "60",
  text: "A later passage.",
  note: "",
};

async function target(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "cptr-kindle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "processed", "kindle");
}

test("first import writes a readable book, skips missing passages and leaves unchanged files alone", async (t) => {
  const dir = await target(t);
  const rows = [
    first,
    second,
    { ...first, id: "three", text: " ", note: "Note only" },
  ];
  const saved = await saveBook(dir, book, rows);
  const path = join(dir, "a-small-book-B000000001.md");
  assert.deepEqual(saved, {
    added: 2,
    updated: 0,
    path,
    hash: await bookHash(dir, book),
  });
  assert.match(saved.hash!, /^[a-f0-9]{64}$/);
  const text = await readFile(path, "utf8");
  assert.match(text, /# A Small Book\n\nA\. Writer/);
  assert.ok(text.includes("https://read.amazon.com/notebook?asin=B000000001"));
  assert.match(text, /> A passage\.\n> A second line\./);
  assert.match(text, /Location 42 · Page 5 · blue/);
  assert.match(text, /Thinking/);
  assert.doesNotMatch(text, /Note only/);
  const before = await stat(path);
  assert.deepEqual(await saveBook(dir, book, rows.reverse()), {
    added: 0,
    updated: 0,
    path,
    hash: saved.hash,
  });
  assert.equal((await stat(path)).ino, before.ino);
  assert.deepEqual(await readdir(dir), [basename(path)]);
});

test("preview computes changes without creating a folder or modifying any file", async (t) => {
  const dir = await target(t);
  const preview = await saveBook(dir, book, [first], true);
  assert.equal(preview.added, 1);
  await saveBook(dir, book, [{ ...first, text: "" }]);
  await assert.rejects(stat(dirname(dir)), { code: "ENOENT" });
  assert.deepEqual(await saveBook(dir, book, [first]), preview);
  const before = await readFile(preview.path);
  const { hash, ...changes } = await saveBook(
    dir,
    book,
    [second, { ...first, note: "Revised" }],
    true,
  );
  assert.deepEqual(changes, { added: 1, updated: 1, path: preview.path });
  assert.notEqual(hash, await bookHash(dir, book));
  assert.deepEqual(await readFile(preview.path), before);
});

test("revisions keep the quote and hand edits, including when a note reverts or is cleared", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first, second]);
  const original = await readFile(path, "utf8");
  await writeFile(
    path,
    original.replace("A passage.", "A passage. My edit.") +
      "\n## My thoughts\n",
  );
  for (const note of ["A revision", first.note, ""]) {
    const changed = [{ ...first, note }];
    assert.deepEqual(await saveBook(dir, book, changed), {
      added: 0,
      updated: 1,
      path,
      hash: await bookHash(dir, book),
    });
    assert.equal((await saveBook(dir, book, changed)).updated, 0);
  }
  const text = await readFile(path, "utf8");
  assert.equal(text.match(/> A passage\./g)?.length, 1);
  assert.match(
    text,
    /My edit\.[\s\S]*A revision[\s\S]*Note removed[\s\S]*A later passage\.[\s\S]*My thoughts/,
  );
});

test("fallback keys include location, normalize line endings and survive a missing id", async (t) => {
  const dir = await target(t);
  const row = { ...first, id: "" };
  assert.equal((await saveBook(dir, book, [row, row])).added, 1);
  assert.equal(
    (
      await saveBook(dir, book, [
        { ...first, text: first.text.replace("\r", "") },
      ])
    ).added,
    0,
  );
  assert.equal(
    (await saveBook(dir, book, [{ ...row, location: "43" }])).added,
    1,
  );
  assert.equal((await saveBook(dir, book, [second])).added, 1);
  assert.equal((await saveBook(dir, book, [{ ...second, id: "" }])).added, 0);
});

test("title changes and file renames keep the original book, while another edition stays separate", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first]);
  assert.equal(
    (await saveBook(dir, { ...book, title: "Another name" }, [first])).path,
    path,
  );
  const renamed = join(dir, "My own title.md");
  await rename(path, renamed);
  assert.deepEqual(await saveBook(dir, book, [first, second]), {
    added: 1,
    updated: 0,
    path: renamed,
    hash: await bookHash(dir, book),
  });
  const edition = await saveBook(dir, { ...book, asin: "B000000002" }, [first]);
  assert.notEqual(edition.path, renamed);
  assert.equal(edition.added, 1);
  assert.equal((await readdir(dir)).length, 2);
});

test("untrusted titles and passages cannot choose paths, forge markers or embed images", async (t) => {
  const dir = await target(t);
  const title = "../../" + "書".repeat(400) + "\n![Cover](https://example.org)";
  const text =
    "<img src=x>\n<!-- cptr-highlight -->\n![image](https://example.org/a)\n![[local image]]";
  const { path } = await saveBook(dir, { ...book, title }, [
    { ...first, text },
  ]);
  assert.equal(dirname(path), dir);
  assert.ok(Buffer.byteLength(basename(path)) <= 255);
  const md = await readFile(path, "utf8");
  assert.doesNotMatch(md, /!\[|<img|<!-- cptr-highlight -->/);
  assert.equal((await saveBook(dir, book, [{ ...first, text }])).added, 0);
  await assert.rejects(
    saveBook(dir, { ...book, asin: "../escape" }, [first]),
    /identifier/,
  );
});

test("refuses foreign files, symlinks, duplicate books and damaged markers without replacing data", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first], true);
  await mkdir(dir, { recursive: true });
  await writeFile(path, "Personal notes");
  await assert.rejects(saveBook(dir, book, [first]), /refusing/i);
  assert.equal(await readFile(path, "utf8"), "Personal notes");
  const moved = join(dirname(dir), "foreign.md");
  await rename(path, moved);
  await symlink(moved, path);
  await assert.rejects(saveBook(dir, book, [first]), /refusing/i);
  assert.equal(await readFile(moved, "utf8"), "Personal notes");
  await rm(path);
  await saveBook(dir, book, [first]);
  const copy = join(dir, "Other copy.md");
  await copyFile(path, copy);
  await assert.rejects(saveBook(dir, book, [second]), /multiple/i);
  await rm(copy);
  const damaged = (await readFile(path, "utf8")).replace(
    "cptr-highlight ",
    "cptr-highlight broken ",
  );
  await writeFile(path, damaged);
  await assert.rejects(saveBook(dir, book, [second]), /damaged/i);
  assert.equal(await readFile(path, "utf8"), damaged);
  assert.deepEqual(await readdir(dir), [basename(path)]);
});

test("a renamed Markdown file keeps its BOM, line endings, and indented user-edited marker", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first]);
  const local = join(dir, "My private book.MD");
  await rename(path, local);
  const original =
    "\uFEFF" +
    (await readFile(local, "utf8"))
      .replace("<!-- cptr-highlight", "  <!-- cptr-highlight")
      .replaceAll("\n", "\r\n");
  await writeFile(local, original);
  assert.equal((await saveBook(dir, book, [first])).added, 0);
  assert.equal(await readFile(local, "utf8"), original);
  const result = await saveBook(dir, book, [first, second]);
  assert.equal(result.added, 1);
  assert.equal(result.path, local);
  const merged = await readFile(local, "utf8");
  assert.ok(merged.startsWith(original));
  assert.doesNotMatch(merged, /(?<!\r)\n/);
  assert.deepEqual(await readdir(dir), ["My private book.MD"]);
});

test("two ids can share a passage, but an unidentified note cannot be attached to either", async (t) => {
  const dir = await target(t);
  const other = { ...first, id: "other", note: "Different note" };
  const { path, added } = await saveBook(dir, book, [first, other]);
  assert.equal(added, 2);
  const before = await readFile(path);
  await assert.rejects(
    saveBook(dir, book, [{ ...other, id: "", note: "Unassigned" }]),
    /Missing annotation id/,
  );
  assert.deepEqual(await readFile(path), before);
  const update = await saveBook(dir, book, [
    { ...other, note: "My correction" },
    first,
  ]);
  assert.equal(update.updated, 1);
  assert.match(
    await readFile(path, "utf8"),
    /Thinking[\s\S]*Different note[\s\S]*My correction/,
  );
});

test("a missing id can later resolve alongside another highlight with the same fallback key", async (t) => {
  const dir = await target(t);
  await saveBook(dir, book, [{ ...first, id: "" }]);
  const rows = [first, { ...first, id: "other", note: "A different note" }];
  assert.equal((await saveBook(dir, book, rows)).added, 1);
  assert.equal((await saveBook(dir, book, rows)).added, 0);
});

test("an id resolved mid-import preserves the note revision already added to the marker", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [{ ...first, id: "" }]);
  const changed = { ...first, note: "Revised note" };
  const result = await saveBook(dir, book, [{ ...changed, id: "" }, changed]);
  assert.equal(result.updated, 1);
  const text = await readFile(path, "utf8");
  assert.match(text, /Thinking[\s\S]*Revised note/);
  assert.equal((await saveBook(dir, book, [changed])).updated, 0);
});

test("duplicate local identity markers fail without silently attaching notes to the last copy", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first]);
  const text = await readFile(path, "utf8");
  const broken = text + text.match(/^<!-- cptr-highlight .*$/m)![0] + "\n";
  await writeFile(path, broken);
  await assert.rejects(
    saveBook(dir, book, [{ ...first, note: "Changed" }]),
    /Duplicate Kindle highlight/,
  );
  assert.equal(await readFile(path, "utf8"), broken);
});

test("a merge never replaces non-UTF-8 bytes in an existing file", async (t) => {
  const dir = await target(t);
  const { path } = await saveBook(dir, book, [first]);
  const edited = Buffer.concat([await readFile(path), Buffer.from([255, 254])]);
  await writeFile(path, edited);
  await assert.rejects(saveBook(dir, book, [second]));
  assert.deepEqual(await readFile(path), edited);
  assert.deepEqual(await readdir(dir), [basename(path)]);
});
