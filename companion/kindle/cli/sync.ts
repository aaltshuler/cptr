import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { requestPacer } from "../src/pace.js";
import { openIndex } from "./index.js";
import { notebook } from "./client.js";
import { runImport, type Command } from "./import.js";
import type { Selection } from "../src/selection.js";

export function destination(): string {
  const root = process.env.CPTR_DIR || join(homedir(), "cptr");
  return resolve(root.replace(/^~(?=\/|$)/, homedir()), "processed", "kindle");
}

export async function sync(
  command: Command,
  selection: Selection,
  onProgress: (message: string) => void,
): Promise<string> {
  const target = destination();
  const index = openIndex(target);
  const original = new Map(index.entries);
  const pace = requestPacer();
  let connection: ReturnType<typeof notebook> | undefined;
  try {
    const result = await runImport(
      async (request) => {
        await pace();
        connection ??= notebook();
        return connection.read(request);
      },
      target,
      command,
      onProgress,
      selection,
      index.entries,
    );
    const changes =
      [
        result.added
          ? `${result.added} new highlight${result.added === 1 ? "" : "s"}`
          : "",
        result.updated
          ? `${result.updated} note update${result.updated === 1 ? "" : "s"}`
          : "",
      ]
        .filter(Boolean)
        .join(", ") || "No new highlights or notes";
    const cached = result.cached ? ` · ${result.cached} from index` : "";
    const warning = result.limited
      ? ` · Publisher limits on ${result.limited} book${result.limited === 1 ? "" : "s"}`
      : "";
    const unavailable = result.unavailable
      ? ` · ${result.unavailable} selected book${result.unavailable === 1 ? "" : "s"} unavailable`
      : "";
    return `${command.dryRun ? "Dry run · " : ""}${changes} · ${result.books} book${result.books === 1 ? "" : "s"} checked${cached}${unavailable} · ${target}${warning}`;
  } finally {
    try {
      if (
        !command.dryRun &&
        (original.size !== index.entries.size ||
          [...index.entries].some(
            ([asin, check]) => original.get(asin) !== check,
          ))
      )
        index.flush();
    } catch {
      // Never turn a completed Markdown import into a failure or mask
      // a notebook error just because the disposable index is unwritable.
      onProgress(
        "Could not save the Kindle index. The next check may take longer.",
      );
    } finally {
      connection?.close();
    }
  }
}
