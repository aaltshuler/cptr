import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOMParser, parseHTML } from "linkedom";

// Exercise the page, service worker, and offscreen parser as separate message
// recipients. No network requests or Chrome profile are needed.
test("a diagnostic check renders and copies counts only, including on failure", async (t) => {
  const { document } = parseHTML(
    readFileSync(new URL("../options.html", import.meta.url), "utf8"),
  );
  const get = (id: string) => document.getElementById(id)!;
  const click = (id: string) =>
    get(id).onclick!.call(get(id), {} as PointerEvent);
  const id = "synthetic-probe";
  const getURL = (path: string) => "chrome-extension://" + id + "/" + path;
  type MessageHandler = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    reply: (value: unknown) => void,
  ) => unknown;
  const handlers: MessageHandler[] = [];
  let parserReady = false;
  let startup!: () => void;
  let receive!: (message: unknown) => void;
  let respond!: (message: unknown) => void;
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: {
      addListener(listener: typeof receive) {
        receive = listener;
      },
    },
    postMessage(message: unknown) {
      respond(message);
    },
  };
  const runtime = {
    id,
    getURL,
    getManifest: () => ({ version: "0.3.0" }),
    onInstalled: { addListener() {} },
    onStartup: {
      addListener(listener: typeof startup) {
        startup = listener;
      },
    },
    connectNative(name: string) {
      assert.equal(name, "com.cptr.kindle");
      return port;
    },
    onMessage: {
      addListener(handler: MessageHandler) {
        handlers.push(handler);
      },
    },
    async getContexts() {
      return parserReady ? [{}] : [];
    },
    sendMessage(message: { action: string }) {
      const sender = {
        id,
        url: getURL(message.action === "parse" ? "worker.js" : "options.html"),
      };
      return new Promise((resolve) => {
        for (const handler of handlers) handler(message, sender, resolve);
      });
    },
  };
  let copied = "";
  let requests = 0;
  let responseMode: "normal" | "missing-marker" | "error" | number = "normal";
  const originals = new Map<string, PropertyDescriptor | undefined>();
  function mock(key: string, value: unknown) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  mock("chrome", {
    runtime,
    action: { onClicked: { addListener() {} } },
    offscreen: {
      async createDocument() {
        await import("../src/offscreen.js");
        parserReady = true;
      },
    },
  });
  mock("DOMParser", DOMParser);
  mock("document", document);
  mock("navigator", {
    clipboard: {
      async writeText(value: string) {
        copied = value;
      },
    },
  });
  const nativeTimer = setTimeout;
  mock("setTimeout", (fn: () => void, delay: number) => {
    const timer = nativeTimer(fn, delay);
    if (delay === 15000) timer.unref();
    return timer;
  });
  const html = (text: string) =>
    new Response(text, {
      headers: { "content-type": "text/html; charset=UTF-8" },
    });
  mock("fetch", async (url: URL, options: RequestInit) => {
    requests++;
    assert.equal(options.credentials, "include");
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    assert.equal(url.origin, "https://read.amazon.com");
    assert.equal(url.pathname, "/notebook");
    if (responseMode === "error") throw new Error("Private network details");
    if (typeof responseMode === "number")
      return new Response("Private error details", { status: responseMode });
    if (responseMode === "missing-marker" && url.searchParams.has("asin"))
      return html(
        '<div class="a-row a-spacing-base"><span id="highlight">Private quote</span></div>',
      );
    return html(
      url.searchParams.has("asin")
        ? '<div class="a-row a-spacing-base"><span id="highlight">Private quote</span></div><input class="kp-notebook-annotations-next-page-start" value="">'
        : '<div class="kp-notebook-library-each-book" id="B001234567"><img src="https://m.media-amazon.com/images/I/81TestABcLL._SY160.jpg"><h2>Private title</h2></div><input class="kp-notebook-library-next-page-start" value="">',
    );
  });
  await import("../src/worker.js");
  startup();
  receive({ ready: true });
  respond = (message) => {
    const { controlId, command } = message as {
      controlId: number;
      command: unknown;
    };
    assert.deepEqual(command, { type: "status" });
    receive({
      controlId,
      result: { selection: null, destination: "/archive/processed/kindle" },
    });
  };
  await import("../src/options.js");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(get("connection").textContent, "Local helper connected");
  await click("copyCommand");
  assert.equal(copied, "cptr kindle new");
  // Linkedom doesn't implement native constraint validation.
  (get("expected") as HTMLInputElement).reportValidity = () => true;
  // Opening the library reads the shelf. Diagnostics and copied reports
  // remain separate from the title list and never contain notebook text.
  assert.equal(requests, 1);
  assert.match(get("bookList").textContent!, /Private title/);
  assert.equal(
    get("bookList").querySelector("img")?.src,
    "https://m.media-amazon.com/images/I/81TestABcLL._SY160.jpg",
  );
  assert.doesNotMatch(document.body.textContent!, /Private quote/);
  await click("countBooks");
  assert.equal(requests, 2);
  assert.equal(get("highlights-B001234567").textContent, "1");
  assert.equal(get("countBooks").textContent, "Recount highlights");
  assert.doesNotMatch(document.body.textContent!, /Private quote/);
  requests = 0;
  await click("sample");
  assert.equal(requests, 2);
  assert.equal(get("books").textContent, "1");
  assert.equal(get("highlights").textContent, "1");
  await click("copy");
  assert.match(JSON.parse(copied).result, /sample checked/i);
  assert.equal(JSON.parse(copied).highlights, 1);
  assert.doesNotMatch(
    copied + get("results").textContent,
    /Private|B001234567|81TestABcLL|media-amazon/,
  );
  responseMode = "missing-marker";
  await click("full");
  await click("copy");
  assert.match(JSON.parse(copied).result, /end marker.*incomplete/i);
  assert.equal(JSON.parse(copied).unverifiedBookEnds, 1);
  const interrupted = click("sample");
  await new Promise((resolve) => setImmediate(resolve));
  await click("stop");
  await interrupted;
  await click("copy");
  assert.match(JSON.parse(copied).result, /stopped/i);
  assert.equal(JSON.parse(copied).requests, 1);
  assert.equal(requests, 5);
  for (const [mode, reason] of [
    ["error", /request failed/i],
    [403, /sign-in or a challenge/i],
    [429, /HTTP 429/],
  ] as const) {
    responseMode = mode;
    await click("full");
    await click("copy");
    assert.match(JSON.parse(copied).result, reason);
    assert.equal(JSON.parse(copied).requests, 1);
    assert.doesNotMatch(
      copied + get("results").textContent,
      /Private|B001234567|81TestABcLL|media-amazon/,
    );
  }
  // Only the importer gets passage text. Browser diagnostics stay aggregate.
  responseMode = "normal";
  const answer = new Promise<unknown>((resolve) => {
    respond = resolve;
  });
  receive({ seq: 8, request: { kind: "book", asin: "B001234567" } });
  assert.deepEqual(await answer, {
    seq: 8,
    reply: {
      page: {
        kind: "book",
        next: "",
        limit: "",
        expected: null,
        limitWarning: false,
        rows: [
          {
            text: "Private quote",
            note: "",
            id: "",
            location: "",
            color: "",
            page: "",
          },
        ],
      },
    },
  });
  await click("copy");
  assert.doesNotMatch(
    copied + get("results").textContent,
    /Private|B001234567|81TestABcLL|media-amazon/,
  );
});
