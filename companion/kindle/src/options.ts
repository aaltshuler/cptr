import { check, blankReport, type Report, type Scope } from "./check.js";
import { ProbeError, type Reply } from "./notebook.js";
const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const status = el("status");
let reportText = "";
let stopped = false;

function render(report: Report, start: number) {
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const { dates, rows } = report;
  el("results").hidden = false;
  el("books").textContent = String(report.books);
  el("checked").textContent = `${report.checked} / ${report.selected}`;
  el("highlights").textContent = String(report.highlights);
  el("notes").textContent = String(report.notes);
  const fields = {
    Network: `${report.requests} requests · ${seconds} s`,
    Library: `${report.libraryPages} pages · ${report.firstPage} books on first page`,
    "Book metadata": `${report.titles} titles · ${report.authors} authors`,
    "Date formats": `${dates.day} day · ${dates.time} time · ${dates.other} other · ${dates.missing} missing`,
    "Annotation fields": `${rows} rows · ${report.ids} ids · ${report.locations} locations`,
    "Additional fields": `${report.colors} colors · ${report.pages} page numbers`,
    "Annotation ids on reread": report.repeatedIds,
    "Books with multiple pages": report.multiPage,
    "Amazon highlight totals": `${report.countsChecked} compared · ${report.mismatches} mismatches`,
    "Unverified page endings": `${report.unverifiedLibraryEnd ? "Library and " : ""}${report.unverifiedBookEnds} books`,
    "Publisher warnings detected": report.limitWarnings,
  };
  el("detail").replaceChildren(
    ...Object.entries(fields).flatMap(([label, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = String(value);
      return [dt, dd];
    }),
  );
}

const expected = el("expected") as HTMLInputElement;

function setRunning(active: boolean) {
  for (const control of [
    expected,
    button("sample"),
    button("full"),
    button("copy"),
  ]) {
    control.disabled = active;
  }
  button("stop").hidden = !active;
}

async function run(scope: Scope) {
  if (!expected.reportValidity()) return;
  const expectedBooks =
    expected.value === "" ? undefined : expected.valueAsNumber;
  setRunning(true);
  button("copy").textContent = "Copy report";
  stopped = false;
  status.removeAttribute("data-error");
  status.textContent = "Reading the library…";
  const start = performance.now();
  let current = blankReport();
  let sent = 0;
  let result = "Incomplete";
  const stopIfNeeded = () => {
    if (stopped) throw new ProbeError("Stopped. Counts are partial.");
  };
  try {
    current = await check(
      scope,
      async (request) => {
        if (sent > 0) await new Promise((resolve) => setTimeout(resolve, 400));
        stopIfNeeded();
        sent++;
        const reply: Reply = await chrome.runtime.sendMessage({
          action: "read",
          request,
        });
        stopIfNeeded();
        if ("error" in reply) throw new ProbeError(reply.error);
        return reply.page;
      },
      (report) => {
        current = report;
        if (report.selected)
          status.textContent = "Reading books one at a time…";
        render(report, start);
      },
      expectedBooks,
    );
    if (current.mismatches)
      throw new ProbeError(
        "Counts differ from Amazon. Treat this check as incomplete.",
      );
    if (current.unverifiedLibraryEnd || current.unverifiedBookEnds)
      throw new ProbeError(
        "Missing end marker and no count to compare. Treat this check as incomplete.",
      );
    result = !current.books
      ? "The notebook reports an empty library."
      : scope === "sample"
        ? "Sample checked. Totals below cover the sampled books."
        : "Finished checking the listed books.";
  } catch (error) {
    result =
      error instanceof ProbeError
        ? error.message
        : "Extension unavailable. Reload this page and retry.";
    status.toggleAttribute("data-error", !stopped);
  } finally {
    // Stop can arrive while a request is queued in the pause above.
    current.requests = sent;
    render(current, start);
    status.textContent = result;
    reportText = JSON.stringify(
      {
        scope,
        expectedBooks,
        result,
        seconds: Number(((performance.now() - start) / 1000).toFixed(1)),
        ...current,
      },
      null,
      2,
    );
    setRunning(false);
  }
}

button("sample").onclick = () => run("sample");
button("full").onclick = () => run("full");
button("stop").onclick = () => {
  stopped = true;
  status.textContent = "Stopping after the current request…";
};
async function copy(control: HTMLButtonElement, text: string) {
  try {
    await navigator.clipboard.writeText(text);
    control.textContent = "Copied";
  } catch {
    control.textContent = "Copy failed";
  }
}

button("copy").onclick = () => copy(button("copy"), reportText);
button("copyCommand").onclick = () =>
  copy(button("copyCommand"), "cptr kindle new");

async function showConnection() {
  const control = button("reconnect");
  const status = el("connection");
  control.disabled = true;
  let ready = false;
  try {
    const response = await chrome.runtime.sendMessage({ action: "connection" });
    ready = response?.connected === true;
  } catch {
    // The extension can be reloaded while its options page is open.
  }
  status.toggleAttribute("data-ready", ready);
  status.textContent = ready
    ? "Local helper connected"
    : "Local helper unavailable";
  el("help").hidden = ready;
  control.hidden = ready;
  control.disabled = false;
}
button("reconnect").onclick = showConnection;
el("version").textContent = "v" + chrome.runtime.getManifest().version;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void showConnection();
});
void showConnection();
