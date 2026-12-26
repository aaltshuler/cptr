import {
  notebookURL,
  ProbeError,
  type PageRequest,
  type ImportPage,
  type Reply,
} from "./notebook.js";

type ResponseMessage = Reply | { page: ImportPage };
const host = "com.cptr.kindle";
const optionsPage = chrome.runtime.getURL("options.html");
const maxPage = 8 * 1024 * 1024;

// Both callers share the same parser. Serialize creation, use and disposal,
// including when the diagnostic page and a terminal import overlap.
let queue: Promise<void> = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;

async function parse(
  request: PageRequest,
  importing: boolean,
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
      importing,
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
  importing: boolean,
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
  return parse(request, importing, await htmlBody(response));
}

function schedule(
  request: PageRequest,
  importing: boolean,
): Promise<ResponseMessage> {
  const result = queue
    .then(() => read(request, importing))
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

// A native port can exist before the helper starts listening, or even if
// Chrome fails to launch it. Only the helper's handshake means it is ready.
type Connection = { port: chrome.runtime.Port; connected: Promise<boolean> };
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
  connection = { port, connected };
  const timer = setTimeout(() => {
    if (connection?.port !== port) return;
    connection = undefined;
    settle(false);
    port.disconnect();
  }, 6000);
  let ready = false;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    clearTimeout(timer);
    settle(false);
    if (connection?.port !== port) return;
    connection = undefined;
    // Recover a dropped connection. Never loop when setup is missing.
    if (ready)
      setTimeout(() => {
        if (!connection) void connectImporter();
      }, 1000);
  });
  port.onMessage.addListener((message) => {
    if (connection?.port !== port) return;
    if (message?.ready === true) {
      clearTimeout(timer);
      ready = true;
      settle(true);
      return;
    }
    if (!ready || !Number.isSafeInteger(message?.seq) || message.seq <= 0)
      return;
    const { seq, request } = message;
    void schedule(request, true).then((reply) => {
      if (connection?.port !== port) return;
      try {
        port.postMessage({ seq, reply });
      } catch {
        // A native disconnect can race a completed network read.
        port.disconnect();
        connection = undefined;
      }
    });
  });
  return connected;
}

// Register all event listeners synchronously at the top level for MV3.
chrome.action.onClicked.addListener(() => {
  void connectImporter();
  void chrome.runtime.openOptionsPage();
});
chrome.runtime.onInstalled.addListener(({ reason }) => {
  void connectImporter();
  if (reason === "install") void chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => {
  void connectImporter();
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== optionsPage) return;
  if (message?.action === "connection") {
    void connectImporter().then((connected) => reply({ connected }));
  } else if (message?.action === "read") {
    // Browser diagnostics can never switch to the private import payload.
    void schedule(message.request, false).then(reply);
  } else return;
  return true;
});
