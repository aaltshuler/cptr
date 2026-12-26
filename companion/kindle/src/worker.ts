import {
  isAnnotatedDay,
  notebookURL,
  ProbeError,
  type PickerBook,
  type PickerPage,
  type PageRequest,
  type ImportPage,
  type Reply,
} from "./notebook.js";
import { isCoverId } from "./covers.js";
import { requestPacer } from "./pace.js";
import { library } from "./library.js";
import { isControl, isControlResult, type ControlResult } from "./selection.js";

type ReadMode = "diagnostic" | "import" | "picker";
type ResponseMessage = Reply | { page: ImportPage | PickerPage };
const host = "com.cptr.kindle";
const optionsPage = chrome.runtime.getURL("options.html");
const maxPage = 8 * 1024 * 1024;

// Serialize parser creation, use and disposal across the picker, diagnostics
// and imports.
let queue: Promise<void> = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;

async function parse(
  request: PageRequest,
  mode: ReadMode,
  html: string,
): Promise<ResponseMessage> {
  clearTimeout(idle);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL("offscreen.html")],
  });
  if (!contexts.length) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["DOM_PARSER"],
      justification:
        "Extract Kindle highlights and notes from notebook HTML without executing page scripts.",
    });
  }
  try {
    const result = await chrome.runtime.sendMessage({
      action: "parse",
      request,
      html,
      mode,
    });
    if (!result || (!result.error && result.page?.kind !== request.kind))
      throw new ProbeError(
        "Notebook parser unavailable. Reload cptr Kindle in Chrome.",
      );
    return result;
  } finally {
    idle = setTimeout(() => {
      queue = queue
        .then(() => chrome.offscreen.closeDocument())
        .catch(() => {});
    }, 15000);
  }
}

async function htmlBody(response: Response) {
  // Cap the decoded body too. Content-Length may be compressed or omitted.
  const reader = response.body?.getReader();
  if (!reader) throw new ProbeError("Empty notebook response.");
  const decoder = new TextDecoder();
  let size = 0;
  let html = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return html + decoder.decode();
    size += value.byteLength;
    if (size > maxPage) {
      await reader.cancel();
      throw new ProbeError("Notebook page too large. Import stopped.");
    }
    html += decoder.decode(value, { stream: true });
  }
}

async function read(
  request: PageRequest,
  mode: ReadMode,
): Promise<ResponseMessage> {
  const url = notebookURL(request);
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(25000),
  });
  if (
    response.type === "opaqueredirect" ||
    [401, 403].includes(response.status)
  ) {
    throw new ProbeError(
      "Amazon redirected or denied the request. Check sign-in or a challenge in the notebook.",
    );
  }
  if (response.status === 429)
    throw new ProbeError("Amazon rate limit (HTTP 429). Wait before retrying.");
  if (!response.ok)
    throw new ProbeError(
      "Amazon returned HTTP " + response.status + ". Check stopped.",
    );
  if (!/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? ""))
    throw new ProbeError("Expected a Kindle notebook HTML page.");
  return parse(request, mode, await htmlBody(response));
}

function schedule(
  request: PageRequest,
  mode: ReadMode,
): Promise<ResponseMessage> {
  const result = queue
    .then(() => read(request, mode))
    .catch((error: unknown) => ({
      error:
        error instanceof ProbeError
          ? error.message
          : error instanceof DOMException && error.name === "TimeoutError"
            ? "Amazon took too long to respond. Try again."
            : "Request failed. Check your connection and the extension's site access.",
    }));
  queue = result.then(() => {});
  return result;
}

// Concurrent options pages can share a shelf read. Never cache a completed
// list across account changes or forward private pagination data to the UI.
let listing: Promise<{ books: PickerBook[] } | { error: string }> | undefined;
function listBooks() {
  if (listing) return listing;
  const pace = requestPacer();
  // One ASIN can appear on multiple pages with different annotation dates.
  // Compare the full set for display counts. Sync still requires one unambiguous day.
  const metadata = new Map<
    string,
    { days: Set<string> | null; coverId?: string }
  >();
  listing = library(async (request) => {
    if (request.kind !== "library")
      throw new ProbeError("Expected a book list.");
    await pace();
    const response = await schedule(request, "picker");
    if ("error" in response) throw new ProbeError(response.error);
    const { page } = response;
    if (page.kind !== "library") throw new ProbeError("Expected a book list.");
    return {
      kind: "library",
      next: page.next,
      books: page.books.map((book) => {
        const { asin, title, author } = book;
        if (typeof title !== "string" || typeof author !== "string")
          throw new ProbeError("Expected Kindle book metadata.");
        const annotatedDay =
          "annotatedDay" in book ? book.annotatedDay : undefined;
        const coverId = "coverId" in book ? book.coverId : undefined;
        if (!metadata.has(asin)) metadata.set(asin, { days: new Set() });
        const entry = metadata.get(asin)!;
        if (isAnnotatedDay(annotatedDay)) entry.days?.add(annotatedDay);
        else entry.days = null;
        if (isCoverId(coverId)) entry.coverId ??= coverId;
        return { asin, title, author };
      }),
    };
  })
    .then((books) => ({
      books: books.map(({ asin, title, author }): PickerBook => {
        const { days, coverId } = metadata.get(asin)!;
        return {
          asin,
          title,
          author,
          ...(days ? { annotationDays: [...days].sort() } : {}),
          ...(coverId ? { coverId } : {}),
        };
      }),
    }))
    .catch((error: unknown) => ({
      error:
        error instanceof ProbeError
          ? error.message
          : "Could not read the Kindle book list.",
    }))
    .finally(() => {
      listing = undefined;
    });
  return listing;
}

// Native controls are independent of notebook request sequence numbers.
// The helper acknowledges sync immediately. A timeout must never replay it.
let lastControlId = 0;
const controls = new Map<number, (result: ControlResult) => void>();
async function control(command: unknown): Promise<ControlResult> {
  if (!isControl(command)) return { error: "Invalid Kindle command." };
  const ready = connectImporter();
  const current = connection;
  if (!(await ready) || !current || current !== connection)
    return { error: "Local helper unavailable. Reconnect and try again." };
  return new Promise((resolve) => {
    const controlId = ++lastControlId;
    const timer = setTimeout(() => {
      controls.delete(controlId);
      resolve({
        error:
          "Local helper did not respond. It may be out of date. Run npm run setup in companion/kindle and reload the extension.",
      });
    }, 5000);
    controls.set(controlId, (result) => {
      clearTimeout(timer);
      controls.delete(controlId);
      resolve(result);
    });
    current.post({ controlId, command });
  });
}

// A native port can exist before the helper starts listening, or even if
// Chrome fails to launch it. Only the helper's handshake means it is ready.
type Connection = {
  port: chrome.runtime.Port;
  connected: Promise<boolean>;
  post: (value: unknown) => void;
};
let connection: Connection | undefined;
function connectImporter(): Promise<boolean> {
  if (connection) return connection.connected;
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connectNative(host);
  } catch {
    return Promise.resolve(false);
  }
  let settle!: (ok: boolean) => void;
  const connected = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  connection = { port, connected, post };
  const timer = setTimeout(() => {
    if (connection?.port !== port) return;
    disconnected();
    port.disconnect();
  }, 6000);
  let ready = false;
  function disconnected() {
    clearTimeout(timer);
    settle(false);
    if (connection?.port !== port) return;
    connection = undefined;
    for (const finish of controls.values())
      finish({
        error:
          "Local helper disconnected. Reconnect to check the current status.",
      });
    // Recover a dropped connection. Never loop when setup is missing.
    if (ready)
      setTimeout(() => {
        if (!connection) void connectImporter();
      }, 1000);
  }
  function post(value: unknown) {
    if (connection?.port !== port) return;
    try {
      port.postMessage(value);
    } catch {
      // A disconnect can race any outgoing message. Chrome doesn't emit
      // onDisconnect on the side that calls disconnect().
      disconnected();
      port.disconnect();
    }
  }
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    disconnected();
  });
  port.onMessage.addListener((message) => {
    if (connection?.port !== port) return;
    if (message?.ready === true) {
      clearTimeout(timer);
      ready = true;
      settle(true);
      return;
    }
    if (!ready) return;
    if (message?.controlId !== undefined) {
      const finish = controls.get(message.controlId);
      finish?.(
        isControlResult(message.result)
          ? message.result
          : { error: "Invalid response from the local helper." },
      );
      return;
    }
    if (!Number.isSafeInteger(message?.seq) || message.seq <= 0) return;
    const { seq, request } = message;
    void schedule(request, "import").then((reply) => post({ seq, reply }));
  });
  return connected;
}

// Register all event listeners synchronously at the top level for MV3.
chrome.action.onClicked.addListener(() => {
  void connectImporter();
  void chrome.runtime.openOptionsPage();
});
chrome.runtime.onInstalled.addListener(() => {
  void connectImporter();
});
chrome.runtime.onStartup.addListener(() => {
  void connectImporter();
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== optionsPage) return;
  if (message?.action === "connection") {
    void connectImporter().then((connected) => reply({ connected }));
  } else if (message?.action === "library") {
    void listBooks().then(reply);
  } else if (message?.action === "control") {
    void control(message.command).then(reply);
  } else if (message?.action === "read") {
    // Browser diagnostics can never switch to the private import payload.
    void schedule(message.request, "diagnostic").then(reply);
  } else return;
  return true;
});
