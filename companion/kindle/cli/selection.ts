import { join } from "node:path";
import { isSelection, type Selection } from "../src/selection.js";
import { local } from "./paths.js";
import { readPrivateJSON, writePrivateJSON } from "./private-file.js";

const file = join(local, "selection.json");
const invalid =
  "Invalid Kindle selection.json. Check your saved book selection before importing.";

export function readSelection(): Selection {
  const saved = readPrivateJSON(file, 1024 * 1024);
  if (saved === undefined) return null;
  if (
    !saved ||
    typeof saved !== "object" ||
    !("version" in saved) ||
    saved.version !== 1 ||
    !("selection" in saved) ||
    !isSelection(saved.selection) ||
    Object.keys(saved).length !== 2
  )
    throw new Error(invalid);
  return saved.selection;
}

export function writeSelection(selection: Selection): void {
  if (!isSelection(selection)) throw new Error(invalid);
  writePrivateJSON(file, { version: 1, selection });
}
