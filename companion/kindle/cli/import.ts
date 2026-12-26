import { pages } from "../src/pages.js";
import { library, type Reader } from "../src/library.js";
import type { ImportBook, ImportRow } from "../src/notebook.js";
import { isSelection, type Selection } from "../src/selection.js";
import { saveBook } from "./store.js";
import type { Checkpoint } from "./index.js";
import { reusableBooks } from "./incremental.js";

export { library };

export const usage =
  "Usage: cptr kindle [book title or ASIN] new [--full] [--dry-run]";
export type Command = { title: string; dryRun: boolean; full?: boolean };
export function parseCommand(argv: string[]): Command {
  const args = argv.slice();
  if (args.shift() !== "kindle") throw new Error(usage);
  const flags = new Set<string>();
  while (args.at(-1)?.startsWith("--")) {
    const flag = args.pop()!;
    if ((flag !== "--dry-run" && flag !== "--full") || flags.has(flag))
      throw new Error(usage);
    flags.add(flag);
  }
  if (args.pop()?.toLowerCase() !== "new") throw new Error(usage);
  const title = args.join(" ").trim();
  if (args.some((a) => !a.trim()) || /(?:^|\s)--|^-/.test(title))
    throw new Error(usage);
  return {
    title,
    dryRun: flags.has("--dry-run"),
    ...(flags.has("--full") && { full: true }),
  };
}

function words(title: string) {
  return title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function matchingBooks(books: ImportBook[], title: string) {
  if (!title) return books;
  const asin = books.find((b) => b.asin === title.toUpperCase());
  if (asin) return [asin];
  const needle = words(title);
  if (!needle) throw new Error("Enter a book title or ASIN.");
  const exact = books.filter((b) => words(b.title) === needle);
  const matches = exact.length
    ? exact
    : books.filter((b) => words(b.title).includes(needle));
  if (!matches.length)
    throw new Error("No matching Kindle book. Try a shorter title or ASIN.");
  if (matches.length > 1) {
    const choices = matches
      .slice(0, 5)
      .map(
        (b) =>
          b.title.replace(/\p{C}|\s/gu, " ").slice(0, 64) + " (" + b.asin + ")",
      )
      .join(" · ");
    throw new Error(
      `${matches.length} books match. Use a longer title or ASIN. ${choices}`,
    );
  }
  return matches;
}

async function details(read: Reader, asin: string) {
  const ids = new Set<string>();
  const rows: ImportRow[] = [];
  let expected: number | null = null;
  let limited = false;
  for await (const page of pages(read, { kind: "book", asin })) {
    if (page.kind !== "book") throw new Error("Expected Kindle highlights.");
    if (
      page.expected !== null &&
      expected !== null &&
      page.expected !== expected
    )
      throw new Error("Conflicting Kindle totals. Book left unchanged.");
    expected ??= page.expected;
    if (page.next === null && expected === null)
      throw new Error("Missing Kindle page ending. Book left unchanged.");
    limited ||= page.limitWarning;
    for (const row of page.rows) {
      if (row.id && ids.has(row.id))
        throw new Error("Repeated annotation id. Book left unchanged.");
      if (row.id) ids.add(row.id);
      if (row.text.trim()) rows.push(row);
    }
  }
  if (expected !== null && expected !== rows.length)
    throw new Error("Kindle highlight total differs. Book left unchanged.");
  return { rows, limited };
}

export async function runImport(
  read: Reader,
  directory: string,
  command: Command,
  progress: (message: string) => void = () => {},
  selection: Selection = null,
  entries = new Map<string, Checkpoint>(),
  now = Date.now(),
) {
  // A named request explicitly overrides the saved filter. Never interpret
  // an empty or outdated subset as a request for the entire library.
  if (!command.title && !isSelection(selection))
    throw new Error(
      "Invalid Kindle book selection. Check cptr Kindle in Chrome.",
    );
  const filter =
    command.title || selection === null ? null : new Set(selection);
  if (filter?.size === 0)
    throw new Error(
      "No Kindle books selected. Choose books in cptr Kindle in Chrome.",
    );
  progress("Reading the Kindle book list…");
  const books = await library(read);
  const selected = filter
    ? books.filter((book) => filter.has(book.asin))
    : matchingBooks(books, command.title);
  if (filter && !selected.length)
    throw new Error(
      "None of the selected Kindle books are available. Check your account or selection in Chrome.",
    );
  const reusable =
    command.full || command.title
      ? new Map<string, Checkpoint>()
      : await reusableBooks(directory, selected, entries, now);
  const pending = selected.filter((book) => !reusable.has(book.asin));
  const report = {
    books: selected.length,
    cached: reusable.size,
    unavailable: filter ? filter.size - selected.length : 0,
    changed: 0,
    added: 0,
    updated: 0,
    limited: [...reusable.values()].filter((check) => check.limited).length,
  };
  for (const [index, book] of pending.entries()) {
    progress(
      `Checking book ${index + 1} of ${pending.length} · ${report.added} new highlights`,
    );
    // Even a failed forced refresh must be retried on the next sync.
    if (!command.dryRun) entries.delete(book.asin);
    try {
      const { rows, limited } = await details(read, book.asin);
      const { added, updated, hash } = await saveBook(
        directory,
        book,
        rows,
        command.dryRun,
      );
      if (!command.dryRun && book.annotatedDay)
        entries.set(book.asin, {
          day: book.annotatedDay,
          verifiedAt: now,
          hash,
          limited,
        });
      report.added += added;
      report.updated += updated;
      report.changed += Number(added + updated > 0);
      report.limited += Number(limited);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Could not read Kindle book.";
      const saved =
        command.dryRun || !report.changed
          ? "No files changed."
          : `${report.changed} book${report.changed === 1 ? "" : "s"} saved. Retry to continue.`;
      throw new Error(
        `Stopped at book ${index + 1} of ${pending.length}. ${saved} ${reason}`,
      );
    }
  }
  return report;
}
