import { pages } from "../src/pages.js";
import type {
  ImportBook,
  ImportPage,
  ImportRow,
  PageRequest,
} from "../src/notebook.js";
import { saveBook } from "./store.js";

export const usage = "Usage: cptr kindle [book title or ASIN] new [--dry-run]";
export function parseCommand(argv: string[]) {
  const args = argv.slice();
  if (args.shift() !== "kindle") throw new Error(usage);
  const dryRun = args.at(-1) === "--dry-run";
  if (dryRun) args.pop();
  if (args.pop()?.toLowerCase() !== "new") throw new Error(usage);
  const title = args.join(" ").trim();
  if (args.some((a) => !a.trim()) || /(?:^|\s)--|^-/.test(title))
    throw new Error(usage);
  return { title, dryRun };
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

type Reader = (request: PageRequest) => Promise<ImportPage>;
export async function library(read: Reader) {
  const books = new Map<string, ImportBook>();
  for await (const page of pages(read, { kind: "library" })) {
    if (page.kind !== "library")
      throw new Error("Expected a Kindle book list.");
    if (page.next === null && (page.books.length || books.size))
      throw new Error("Missing library end marker. No files changed.");
    if (!page.books.length && !page.next) break;
    const previous = books.size;
    for (const book of page.books) {
      const earlier = books.get(book.asin);
      if (
        earlier &&
        earlier.title &&
        book.title &&
        earlier.title !== book.title
      )
        throw new Error(
          "Kindle returned different titles for one ASIN. Retry the import.",
        );
      if (!earlier?.title) books.set(book.asin, book);
    }
    if (books.size === previous)
      throw new Error("Kindle library pagination stalled. No files changed.");
  }
  return [...books.values()];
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
  command: ReturnType<typeof parseCommand>,
  progress: (message: string) => void = () => {},
) {
  progress("Reading the Kindle book list…");
  const selected = matchingBooks(await library(read), command.title);
  const report = {
    books: selected.length,
    changed: 0,
    added: 0,
    updated: 0,
    limited: 0,
  };
  for (const [index, book] of selected.entries()) {
    progress(
      `Checking book ${index + 1} of ${selected.length} · ${report.added} new highlights`,
    );
    try {
      const { rows, limited } = await details(read, book.asin);
      const { added, updated } = await saveBook(
        directory,
        book,
        rows,
        command.dryRun,
      );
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
        `Stopped at book ${index + 1} of ${selected.length}. ${saved} ${reason}`,
      );
    }
  }
  return report;
}
