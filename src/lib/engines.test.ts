import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, Module } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { scanBundles } from "./scan";
import type { TabLike } from "./tabs";

// Raycast exposes runtime-only modules. Supply their command surface in this
// test process and exercise the real capture, store and HUD code together.
test("browser and PDF capture lifecycle", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cptr-engines-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const url = "https://example.invalid/#/messages/1";
  const other = "https://example.invalid/#/messages/2";
  const initial = { id: 7, active: true, url };
  let root = dir;
  let tabs: TabLike[] = [initial];
  let onRead = () => {};
  let unreadable = false;
  let confirm = false;
  let prompts = 0;
  let requests = 0;
  let shots = 0;
  let shown = url;
  let selectedFiles: string[] = [];
  let rendered = "page";
  const events: string[] = [];
  const api = {
    Cache: class extends Map {
      constructor() {
        super();
      }
    },
    getPreferenceValues: () => ({ capturesDir: root }),
    getFrontmostApplication: async () => ({ bundleId: "com.google.Chrome" }),
    getSelectedFinderItems: async () => selectedFiles.map((path) => ({ path })),
    getSelectedText: async () => "Selected text",
    environment: { canAccess: () => true },
    BrowserExtension: {
      getTabs: async () => tabs,
      getContent: async ({ format }: { format: string }) => {
        onRead();
        if (unreadable) throw new Error("Unavailable");
        return format === "text" ? "Live text" : "# Live";
      },
    },
    confirmAlert: async () => {
      prompts++;
      return confirm;
    },
    showHUD: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      events.push("HUD");
    },
    Toast: { Style: { Failure: "failure" } },
    showToast: async ({ title }: { title: string }) => events.push(title),
  };
  const load = createRequire(__filename);
  const original = Module.prototype.require;
  t.mock.method(
    Module.prototype,
    "require",
    function (this: NodeModule, id: string) {
      if (id === "@raycast/api") return api;
      if (id === "@raycast/utils") return { runAppleScript: async () => shown };
      if (id === "./thumb") return { makeThumb: async () => undefined };
      if (id === "./web")
        return {
          renderPagePixels: async () => ({ pdf: Buffer.from(rendered) }),
        };
      if (id === "./pdftext")
        return {
          extractPDFText: async (data: Uint8Array) => {
            const contents = Buffer.from(data).toString();
            events.push(contents);
            if (contents === "broken") throw new Error("Malformed PDF");
            return "PDF text";
          },
          extractPDFMarkdown: async () => "# PDF text",
        };
      if (id === "./support")
        return {
          ...original.call(this, id),
          frontWindowID: async () => 42,
          execFileAsync: async (_cmd: string, args: string[]) => {
            shots++;
            shown = other; // navigation while the window is being captured
            writeFileSync(args.at(-1)!, "unrelated pixels");
            return { stderr: "" };
          },
        };
      return original.call(this, id);
    },
  );
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options?: RequestInit) => {
      requests++;
      return options?.method === "HEAD"
        ? new Response(null)
        : new Response("%PDF-1.7");
    },
  );
  const { captureWeb, captureSelection, capturePDFs } = load(
    "./engines",
  ) as typeof import("./engines");
  const { settleOutcome } = load("./run") as typeof import("./run");
  const { isFreshURL } = load("./support") as typeof import("./support");
  t.beforeEach(() => {
    root = mkdtempSync(join(dir, "archive-"));
    tabs = [initial];
    onRead = () => {};
    shown = url;
    rendered = "page";
    unreadable = false;
    confirm = false;
    prompts = requests = shots = 0;
    events.length = 0;
  });

  await t.test(
    "a browser lookup failure doesn't silently trigger network access",
    async (t) => {
      t.mock.method(console, "error", () => undefined);
      t.mock.method(api.BrowserExtension, "getTabs", async () => {
        throw new Error("Browser disconnected");
      });
      assert.equal(await captureWeb(), "");
      assert.equal(prompts, 1);
      assert.equal(requests, 0);
    },
  );
  await t.test(
    "navigation, replacement, or closure invalidates the read before any network fallback",
    async () => {
      for (const after of [
        [{ ...initial, url: other }],
        [{ ...initial, id: 8 }],
        [],
      ]) {
        onRead = () => {
          tabs = after;
        };
        tabs = [initial];
        await assert.rejects(captureWeb(), /verify the original/);
      }
      assert.deepEqual(readdirSync(root), []);
      assert.equal(prompts, 0);
      assert.equal(requests, 0);
    },
  );
  await t.test(
    "a failed live read needs confirmation before any re-fetch",
    async () => {
      unreadable = true;
      assert.equal(await captureWeb(), "");
      assert.equal(prompts, 1);
      assert.equal(requests, 0);
      assert.deepEqual(readdirSync(root), []);
      confirm = true;
      assert.match(String(await captureWeb(url)), /re-fetch/);
      assert.equal(prompts, 2);
      assert.equal(requests, 1);
    },
  );
  await t.test(
    "an unopened URL can still be rendered and an unreadable PDF tab still downloads",
    async () => {
      assert.match(String(await captureWeb(other)), /re-fetch/);
      unreadable = true;
      const pdf = "https://example.invalid/report.pdf#page=4";
      tabs = [{ ...initial, url: pdf }];
      const capture = await captureWeb(pdf);
      await settleOutcome(capture);
      assert.equal(prompts, 0);
      assert.equal(requests, 2);
      assert.ok(
        scanBundles(root).some(
          ({ meta }) => meta.kind === "pdf" && meta.source.url === pdf,
        ),
      );
    },
  );
  await t.test(
    "live screenshots and freshness use the exact URL and capture folder",
    async () => {
      await captureWeb();
      assert.equal(shots, 1);
      const [entry] = scanBundles(root);
      assert.equal(entry.contentPreview, "Live text");
      assert.ok(!readdirSync(entry.dir).includes("content.png"));
      assert.ok(isFreshURL(root, url));
      assert.ok(!isFreshURL(root, other));
      assert.ok(!isFreshURL(dir, url));
      await captureWeb(url);
      assert.equal(shots, 1);
      assert.equal(requests, 0);
    },
  );
  await t.test("a selection never re-fetches an unreadable tab", async () => {
    unreadable = true;
    await settleOutcome(await captureSelection());
    assert.deepEqual(
      scanBundles(root).map(({ meta }) => meta.kind),
      ["selection"],
    );
    assert.equal(requests, 0);
    assert.equal(prompts, 0);
  });
  await t.test(
    "failed text extraction on a rendered page leaves its PDF eligible for reprocessing",
    async () => {
      rendered = "broken";
      assert.match(String(await captureWeb(other)), /Reprocess Captures/);
      const [entry] = scanBundles(root);
      assert.ok(readdirSync(entry.dir).includes("page.pdf"));
      assert.deepEqual(entry.meta.text, { status: "none" });
    },
  );
  await t.test(
    "a broken PDF stays retryable, later PDFs finish and a failure toast follows the HUD",
    async (t) => {
      t.mock.method(console, "error", () => undefined);
      selectedFiles = ["broken", "valid"].map((name) => {
        const path = join(dir, name + ".pdf");
        writeFileSync(path, name);
        return path;
      });
      const capture = await capturePDFs();
      assert.deepEqual(events, []);
      // Finder files may be edited or moved before the HUD dismisses.
      for (const file of selectedFiles) writeFileSync(file, "changed");
      await settleOutcome(capture);
      assert.deepEqual(events, [
        "HUD",
        "broken",
        "valid",
        "PDFs saved, but text enrichment failed",
      ]);
      const entries = scanBundles(root);
      const states = new Map(
        entries.map(({ meta }) => [basename(meta.source.file!), meta.text]),
      );
      assert.deepEqual(states.get("broken.pdf"), { status: "none" });
      assert.equal(states.get("valid.pdf")?.status, "done");
    },
  );
});
