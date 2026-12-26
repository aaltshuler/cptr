import {
  isControl,
  type ControlResult,
  type Job,
  type Selection,
} from "../src/selection.js";
import { readSelection, writeSelection } from "./selection.js";
import { destination, sync } from "./sync.js";

// Chrome may close the settings tab while an import is running. Keep only
// the current progress or last result, scoped to this native connection.
let job: Job | undefined;

function sameSelection(saved: Selection, requested: Selection) {
  if (saved === null || requested === null) return saved === requested;
  const ids = new Set(saved);
  return ids.size === requested.length && requested.every((id) => ids.has(id));
}

function failure(error: unknown): string {
  return error instanceof Error
    ? error.message.slice(0, 1024)
    : "Kindle request failed.";
}

export function control(command: unknown, busy: boolean): ControlResult {
  if (!isControl(command)) return { error: "Invalid Kindle control." };
  if (command.type !== "status" && (busy || job?.state === "running"))
    return { error: "Another Kindle import is running." };

  try {
    if (command.type === "save") {
      writeSelection(command.selection);
      job = undefined;
    }
    const selection = readSelection();
    const target = destination();
    if (command.type === "sync") {
      if (!sameSelection(selection, command.selection))
        return { error: "The saved selection changed. Reload and try again." };
      if (selection?.length === 0)
        return { error: "Select at least one book before syncing." };
      job = { state: "running", message: "Starting Kindle import…" };
      // The importer reads through our own socket. Awaiting it here would
      // block Chrome's page replies and progress checks in the frame loop.
      const options = {
        title: "",
        dryRun: command.dryRun,
        ...(command.full ? { full: true } : {}),
      };
      void sync(options, selection, (message) => {
        job = { state: "running", message };
      }).then(
        (message) => {
          job = { state: "done", message };
        },
        (error) => {
          job = { state: "failed", message: failure(error) };
        },
      );
    }
    return { selection, destination: target, job };
  } catch (error) {
    return { error: failure(error) };
  }
}
