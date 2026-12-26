import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { notebook } from "./client.js";
import { parseCommand, runImport, usage } from "./import.js";

async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage);
    console.log(
      "Import missing highlights and changed notes into ~/cptr/processed/kindle/. Set CPTR_DIR to change the archive root.",
    );
    return;
  }
  const command = parseCommand(argv);
  const root = process.env.CPTR_DIR || join(homedir(), "cptr");
  const target = resolve(
    root.replace(/^~(?=\/|$)/, homedir()),
    "processed",
    "kindle",
  );
  const connection = notebook();
  try {
    let first = true;
    const result = await runImport(
      async (request) => {
        if (!first) await pause(400);
        first = false;
        return connection.read(request);
      },
      target,
      command,
      (message) => console.error("Progress: " + message),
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
    const warning = result.limited
      ? ` · Publisher limits on ${result.limited} book${result.limited === 1 ? "" : "s"}`
      : "";
    console.log(
      `${command.dryRun ? "Dry run · " : ""}${changes} · ${result.books} book${result.books === 1 ? "" : "s"} checked · ${target}${warning}`,
    );
  } finally {
    connection.close();
  }
}
main(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Kindle import failed.",
  );
  process.exitCode = 1;
});
