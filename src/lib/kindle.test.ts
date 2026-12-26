import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importKindle, kindleArguments } from "./kindle";

test("Raycast only requests the saved scope for an explicit new", () => {
  assert.deepEqual(kindleArguments(" new "), ["kindle", "new"]);
  assert.deepEqual(kindleArguments("cptr kindle NEW"), ["kindle", "new"]);
  for (const query of ["", "  ", '"" new', "--help new", "Deep Work"])
    assert.throws(() => kindleArguments(query), /Enter new/);
});

test("full rechecks keep the title and accept both flag orders exactly once", () => {
  assert.deepEqual(kindleArguments("new --full"), ["kindle", "new", "--full"]);
  for (const flags of [
    ["--dry-run", "--full"],
    ["--full", "--dry-run"],
  ]) {
    assert.deepEqual(
      kindleArguments('cptr kindle "Deep Work" new ' + flags.join("  ")),
      ["kindle", "Deep Work", "new", ...flags],
    );
  }
  for (const query of [
    "new --full --full",
    "new --dry-run --full --DRY-RUN",
    "new --full --unknown",
    "Deep Work --full new",
    "Deep Work -f new",
    "new --full=true",
    "--full",
  ])
    assert.throws(() => kindleArguments(query), /Enter new/);
});

test("one book can be entered directly or pasted from Terminal", () => {
  for (const query of [
    "Deep Work new",
    'cptr kindle "Deep Work" new',
    "'Deep Work' new",
  ])
    assert.deepEqual(kindleArguments(query), ["kindle", "Deep Work", "new"]);
});

test("a preview cannot turn into a write or a broader import", () => {
  assert.deepEqual(kindleArguments("new --dry-run"), [
    "kindle",
    "new",
    "--dry-run",
  ]);
  assert.deepEqual(kindleArguments('cptr kindle "Deep Work" new --dry-run'), [
    "kindle",
    "Deep Work",
    "new",
    "--dry-run",
  ]);
  for (const query of [
    '"" new --dry-run',
    "new --dryrun",
    "new --dry-run new",
    "Deep Work --dry-run new",
    "new --dry-run --dry-run",
    "   --dry-run",
  ])
    assert.throws(() => kindleArguments(query), /Enter new/);
});

test("Raycast passes literal argv and the captures folder, streams progress and reports the final result", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cptr kindle "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "cptr");
  const progress: string[] = [];
  const run = (query: string) =>
    importKindle(query, root, (message) => progress.push(message), cli);
  await assert.rejects(run("new"), /npm run setup/);
  writeFileSync(
    cli,
    `#!${process.execPath}
      console.error("Progress: Reading library");
      if (process.argv.length === 4) {
        console.error("Open Chrome and sign in.");
        process.exitCode = 1;
      } else {
        console.error("Progress: Book 1 of 1");
        console.log("Intermediate output");
        console.log(JSON.stringify([process.env.CPTR_DIR, ...process.argv.slice(2)]));
      }
    `,
    { mode: 0o700 },
  );
  const title = "A Writer's Guide to $HOME & *";
  assert.deepEqual(JSON.parse(await run(title + " new")), [
    root,
    "kindle",
    title,
    "new",
  ]);
  assert.deepEqual(progress, ["Reading library", "Book 1 of 1"]);
  assert.deepEqual(JSON.parse(await run(title + " new --dry-run")), [
    root,
    "kindle",
    title,
    "new",
    "--dry-run",
  ]);
  assert.deepEqual(JSON.parse(await run(title + " new --full --dry-run")), [
    root,
    "kindle",
    title,
    "new",
    "--full",
    "--dry-run",
  ]);
  await assert.rejects(run("new"), /Open Chrome and sign in/);
  writeFileSync(cli, "#!/bin/sh\nexit 0\n");
  await assert.rejects(run("new"), /returned no result/);
});
