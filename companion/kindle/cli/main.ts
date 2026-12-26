import { parseCommand, usage } from "./import.js";
import { readSelection } from "./selection.js";
import { sync } from "./sync.js";

async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage);
    console.log(
      "Import missing highlights and changed notes into ~/cptr/processed/kindle/. Set CPTR_DIR to change the archive root.",
    );
    console.log(
      "With no title, use the books selected in cptr Kindle in Chrome. The default is all books.",
    );
    console.log(
      "Recheck every book in scope with --full. Add --dry-run to preview without writing files.",
    );
    return;
  }
  const command = parseCommand(argv);
  const selection = command.title ? null : readSelection();
  console.log(
    await sync(command, selection, (message) =>
      console.error("Progress: " + message),
    ),
  );
}
main(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Kindle import failed.",
  );
  process.exitCode = 1;
});
