import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { isAnnotatedDay } from "../src/notebook.js";
import { local } from "./paths.js";
import { readPrivateJSON, writePrivateJSON } from "./private-file.js";

export type Checkpoint = {
  day: string;
  verifiedAt: number;
  hash: string | null;
  limited: boolean;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Apply the same allowlist on both read and write. Never persist book
// metadata, passages, notes or arbitrary extra properties from the caller.
function* checkpoints(
  entries: Iterable<[string, unknown]>,
): Generator<[string, Checkpoint]> {
  const now = Date.now();
  for (const [asin, value] of entries) {
    if (
      typeof asin !== "string" ||
      !/^[A-Z0-9]{10}$/.test(asin) ||
      !record(value)
    )
      continue;
    const { day, verifiedAt, hash, limited } = value;
    if (
      Object.keys(value).length === 4 &&
      isAnnotatedDay(day) &&
      typeof verifiedAt === "number" &&
      Number.isSafeInteger(verifiedAt) &&
      verifiedAt > 0 &&
      verifiedAt <= now &&
      (hash === null ||
        (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))) &&
      typeof limited === "boolean"
    )
      yield [asin, { day, verifiedAt, hash, limited }];
  }
}

function load(file: string): Map<string, Checkpoint> {
  try {
    const saved = readPrivateJSON(file, 16 * 1024 * 1024);
    if (
      record(saved) &&
      saved.version === 1 &&
      Object.keys(saved).length === 2 &&
      record(saved.entries)
    )
      return new Map(checkpoints(Object.entries(saved.entries)));
  } catch {
    // The archive is authoritative. Unreadable or unsafe caches force a reread.
  }
  return new Map();
}

export function openIndex(destination: string, folder = local) {
  const key = createHash("sha256").update(resolve(destination)).digest("hex");
  const file = join(folder, `index-${key}.json`);
  const entries = load(file);
  return {
    entries,
    flush() {
      writePrivateJSON(file, {
        version: 1,
        entries: Object.fromEntries(checkpoints(entries)),
      });
    },
  };
}
