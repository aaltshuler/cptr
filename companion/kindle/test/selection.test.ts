import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { promisify } from "node:util";
import type { PageRequest } from "../src/notebook.js";

const first = "B000000001";
const other = "B000000002";

test("saved Kindle selection", { timeout: 15000 }, async (t) => {
  const home = mkdtempSync("/tmp/cptr-select-");
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  // Resolve the same paths the installed CLI uses, under a disposable HOME.
  const { local, socketPath } = await import("../cli/paths.js");
  assert.equal(local, join(home, ".local/share/cptr/kindle"));
  const { readSelection, writeSelection } = await import("../cli/selection.js");
  const file = join(local, "selection.json");
  t.beforeEach(() => {
    rmSync(join(home, ".local"), { recursive: true, force: true });
    mkdirSync(local, { recursive: true, mode: 0o700 });
  });

  await t.test(
    "no preference, all, none and specific books are distinct on disk",
    () => {
      assert.equal(readSelection(), null);
      assert.deepEqual(readdirSync(local), []);
      for (const value of [[first, other], [], [other], null]) {
        writeSelection(value);
        assert.deepEqual(readSelection(), value);
        assert.deepEqual(readdirSync(local), ["selection.json"]);
        assert.equal(statSync(file).mode & 0o777, 0o600);
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
          version: 1,
          selection: value,
        });
      }
    },
  );

  await t.test(
    "invalid writes preserve an existing choice, invalid reads never imply all",
    () => {
      writeSelection([first]);
      for (const invalid of [
        ["bad"],
        [first, first],
        [first.toLowerCase()],
        ["B000000001/"],
        [first, ""],
      ]) {
        assert.throws(
          () => writeSelection(invalid),
          /Invalid Kindle selection/,
        );
        assert.deepEqual(readSelection(), [first]);
      }
      for (const raw of [
        "private malformed JSON",
        "null",
        "{}",
        '{"version":1}',
        '{"version":2,"selection":null}',
        '{"version":1,"selection":null,"unknown":[]}',
        '{"version":1,"selection":"all"}',
        '{"version":1,"selection":[null]}',
        JSON.stringify({ version: 1, selection: [first, first] }),
        JSON.stringify({ version: 1, selection: ["bad"] }),
        JSON.stringify({ version: 1, selection: null }) +
          " ".repeat(1024 * 1024),
      ]) {
        writeFileSync(file, raw);
        assert.throws(readSelection, /Invalid Kindle selection/);
      }
      writeSelection([]);
      assert.deepEqual(readSelection(), []);
    },
  );

  await t.test("links and public paths cannot redirect a read or write", () => {
    const blocked = () => {
      assert.throws(readSelection);
      assert.throws(() => writeSelection(null));
    };
    writeSelection([first]);
    chmodSync(file, 0o644);
    blocked();
    chmodSync(file, 0o600);
    const target = join(home, "unrelated.json");
    renameSync(file, target);
    for (const link of [symlinkSync, linkSync]) {
      link(target, file);
      blocked();
      unlinkSync(file);
    }
    symlinkSync(join(home, "absent"), file);
    blocked();
    unlinkSync(file);
    assert.deepEqual(JSON.parse(readFileSync(target, "utf8")).selection, [
      first,
    ]);
    chmodSync(local, 0o755);
    blocked();
    chmodSync(local, 0o700);
    const outside = join(home, "other");
    renameSync(local, outside);
    symlinkSync(outside, local);
    blocked();
    assert.deepEqual(readdirSync(outside), []);
  });

  await t.test(
    "CLI previews skip unavailable IDs and explicit titles bypass preferences",
    async (t) => {
      const requests: PageRequest[] = [];
      const server = createServer((socket) => {
        createInterface({ input: socket }).on("line", (line) => {
          const request: PageRequest = JSON.parse(line);
          requests.push(request);
          const page =
            request.kind === "library"
              ? {
                  kind: "library",
                  next: "",
                  books: [
                    { asin: first, title: "One", author: "Author" },
                    { asin: other, title: "Two", author: "Author" },
                  ],
                }
              : {
                  kind: "book",
                  next: "",
                  rows: [],
                  expected: 0,
                  limit: "",
                  limitWarning: false,
                };
          socket.write(JSON.stringify({ page }) + "\n");
        });
      });
      server.listen(socketPath);
      await once(server, "listening");
      t.after(() => server.close());
      const run = (...args: string[]) =>
        promisify(execFile)(
          process.execPath,
          [
            "--import",
            "tsx",
            "cli/main.ts",
            "kindle",
            ...args,
            "new",
            "--dry-run",
          ],
          { env: { ...process.env, CPTR_DIR: "~/custom root" }, timeout: 5000 },
        );
      writeSelection([other, "B000000099"]);
      const { stdout } = await run();
      assert.match(
        stdout,
        /Dry run .*1 book checked · 1 selected book unavailable/,
      );
      assert.ok(stdout.includes(join(home, "custom root/processed/kindle")));
      assert.deepEqual(readSelection(), [other, "B000000099"]);
      assert.deepEqual(requests.splice(0), [
        { kind: "library" },
        { kind: "book", asin: other },
      ]);

      writeSelection([]);
      await assert.rejects(run(), /No Kindle books selected/);
      writeFileSync(file, "private broken data");
      await assert.rejects(run(), (err: Error) => {
        assert.match(err.message, /Invalid Kindle selection/);
        assert.doesNotMatch(err.message, /private broken data/);
        return true;
      });
      assert.deepEqual(requests, []);
      await run("One");
      assert.deepEqual(requests, [
        { kind: "library" },
        { kind: "book", asin: first },
      ]);
      assert.equal(readFileSync(file, "utf8"), "private broken data");
      assert.equal(existsSync(join(home, "custom root")), false);
    },
  );
});
