import {
  parseImportPage,
  parsePage,
  parsePickerPage,
  ProbeError,
} from "./notebook.js";

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message?.action !== "parse") return;
  // Service-worker senders can omit the URL. Exclude document and tab
  // senders for all modes, since even probe pages carry private cursors.
  if (
    sender.tab ||
    sender.documentId ||
    (sender.url && sender.url !== chrome.runtime.getURL("worker.js"))
  )
    return;
  try {
    if (typeof message.html !== "string")
      throw new ProbeError("Expected a notebook HTML response.");
    const doc = new DOMParser().parseFromString(message.html, "text/html");
    const parse =
      message.mode === "picker"
        ? parsePickerPage
        : message.mode === "import"
          ? parseImportPage
          : parsePage;
    reply({ page: parse(doc, message.request) });
  } catch (error) {
    reply({
      error:
        error instanceof ProbeError
          ? error.message
          : "Cannot parse the notebook response.",
    });
  }
});
