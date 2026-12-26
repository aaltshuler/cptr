import { pages } from "./pages.js";
import {
  ProbeError,
  type Book,
  type Row,
  type Page,
  type PageRequest,
} from "./notebook.js";

export type Scope = "sample" | "full";
export type Read = (request: PageRequest) => Promise<Page>;

// This object is also the complete allowlist for diagnostics. No keys, URLs or text.
export function blankReport() {
  return {
    requests: 0,
    libraryPages: 0,
    firstPage: 0,
    books: 0,
    titles: 0,
    authors: 0,
    dates: { day: 0, time: 0, other: 0, missing: 0 },
    selected: 0,
    checked: 0,
    unverifiedLibraryEnd: false,
    unverifiedBookEnds: 0,
    multiPage: 0,
    rows: 0,
    highlights: 0,
    notes: 0,
    ids: 0,
    locations: 0,
    colors: 0,
    pages: 0,
    limitWarnings: 0,
    countsChecked: 0,
    mismatches: 0,
    repeatedIds: "Not checked",
  };
}
export type Report = ReturnType<typeof blankReport>;

async function readBook(read: Read, asin: string) {
  const rows: Row[] = [];
  const ids = new Set<string>();
  let highlights = 0;
  let expected: number | null = null;
  let pageCount = 0;
  let warning = false;
  let missingEnd = false;
  for await (const page of pages(read, { kind: "book", asin })) {
    if (page.kind !== "book") throw new ProbeError("Expected a book.");
    pageCount++;
    if (
      page.expected !== null &&
      expected !== null &&
      expected !== page.expected
    )
      throw new ProbeError("Conflicting highlight totals. Check incomplete.");
    expected ??= page.expected;
    missingEnd = page.next === null;
    warning ||= page.limitWarning;
    for (const row of page.rows) {
      if (row.id && ids.has(row.id))
        throw new ProbeError("Duplicate annotation id. Book incomplete.");
      if (row.id) ids.add(row.id);
      if (row.highlight) highlights++;
      rows.push(row);
    }
  }
  return { rows, ids, highlights, expected, pageCount, warning, missingEnd };
}

export async function countHighlights(
  read: Read,
  asin: string,
): Promise<number> {
  const { rows, highlights, expected, missingEnd } = await readBook(read, asin);
  if (expected === null && (missingEnd || !rows.length))
    throw new ProbeError("Cannot verify the end of this book.");
  if (expected !== null && expected !== highlights)
    throw new ProbeError("Kindle highlight total differs. Count incomplete.");
  return highlights;
}

export async function check(
  scope: Scope,
  fetchPage: Read,
  update: (report: Report) => void = () => {},
  expectedBooks?: number,
): Promise<Report> {
  const report = blankReport();
  const read: Read = async (request) => {
    report.requests++;
    update(report);
    return fetchPage(request);
  };
  const books = new Map<string, Book>();
  for await (const page of pages(read, { kind: "library" })) {
    if (page.kind !== "library") throw new ProbeError("Expected a book list.");
    if (report.libraryPages && !page.books.length && !page.next) break;
    report.unverifiedLibraryEnd =
      page.next === null &&
      page.books.length > 0 &&
      expectedBooks === undefined;
    for (const book of page.books) {
      if (books.has(book.asin)) continue;
      books.set(book.asin, book);
      report.titles += Number(book.title);
      report.authors += Number(book.author);
      report.dates[book.date]++;
    }
    if (!report.libraryPages) report.firstPage = books.size;
    if (report.libraryPages++ && report.books === books.size) {
      throw new ProbeError(
        "No new books on a continuation page. Library incomplete.",
      );
    }
    report.books = books.size;
  }

  if (expectedBooks !== undefined && report.books !== expectedBooks) {
    throw new ProbeError(
      "Library count differs from the notebook. Check incomplete.",
    );
  }
  // Include the last book in a small sample so we exercise both ends of the library.
  const all = [...books.keys()];
  const selected =
    scope === "full" || all.length <= 5
      ? all
      : [...all.slice(0, 4), all[all.length - 1]];
  report.selected = selected.length;
  for (const asin of selected) {
    const { rows, ids, highlights, expected, pageCount, warning, missingEnd } =
      await readBook(read, asin);
    if (expected !== null) {
      report.countsChecked++;
      if (expected !== highlights) report.mismatches++;
    } else if (missingEnd) report.unverifiedBookEnds++;
    report.rows += rows.length;
    report.highlights += highlights;
    report.notes += rows.filter((row) => row.note).length;
    report.locations += rows.filter((row) => row.location).length;
    report.colors += rows.filter((row) => row.color).length;
    report.pages += rows.filter((row) => row.page).length;
    report.ids += ids.size;
    report.multiPage += Number(pageCount > 1);
    report.limitWarnings += Number(warning);
    report.checked++;
    if (ids.size && report.repeatedIds === "Not checked") {
      const repeated = await readBook(read, asin);
      const same =
        ids.size === repeated.ids.size &&
        Array.from(ids).every((id) => repeated.ids.has(id));
      report.repeatedIds = same
        ? "Matched across two reads"
        : "Changed between reads";
    }
    update(report);
  }
  return report;
}
