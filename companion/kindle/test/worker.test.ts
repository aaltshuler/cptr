import { test } from "node:test";
import assert from "node:assert/strict";
import type { PageRequest } from "../src/notebook.js";

type Receiver = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  reply: (response: unknown) => void,
) => unknown;
function event<T>() {
  let callback: T;
  return {
    addListener(fn: T) {
      callback = fn;
    },
    get fire() {
      return callback;
    },
  };
}
function makePort() {
  return {
    onMessage: event<(message: unknown) => void>(),
    onDisconnect: event<() => void>(),
    replies: [] as unknown[],
    postMessage(value: unknown) {
      this.replies.push(value);
    },
    disconnect() {
      this.onDisconnect.fire();
    },
  };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("worker lifecycle and trust boundaries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let opens = 0;
  let creates = 0;
  let closes = 0;
  const book = { asin: "B000000001", title: "PRIVATE", author: "Writer" };
  const shelf = { kind: "library", books: [book], next: "" };
  let pickerPage: (request: PageRequest) => unknown = () => shelf;
  const ports: ReturnType<typeof makePort>[] = [];
  const clicked = event<() => void>();
  const runtime = {
    id: "local-fixture",
    getURL: (file: string) => "chrome-extension://local-fixture/" + file,
    onInstalled: event<(details: { reason: string }) => void>(),
    onStartup: event<() => void>(),
    onMessage: event<Receiver>(),
    connectNative(name: string) {
      assert.equal(name, "com.cptr.kindle");
      const port = makePort();
      ports.push(port);
      return port;
    },
    openOptionsPage() {
      opens++;
    },
    getContexts: async () => (creates > closes ? [{}] : []),
    async sendMessage(message: { mode: string; request: PageRequest }) {
      if (message.mode === "picker")
        return { page: pickerPage(message.request) };
      if (message.mode === "import") return { page: shelf };
      return {
        page: {
          kind: "library",
          books: [],
          next: "",
        },
      };
    },
  };
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  let response = async () =>
    new Response("<p>fixture</p>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  Object.assign(globalThis, {
    chrome: {
      runtime,
      action: { onClicked: clicked },
      offscreen: {
        async createDocument() {
          creates++;
        },
        async closeDocument() {
          closes++;
        },
      },
    },
    fetch: async () => {
      fetches++;
      return response();
    },
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, "chrome");
  });
  await import("../src/worker.js");
  const sender = { id: runtime.id, url: runtime.getURL("options.html") };
  const request = { kind: "library" };
  const send = (message: unknown) =>
    new Promise<unknown>((resolve) => {
      assert.equal(runtime.onMessage.fire(message, sender, resolve), true);
    });
  const read = () => send({ action: "read", request, mode: "picker" });
  const control = (command: unknown) => send({ action: "control", command });
  const status = { type: "status" };
  const saved = { selection: [book.asin], destination: "/fixture" };

  await t.test(
    "no network on install, startup or toolbar click and no duplicate host",
    async () => {
      runtime.onInstalled.fire({ reason: "install" });
      runtime.onInstalled.fire({ reason: "update" });
      runtime.onStartup.fire();
      assert.equal(opens, 0);
      clicked.fire();
      assert.equal(ports.length, 1);
      assert.equal(opens, 1);
      ports[0].onMessage.fire({ seq: 1, request });
      assert.equal(fetches, 0);
      const waiting = send({ action: "connection" });
      ports[0].onMessage.fire({ ready: true });
      assert.deepEqual(await waiting, { connected: true });
    },
  );
  await t.test(
    "only the exact options page can request reads or controls, and diagnostics stay aggregate",
    async () => {
      for (const invalid of [
        { ...sender, id: "other" },
        { ...sender, url: "https://read.amazon.com/notebook" },
        { ...sender, url: sender.url + "?other" },
        { ...sender, url: runtime.getURL("offscreen.html") },
        {},
      ]) {
        for (const message of [
          { action: "read", request },
          { action: "library" },
          { action: "control", command: status },
        ])
          assert.equal(
            runtime.onMessage.fire(message, invalid, () =>
              assert.fail("unexpected reply"),
            ),
            undefined,
          );
      }
      await flush();
      assert.equal(fetches, 0);
      assert.equal(ports[0].replies.length, 0);
      const results = await Promise.all([read(), read()]);
      assert.doesNotMatch(JSON.stringify(results), /PRIVATE/);
      assert.equal(creates, 1);
      t.mock.timers.tick(15000);
      await flush();
      assert.equal(closes, 1);
      await read();
      assert.equal(creates, 2);
    },
  );
  await t.test(
    "concurrent listings share a paginated shelf read, expose only book metadata and refresh on retry",
    async () => {
      const calls: PageRequest[] = [];
      const last = { ...book, asin: "B000000002" };
      const firstBook = {
        ...book,
        annotatedDay: "2026-12-24",
        coverId: "81TestABcLL",
      };
      const overlap = { ...book, asin: "B000000003", coverId: "71TestDEFLL" };
      const before = Object.freeze({
        ...overlap,
        annotatedDay: "2026-12-24",
        note: "private note",
      });
      const after = Object.freeze({ ...overlap, annotatedDay: "2026-12-23" });
      pickerPage = (request) => {
        calls.push(request);
        return request.token
          ? {
              ...shelf,
              books: [
                after,
                {
                  ...last,
                  annotatedDay: "2026-02-29",
                  coverId: "https://example.org/cover",
                },
              ],
            }
          : {
              ...shelf,
              books: [{ ...firstBook, text: "quote" }, before],
              next: "cursor",
            };
      };
      const first = send({
        action: "library",
        request: { kind: "book", asin: last.asin, token: "foreign" },
      });
      const second = send({ action: "library" });
      await flush();
      t.mock.timers.tick(399);
      await flush();
      assert.deepEqual(calls, [request]);
      t.mock.timers.tick(1);
      for (const reply of await Promise.all([first, second]))
        assert.deepEqual(reply, {
          books: [
            {
              ...book,
              coverId: firstBook.coverId,
              annotationDays: ["2026-12-24"],
            },
            { ...overlap, annotationDays: ["2026-12-23", "2026-12-24"] },
            last,
          ],
        });
      assert.deepEqual(calls, [request, { kind: "library", token: "cursor" }]);

      // Native requests always use the import parser regardless of any
      // extra mode fields. No cover data leaves the worker for the helper.
      ports[0].onMessage.fire({ seq: 10, request, mode: "picker" });
      await flush();
      assert.deepEqual(ports[0].replies.pop(), {
        seq: 10,
        reply: { page: shelf },
      });

      pickerPage = () => ({ ...shelf, next: null });
      const error = JSON.stringify(await send({ action: "library" }));
      assert.match(error, /end marker/);
      assert.doesNotMatch(error, /PRIVATE|cursor/);
      pickerPage = () => shelf;
      assert.deepEqual(await send({ action: "library" }), { books: [book] });
    },
  );
  await t.test(
    "native controls validate both directions and match out-of-order replies by id",
    async () => {
      const port = ports[0];
      for (const command of [
        { type: "save" },
        { type: "status", path: "private" },
        { type: "sync", selection: [], dryRun: "false" },
      ])
        assert.match(JSON.stringify(await control(command)), /Invalid/);
      assert.equal(port.replies.length, 0);
      const commands = [
        status,
        { type: "save", selection: [] },
        { type: "sync", selection: [book.asin], dryRun: true },
      ];
      const pending = commands.map(control);
      await flush();
      const sent = port.replies.splice(0) as {
        controlId: number;
        command: unknown;
      }[];
      assert.deepEqual(
        sent.map((entry) => entry.command),
        commands,
      );
      const ids = sent.map((entry) => entry.controlId);
      assert.equal(new Set(ids).size, 3);
      assert.ok(ids.every((id) => Number.isSafeInteger(id) && id > 0));
      const results = [
        { ...saved, selection: null },
        { ...saved, selection: [] },
        { ...saved, job: { state: "running", message: "Previewing" } },
      ];
      for (const index of [2, 0, 1])
        port.onMessage.fire({ controlId: ids[index], result: results[index] });
      assert.deepEqual(await Promise.all(pending), results);

      const invalid = control(status);
      await flush();
      const { controlId } = port.replies.pop() as { controlId: number };
      port.onMessage.fire({
        controlId,
        result: { ...saved, quote: "PRIVATE" },
      });
      assert.match(JSON.stringify(await invalid), /Invalid response/);
    },
  );
  await t.test("an old helper times out without replaying a sync", async () => {
    const port = ports[0];
    const sync = control({ type: "sync", selection: null, dryRun: false });
    await flush();
    const { controlId } = port.replies.pop() as { controlId: number };
    t.mock.timers.tick(5000);
    assert.match(JSON.stringify(await sync), /out of date.*setup/);
    const poll = control(status);
    await flush();
    const current = port.replies.pop() as { controlId: number };
    port.onMessage.fire({ controlId, result: { error: "late reply" } });
    port.onMessage.fire({ controlId: current.controlId, result: saved });
    assert.deepEqual(await poll, saved);
    assert.equal(port.replies.length, 0);
  });
  await t.test(
    "redirects, non-HTML bodies, huge responses and timeouts give safe errors",
    async () => {
      response = async () => ({ type: "opaqueredirect" }) as Response;
      assert.match(JSON.stringify(await read()), /sign-in/);
      response = async () =>
        new Response("PRIVATE", {
          headers: { "Content-Type": "application/json" },
        });
      assert.match(JSON.stringify(await read()), /HTML/);
      response = async () =>
        new Response(new Uint8Array(8 * 1024 * 1024 + 1), {
          headers: { "Content-Type": "text/html" },
        });
      assert.match(JSON.stringify(await read()), /too large/);
      response = async () => {
        throw new DOMException("PRIVATE", "TimeoutError");
      };
      assert.match(JSON.stringify(await read()), /too long/);
    },
  );
  await t.test(
    "a dropped host reconnects once, drops stale replies and permits manual recovery",
    async () => {
      const previous = ports[0];
      const waiting = [
        control(status),
        control({ type: "save", selection: [] }),
      ];
      await flush();
      assert.equal(previous.replies.length, 2);
      previous.onMessage.fire({ seq: 2, request });
      previous.disconnect();
      for (const result of await Promise.all(waiting))
        assert.match(JSON.stringify(result), /disconnected/);
      t.mock.timers.tick(1000);
      await flush();
      assert.equal(previous.replies.length, 2);
      assert.equal(ports.length, 2);
      const timeout = send({ action: "connection" });
      const blocked = control(status);
      t.mock.timers.tick(6000);
      assert.deepEqual(await timeout, { connected: false });
      assert.match(JSON.stringify(await blocked), /unavailable/);
      assert.deepEqual(ports[1].replies, []);
      t.mock.timers.tick(60000);
      assert.equal(ports.length, 2);
      const retry = send({ action: "connection" });
      const poll = control(status);
      await flush();
      assert.equal(ports[2].replies.length, 0);
      ports[2].onMessage.fire({ ready: true });
      assert.deepEqual(await retry, { connected: true });
      await flush();
      const { controlId } = ports[2].replies.pop() as { controlId: number };
      previous.onMessage.fire({ controlId, result: { error: "old host" } });
      ports[2].onMessage.fire({ controlId, result: saved });
      assert.deepEqual(await poll, saved);
      ports[2].postMessage = () => {
        throw new Error("PRIVATE");
      };
      assert.match(JSON.stringify(await control(status)), /disconnected/);
    },
  );
});
