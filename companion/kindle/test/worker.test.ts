import { test } from "node:test";
import assert from "node:assert/strict";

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
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let opens = 0;
  let creates = 0;
  let closes = 0;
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
    async sendMessage(message: { importing: boolean }) {
      return {
        page: {
          kind: "library",
          books: message.importing ? ["PRIVATE"] : [],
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
  const read = () => send({ action: "read", request, importing: true });

  await t.test(
    "no network on install, startup or toolbar click and no duplicate host",
    async () => {
      runtime.onInstalled.fire({ reason: "install" });
      runtime.onInstalled.fire({ reason: "update" });
      runtime.onStartup.fire();
      clicked.fire();
      assert.equal(ports.length, 1);
      assert.equal(opens, 2);
      ports[0].onMessage.fire({ seq: 1, request });
      assert.equal(fetches, 0);
      const waiting = send({ action: "connection" });
      ports[0].onMessage.fire({ ready: true });
      assert.deepEqual(await waiting, { connected: true });
    },
  );
  await t.test(
    "only the options page can request diagnostics, never import content",
    async () => {
      for (const invalid of [
        { ...sender, id: "other" },
        { ...sender, url: "https://read.amazon.com/notebook" },
        {},
      ]) {
        assert.equal(
          runtime.onMessage.fire({ action: "read", request }, invalid, () =>
            assert.fail("unexpected reply"),
          ),
          undefined,
        );
      }
      assert.equal(fetches, 0);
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
      previous.onMessage.fire({ seq: 2, request });
      previous.disconnect();
      t.mock.timers.tick(1000);
      await flush();
      assert.equal(previous.replies.length, 0);
      assert.equal(ports.length, 2);
      const timeout = send({ action: "connection" });
      t.mock.timers.tick(6000);
      assert.deepEqual(await timeout, { connected: false });
      t.mock.timers.tick(60000);
      assert.equal(ports.length, 2);
      const retry = send({ action: "connection" });
      ports[2].onMessage.fire({ ready: true });
      assert.deepEqual(await retry, { connected: true });
    },
  );
});
