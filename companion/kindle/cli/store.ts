import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import type { ImportBook, ImportRow } from "../src/notebook.js";

function slug(title: string) {
  const words = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}+/gu, "")
    .match(/[\p{L}\p{N}]+/gu);
  // Keep the filename below 255 bytes even with four-byte characters.
  return Array.from(words?.join("-") ?? "book")
    .slice(0, 48)
    .join("")
    .replace(/-$/, "");
}

function normalized(value: string) {
  return value.replace(/\r\n?/g, "\n").trim();
}

// Treat notebook text as prose, including inside quotes. In particular,
// don't turn images, HTML or Obsidian embeds into active Markdown.
function prose(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]~|#]/g, "\\$&")
    .replace(/^(\s*)([+=-])/gm, "$1\\$2")
    .replace(/^(\s*\d{1,9})([.)])(?=\s)/gm, "$1\\$2");
}

function inline(value: string) {
  return prose(value.replace(/\s+/g, " ").trim());
}

function noteLine(note: string, changed: boolean) {
  if (!note) return changed ? "\n**Note removed**\n" : "";
  const label = changed ? "Updated note" : "Note";
  return `\n**${label}** · ${prose(note).replaceAll("\n", "  \n")}\n`;
}

function passage(row: ImportRow, text: string, note: string) {
  const details = [
    row.location && `Location ${inline(row.location)}`,
    row.page && `Page ${inline(row.page)}`,
    inline(row.color),
  ].filter(Boolean);
  const quote = prose(text)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return (
    quote +
    "\n" +
    (details.length ? `\n${details.join(" · ")}\n` : "") +
    noteLine(note, false)
  );
}

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function digest(value: string) {
  return fingerprint(value).slice(0, 32);
}

// Keep the index in the Markdown it describes. A completed file replacement
// commits the passages and their identities together, even after a crash.
const highlight =
  /^<!-- cptr-highlight ([a-f0-9]{32}|-) ([a-f0-9]{32}) ([a-f0-9]{32}) -->$/;

function merge(original: string, rows: ImportRow[]) {
  type Entry = { line: number; id: string; noteHash: string; seen: boolean };
  const byId = new Map<string, Entry>();
  // Distinct annotations can share a passage and location. A missing id
  // cannot safely identify which of those annotations owns a note.
  const byText = new Map<string, Entry | null>();
  function index(key: string, entry: Entry) {
    if (entry.id !== "-") byId.set(entry.id, entry);
    const previous = byText.get(key);
    byText.set(
      key,
      previous === undefined || previous?.line === entry.line ? entry : null,
    );
  }
  const crlf = original.includes("\r\n");
  // Leave line endings in hand-edited sections intact. Normalize only
  // newly written fragments to the existing file's convention.
  const fragment = (text: string) =>
    crlf ? text.replaceAll("\n", "\r\n") + "\r" : text;
  const lines = original.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [line, value] of lines.entries()) {
    if (!value.trimStart().startsWith("<!-- cptr-highlight")) continue;
    const match = highlight.exec(value.trim());
    if (!match)
      throw new Error(
        "Damaged Kindle highlight marker. Check the Markdown file.",
      );
    const [, id, key, noteHash] = match;
    if (
      id === "-" ? byText.has(key) : byId.has(id) || byText.get(key)?.id === "-"
    )
      throw new Error(
        "Duplicate Kindle highlight marker. Check the Markdown file.",
      );
    index(key, { line, id, noteHash, seen: false });
  }

  let added = 0;
  let updated = 0;
  for (const row of rows) {
    const text = normalized(row.text);
    if (!text) continue;
    const note = normalized(row.note);
    const noteHash = digest(note);
    const id = row.id ? digest(row.id) : "-";
    const key = digest(JSON.stringify([row.location, text]));
    const fallback = byText.get(key);
    if (id === "-" && fallback === null)
      throw new Error(
        "Missing annotation id for two identical Kindle passages. Book left unchanged.",
      );
    const found =
      byId.get(id) ??
      (id === "-" || fallback?.id === "-" ? fallback : undefined);
    const savedId = id === "-" && found ? found.id : id;
    const marker = `<!-- cptr-highlight ${savedId} ${key} ${noteHash} -->`;
    if (found) {
      if (found.noteHash === noteHash) {
        if (found.id === "-" && id !== "-") {
          // Preserve the known id on the next change to this book. If the
          // book is otherwise unchanged, leave the file untouched.
          found.id = id;
          byId.set(id, found);
          lines[found.line] = lines[found.line].replace(
            "<!-- cptr-highlight - ",
            `<!-- cptr-highlight ${id} `,
          );
        }
        found.seen = true;
        continue;
      }
      if (found.seen)
        throw new Error(
          "Conflicting notes for a Kindle highlight. Retry the import.",
        );
      // Keep earlier notes and hand edits. A revision goes just before the
      // marker for the original quote, without repeating that quote.
      lines[found.line] = fragment(noteLine(note, true) + marker);
      updated++;
    } else {
      lines.push(
        fragment(""),
        fragment(passage(row, text, note).trimEnd()),
        fragment(marker),
      );
      added++;
    }
    const entry = {
      line: found?.line ?? lines.length - 1,
      id: savedId,
      noteHash,
      seen: true,
    };
    index(key, entry);
  }
  return {
    added,
    updated,
    body: lines.join("\n") + "\n",
  };
}

async function findBook(dir: string, book: ImportBook, tag: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  let existing: { path: string; body: string } | undefined;
  for (const file of entries) {
    if (!/\.md$/i.test(file.name)) continue;
    // Skip the other generated filenames. Also recognize files the user
    // renamed, provided the book marker is still there.
    const suffix = /-([A-Z0-9]{10})\.[mM][dD]$/.exec(file.name)?.[1];
    if (suffix && suffix !== book.asin) continue;
    const path = join(dir, file.name);
    const body = file.isFile() ? await readFile(path, "utf8") : "";
    const tags = body
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("<!-- cptr-kindle"));
    if (tags.length !== 1 || tags[0] !== tag) {
      if (suffix || tags.includes(tag))
        throw new Error(
          `Unrecognized Kindle file at ${path}. Refusing to overwrite it.`,
        );
      continue;
    }
    if (existing)
      throw new Error(
        `Multiple Kindle files for ${book.asin}. Keep just one copy in this folder.`,
      );
    existing = { path, body };
  }
  return existing;
}

async function commit(
  dir: string,
  path: string,
  original: string | undefined,
  body: string,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.kindle-${randomUUID()}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(body);
      await file.sync();
    } finally {
      await file.close();
    }
    if (original === undefined) {
      await link(temp, path); // Fail if another file has appeared.
    } else {
      // Compare bytes, so an edited file containing invalid UTF-8 can
      // never be silently rewritten with replacement characters.
      if (!(await readFile(path)).equals(Buffer.from(original)))
        throw new Error(`File changed during import. Retry ${path}.`);
      await rename(temp, path);
    }
  } finally {
    await rm(temp, { force: true });
  }
}

// Validate ownership, including renamed and duplicate files, before
// trusting a previous check. A missing file with a known hash is a miss.
export async function bookHash(dir: string, book: ImportBook) {
  const file = await findBook(dir, book, `<!-- cptr-kindle ${book.asin} -->`);
  return file ? fingerprint(file.body) : null;
}

export async function saveBook(
  dir: string,
  book: ImportBook,
  rows: ImportRow[],
  dryRun = false,
) {
  if (!/^[A-Z0-9]{10}$/.test(book.asin))
    throw new Error("Invalid Kindle book identifier.");
  const tag = `<!-- cptr-kindle ${book.asin} -->`;
  const existing = await findBook(dir, book, tag);
  const path =
    existing?.path ?? join(dir, `${slug(book.title)}-${book.asin}.md`);
  const source = `[Kindle Notebook](https://read.amazon.com/notebook?asin=${book.asin})`;
  const details = [inline(book.author), source].filter(Boolean).join(" · ");
  const header = `${tag}\n# ${inline(book.title) || book.asin}\n\n${details}\n`;
  const { added, updated, body } = merge(existing?.body ?? header, rows);
  if (!dryRun && (added || updated))
    await commit(dir, path, existing?.body, body);
  // Fingerprint the bytes we actually merged. A later read could include a
  // concurrent edit that we have never checked against the notebook.
  const saved = added || updated ? body : existing?.body;
  const hash = saved === undefined ? null : fingerprint(saved);
  return { added, updated, path, hash };
}
