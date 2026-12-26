import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
  chmod,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { notebook } from "../cli/client.js";
import { openIndex } from "../cli/index.js";
import { decodeFrames, encodeFrame, parseRequest } from "../cli/protocol.js";

test("native framing handles fragmented and coalesced UTF-8 messages", async () => {
  const frame = encodeFrame({ text: "δοκιμή" });
  const replies = [];
  for await (const reply of decodeFrames(
    Readable.from([
      frame.subarray(0, 2),
      frame.subarray(2, 5),
      Buffer.concat([frame.subarray(5), frame]),
    ]),
  ))
    replies.push(reply);
  assert.deepEqual(replies, [{ text: "δοκιμή" }, { text: "δοκιμή" }]);
});

test("invalid lengths, truncated frames, malformed JSON and invalid UTF-8 fail closed", async () => {
  const frame = encodeFrame({ text: "Message" });
  for (const buffer of [
    frame.subarray(0, 1),
    frame.subarray(0, 8),
    Buffer.alloc(4),
    Buffer.from([1, 0, 0, 4]),
    Buffer.from([1, 0, 0, 0, 123]),
    Buffer.from([3, 0, 0, 0, 34, 255, 34]),
  ]) {
    await assert.rejects(decodeFrames(Readable.from([buffer])).next());
  }
  assert.throws(() => encodeFrame({ text: "x".repeat(1024 * 1024) }), /large/);
});

test("native requests are restricted to supported notebook fields", () => {
  const book = {
    kind: "book",
    asin: "B000000001",
    token: "cursor",
    limit: "limit",
  };
  assert.deepEqual(parseRequest(Buffer.from(JSON.stringify(book))), book);
  for (const input of [
    null,
    {},
    { kind: "url" },
    { ...book, asin: "invalid" },
    { ...book, path: "file" },
    { kind: "library", url: "https://example.com" },
    { kind: "library", token: 42 },
  ]) {
    assert.throws(() => parseRequest(Buffer.from(JSON.stringify(input))));
  }
});

async function fixture(t: TestContext) {
  const home = await mkdtemp("/tmp/cptr-test-");
  const env = { ...process.env, HOME: home, CPTR_DIR: join(home, "archive") };
  const dir = join(home, ".local/share/cptr/kindle");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const socketPath = join(dir, "notebook.sock");
  const hosts = new Set<ReturnType<typeof spawn>>();
  t.after(async () => {
    for (const host of hosts) {
      if (host.exitCode === null && !host.signalCode) {
        const exit = once(host, "exit");
        host.kill();
        await exit;
      }
    }
    await rm(home, { recursive: true, force: true });
  });
  function start() {
    const host = spawn(process.execPath, ["--import", "tsx", "cli/host.ts"], {
      env,
    });
    hosts.add(host);
    const frames = decodeFrames(host.stdout);
    const exit = once(host, "close");
    return { host, frames, exit };
  }
  async function connected() {
    const relay = start();
    assert.deepEqual((await relay.frames.next()).value, { ready: true });
    assert.ok((await stat(socketPath)).isSocket());
    return relay;
  }
  return { socketPath, dir, env, start, connected };
}

const shelf = {
  kind: "library",
  books: [{ asin: "B000000001", title: "My Book", author: "Writer" }],
  next: "",
};
const request = { kind: "library" } as const;

test(
  "the terminal reads through a private native host with no network, then reimports nothing",
  { timeout: 15000 },
  async (t) => {
    const { env, connected } = await fixture(t);
    const { host, frames } = await connected();
    const rows = [
      {
        text: "A synthetic passage",
        location: "1",
        page: "4",
        id: "a",
        note: "Note",
        color: "blue",
      },
    ];
    const reader = (async () => {
      for await (const { seq, request } of frames) {
        const page =
          request.kind === "library"
            ? shelf
            : {
                kind: "book",
                rows,
                next: "",
                limit: "",
                expected: 1,
                limitWarning: false,
              };
        host.stdin.write(encodeFrame({ seq, reply: { page } }));
      }
    })();
    for (const [args, expected] of [
      [["my_book", "new"], /1 new highlight/],
      [["new"], /No new highlights/],
    ] as const) {
      const cli = spawn(
        process.execPath,
        ["--import", "tsx", "cli/main.ts", "kindle", ...args],
        { env },
      );
      let out = "";
      cli.stdout.on("data", (b) => (out += b));
      cli.stderr.on("data", (b) => (out += b));
      const [code] = await once(cli, "close");
      assert.equal(code, 0, out);
      assert.match(out, expected);
      assert.doesNotMatch(out, /A synthetic passage/);
    }
    const target = join(env.CPTR_DIR, "processed/kindle");
    const [name] = await readdir(target);
    assert.equal(
      (await readFile(join(target, name), "utf8")).match(/A synthetic passage/g)
        ?.length,
      1,
    );
    host.stdin.end();
    await reader;
  },
);

test(
  "only one importer runs and late replies cannot reach a replacement client",
  { timeout: 10000 },
  async (t) => {
    const { socketPath, connected } = await fixture(t);
    const { host, frames } = await connected();
    const first = notebook(socketPath);
    const pending = assert.rejects(first.read(request), /disconnected/);
    const old = (await frames.next()).value;
    const other = notebook(socketPath);
    const busy = "Another Kindle import is running.";
    await assert.rejects(other.read(request), { message: busy });
    other.close();
    first.close();
    await pending;

    // The local read ends before the host necessarily sees the socket close.
    // Retry only an explicit busy reply. The next frame confirms admission.
    async function readAfterRelease() {
      for (;;) {
        t.signal.throwIfAborted();
        const next = notebook(socketPath);
        try {
          return await next.read(request);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== busy) throw error;
        } finally {
          next.close();
        }
      }
    }
    const [result] = await Promise.all([
      readAfterRelease(),
      frames.next().then(({ value: current }) => {
        assert.notEqual(current.seq, old.seq);
        host.stdin.write(
          encodeFrame({
            seq: old.seq,
            reply: { error: "Unexpected late reply" },
          }),
        );
        host.stdin.write(
          encodeFrame({ seq: current.seq, reply: { page: shelf } }),
        );
      }),
    ]);
    assert.deepEqual(result, shelf);
  },
);

test(
  "a stale socket is recovered and a second host cannot displace a live host",
  { timeout: 10000 },
  async (t) => {
    const { socketPath, connected, start } = await fixture(t);
    const stale = await connected();
    stale.host.kill("SIGKILL");
    await stale.exit;
    const { host, frames, exit } = await connected();
    const other = start();
    assert.equal((await other.exit)[0], 1);
    const client = notebook(socketPath);
    const read = client.read(request);
    const { seq } = (await frames.next()).value;
    host.stdin.write(encodeFrame({ seq, reply: { page: shelf } }));
    assert.deepEqual(await read, shelf);
    client.close();
    host.stdin.end();
    assert.equal((await exit)[0], 0);
  },
);

test(
  "Chrome disconnect fails a pending request without exposing a partial response",
  { timeout: 10000 },
  async (t) => {
    const { socketPath, connected } = await fixture(t);
    const { host, frames, exit } = await connected();
    const client = notebook(socketPath);
    const read = assert.rejects(client.read(request), /disconnected/);
    await frames.next();
    host.stdin.end();
    await read;
    client.close();
    assert.equal((await exit)[0], 0);
    assert.throws(() => notebook(socketPath), /disconnected/);
  },
);

test(
  "missing markers and wrong-shaped replies never count as successful reads",
  { timeout: 10000 },
  async (t) => {
    const { socketPath, connected } = await fixture(t);
    const { host, frames } = await connected();
    const client = notebook(socketPath);
    for (const page of [
      { ...shelf, next: undefined },
      { ...shelf, books: [{ title: true }] },
      { kind: "book", next: "" },
    ]) {
      const read = assert.rejects(
        client.read(request),
        /Unexpected Kindle reader/,
      );
      const { seq } = (await frames.next()).value;
      host.stdin.write(encodeFrame({ seq, reply: { page } }));
      await read;
    }
    client.close();
  },
);

test(
  "host and client reject non-socket paths and public directories",
  { timeout: 10000 },
  async (t) => {
    const { dir, socketPath, start } = await fixture(t);
    await writeFile(socketPath, "keep");
    assert.throws(() => notebook(socketPath), /Unexpected file/);
    assert.equal((await start().exit)[0], 1);
    await chmod(dir, 0o755);
    assert.throws(() => notebook(socketPath), /private directory/);
    assert.equal((await start().exit)[0], 1);
    assert.equal(await readFile(socketPath, "utf8"), "keep");
  },
);

async function controls(t: TestContext) {
  const { connected, socketPath, env } = await fixture(t);
  const { host, frames, exit } = await connected();
  const target = join(env.CPTR_DIR, "processed/kindle");
  let nextId = 0;
  async function send(command: unknown, extra = {}) {
    const controlId = ++nextId;
    host.stdin.write(encodeFrame({ controlId, command, ...extra }));
    const { value } = await frames.next();
    assert.equal(value.controlId, controlId);
    return value.result;
  }
  const status = () => send({ type: "status" });
  async function finished() {
    for (;;) {
      t.signal.throwIfAborted();
      const { job } = await status();
      if (job.state !== "running") return job;
    }
  }
  return {
    host,
    frames,
    exit,
    socketPath,
    env,
    target,
    send,
    status,
    finished,
  };
}

test(
  "Chrome controls reject unexpected fields, stale choices and empty syncs",
  { timeout: 10000 },
  async (t) => {
    const { host, socketPath, send, status, target, env } = await controls(t);
    const selection = ["B000000001"];
    const save = { type: "save", selection };
    const sync = { type: "sync", selection, dryRun: false };
    const initial = { selection: null, destination: target };
    for (const controlId of [0, -1, 1.2, "1"]) {
      host.stdin.write(encodeFrame({ controlId, command: save }));
    }
    assert.deepEqual(await status(), initial);
    for (const command of [
      { ...save, path: "/somewhere" },
      { ...save, selection: ["incorrect"] },
      { ...sync, selection: null, dryRun: "true" },
      { ...sync, selection: null, title: "Book" },
      { type: "run", command: "import" },
    ]) {
      assert.match((await send(command)).error, /Invalid/);
    }
    const local = notebook(socketPath);
    const injected = { ...request, controlId: 9, command: save };
    await assert.rejects(local.read(injected), /disconnected/);
    local.close();
    assert.deepEqual(await status(), initial);
    assert.match((await send(sync)).error, /selection changed/);
    assert.deepEqual(await send(save), { selection, destination: target });
    for (const dryRun of [false, true]) {
      assert.match(
        (await send({ ...sync, dryRun, selection: null })).error,
        /selection changed/,
      );
    }
    assert.deepEqual(
      (await send({ type: "save", selection: [] })).selection,
      [],
    );
    assert.match(
      (await send({ ...sync, selection: [] })).error,
      /at least one/,
    );
    await assert.rejects(stat(env.CPTR_DIR), { code: "ENOENT" });
  },
);

test(
  "Chrome and Terminal share the saved selection and index, and a full sync rereads only selected books",
  { timeout: 15000 },
  async (t) => {
    const { host, frames, send, status, finished, target, env, socketPath } =
      await controls(t);
    const asin = "B000000002";
    const selection = [asin];
    const annotatedDay = "2020-01-02";
    const library = {
      ...shelf,
      books: [
        ...shelf.books,
        { asin, title: "Chosen", author: "Test", annotatedDay },
      ],
    };
    const book = {
      kind: "book",
      rows: [
        {
          text: "Synthetic text",
          location: "4",
          page: "",
          id: "row",
          note: "",
          color: "",
        },
      ],
      next: "",
      limit: "",
      expected: 1,
      limitWarning: false,
    };
    const save = { type: "save", selection };
    assert.deepEqual(await send(save), { selection, destination: target });

    // The client can finish before the host receives its socket close.
    // Retry only the explicit refusal, never an accepted operation.
    async function afterRelease(command: unknown) {
      for (;;) {
        t.signal.throwIfAborted();
        const result = await send(command);
        if (result.error !== "Another Kindle import is running.") return result;
      }
    }

    async function serveBook() {
      const { value } = await frames.next();
      assert.deepEqual(value.request, { kind: "book", asin });
      host.stdin.write(encodeFrame({ seq: value.seq, reply: { page: book } }));
    }

    for (const dryRun of [true, false]) {
      const sync = { type: "sync", selection, dryRun };
      assert.equal((await afterRelease(sync)).job.state, "running");
      const { value } = await frames.next();
      assert.deepEqual(value.request, request);
      assert.equal((await status()).job.state, "running");
      assert.match((await send(sync)).error, /running/);
      assert.match((await send({ ...save, selection: null })).error, /running/);
      // A mixed frame must not satisfy the job's pending library request.
      assert.match(
        (
          await send(
            { type: "status" },
            { seq: value.seq, reply: { error: "mixed" } },
          )
        ).error,
        /Invalid/,
      );
      host.stdin.write(
        encodeFrame({ seq: value.seq, reply: { page: library } }),
      );
      await serveBook();
      const job = await finished();
      assert.equal(job.state, "done");
      assert.match(job.message, /1 new highlight/);
      assert.equal(job.message.includes("Dry run"), dryRun);
      assert.doesNotMatch(job.message, /Synthetic text/);
      const index = openIndex(target, dirname(socketPath)).entries;
      assert.deepEqual([...index.keys()], dryRun ? [] : [asin]);
      if (!dryRun) assert.equal(index.get(asin)?.day, annotatedDay);
      if (dryRun) await assert.rejects(stat(env.CPTR_DIR), { code: "ENOENT" });
    }
    const [name] = await readdir(target);
    assert.equal(name, "chosen-" + asin + ".md");
    const before = await readFile(join(target, name), "utf8");
    assert.match(before, /Synthetic text/);

    assert.deepEqual(await afterRelease(save), {
      selection,
      destination: target,
    });
    const cli = spawn(
      process.execPath,
      ["--import", "tsx", "cli/main.ts", "kindle", "new"],
      { env },
    );
    const closed = once(cli, "close");
    let out = "";
    cli.stdout.on("data", (chunk) => (out += chunk));
    cli.stderr.on("data", (chunk) => (out += chunk));
    const first = await Promise.race([frames.next(), closed.then(() => null)]);
    assert.ok(first, out);
    const { value } = first;
    assert.deepEqual(value.request, request);
    assert.match((await send({ ...save, selection: null })).error, /running/);
    host.stdin.write(encodeFrame({ seq: value.seq, reply: { page: library } }));

    // Any annotation request from the CLI here would be received instead
    // of the expected control reply. Only a forced refresh should read it.
    const full = await afterRelease({
      type: "sync",
      selection,
      dryRun: false,
      full: true,
    });
    assert.equal((await closed)[0], 0, out);
    assert.match(
      out,
      /No new highlights or notes · 1 book checked · 1 from index/,
    );
    assert.equal(full.job.state, "running");
    const { value: refresh } = await frames.next();
    assert.deepEqual(refresh.request, request);
    host.stdin.write(
      encodeFrame({ seq: refresh.seq, reply: { page: library } }),
    );
    await serveBook();
    const job = await finished();
    assert.equal(job.state, "done");
    assert.match(job.message, /No new highlights or notes · 1 book checked/);
    assert.doesNotMatch(job.message, /from index/);
    assert.deepEqual(await readdir(target), [name]);
    assert.equal(await readFile(join(target, name), "utf8"), before);
    assert.deepEqual(await afterRelease({ ...save, selection: null }), {
      selection: null,
      destination: target,
    });
  },
);

test(
  "failed Chrome jobs report their error, clear on save and stop on disconnect",
  { timeout: 10000 },
  async (t) => {
    const { host, send, finished, frames, target, env, exit } =
      await controls(t);
    const sync = { type: "sync", selection: null, dryRun: false };
    assert.equal((await send(sync)).job.state, "running");
    const { value } = await frames.next();
    host.stdin.write(
      encodeFrame({ seq: value.seq, reply: { error: "Network failed." } }),
    );
    assert.deepEqual(await finished(), {
      state: "failed",
      message: "Network failed.",
    });
    assert.deepEqual(await send({ type: "save", selection: null }), {
      selection: null,
      destination: target,
    });
    assert.equal((await send(sync)).job.state, "running");
    await frames.next();
    host.stdin.end();
    assert.equal((await exit)[0], 0);
    await assert.rejects(stat(env.CPTR_DIR), { code: "ENOENT" });
  },
);
