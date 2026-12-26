// Parse Amazon's markup in an inert document. Never render response HTML.
import { parseCoverId } from "./covers.js";

export type PageRequest =
  | { kind: "library"; token?: string }
  | { kind: "book"; asin: string; token?: string; limit?: string };

export type Book = {
  asin: string;
  title: boolean;
  author: boolean;
  date: "missing" | "day" | "time" | "other";
};

export type Row = {
  id: string;
  highlight: boolean;
  note: boolean;
  location: boolean;
  color: boolean;
  page: boolean;
};

export type ImportBook = {
  asin: string;
  title: string;
  author: string;
  annotatedDay?: string;
};
export type PickerBook = Pick<ImportBook, "asin" | "title" | "author"> & {
  coverId?: string;
  annotationDays?: string[];
};
export type ImportRow = {
  id: string;
  text: string;
  note: string;
  location: string;
  color: string;
  page: string;
};

// A missing field is distinct from an explicit empty end marker.
type ShelfPage<B> = { kind: "library"; books: B[]; next: string | null };
type NotebookPage<B, R> =
  | ShelfPage<B>
  | {
      kind: "book";
      rows: R[];
      next: string | null;
      limit: string;
      expected: number | null;
      limitWarning: boolean;
    };

export type Page = NotebookPage<Book, Row>;
export type ImportPage = NotebookPage<ImportBook, ImportRow>;
export type PickerPage = ShelfPage<ImportBook & { coverId?: string }>;
type ParsedBook = ImportBook & { date: Book["date"]; coverId?: string };
type ParsedPage = NotebookPage<ParsedBook, ImportRow>;

export type Reply = { page: Page } | { error: string };

// Only throw controlled messages across the service worker boundary.
export class ProbeError extends Error {}

const asinPattern = /^[A-Z0-9]{10}$/;
const site = "https://read.amazon.com/notebook";

function param(value = ""): string {
  if (typeof value !== "string")
    throw new ProbeError("Invalid pagination data.");
  // Amazon can return already-escaped tokens. Preserve escapes and literal plus signs.
  return encodeURIComponent(value).replace(/%25([\da-f]{2})/gi, "%$1");
}

export function notebookURL(request: PageRequest): URL {
  const token = param(request.token);
  if (request.kind === "library") {
    // The initial notebook page can contain only the selected book. Ask
    // for the shelf explicitly, including for the first page.
    return new URL(`${site}?library=list&token=${token}&`);
  }
  if (
    request.kind !== "book" ||
    typeof request.asin !== "string" ||
    !asinPattern.test(request.asin)
  ) {
    throw new ProbeError("Invalid notebook request.");
  }
  return new URL(
    `${site}?asin=${request.asin}&contentLimitState=${param(request.limit)}&token=${token}`,
  );
}

function value(root: ParentNode, selector: string): string {
  return root.querySelector(selector)?.getAttribute("value")?.trim() ?? "";
}
function cursor(doc: Document, selector: string): string | null {
  const fields = doc.querySelectorAll(selector);
  if (fields.length > 1) throw new ProbeError("Ambiguous pagination fields.");
  if (!fields[0]?.matches("input")) return null;
  // Amazon omits the value attribute on the terminal input.
  return fields[0].getAttribute("value")?.trim() ?? "";
}

// DOMParser doesn't apply Amazon's stylesheets. Respect the page's explicit
// hiding rules and exclude templates without mutating the source document.
const hidden =
  "script,style,template,noscript,[hidden],[aria-hidden=true],.aok-hidden";
const alerts =
  ".kp-notebook-content-limit, #kp-notebook-content-limit, .a-alert-content";
const annotation = ".a-row.a-spacing-base";

function hiddenByStyle(el: Element) {
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test(
    el.getAttribute("style") ?? "",
  );
}

function isHidden(el: Element) {
  if (el.closest(hidden)) return true;
  for (let parent: Element | null = el; parent; parent = parent.parentElement)
    if (hiddenByStyle(parent)) return true;
  return false;
}

function visibleText(el: Element, passage = false): string {
  if (isHidden(el) || (passage && el.closest(alerts))) return "";
  return fieldText(el, passage);
}

function fieldText(el: Element, passage = false): string {
  if (!el.childElementCount) return el.textContent?.trim() ?? "";
  const copy = el.cloneNode(true) as Element;
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  for (const child of copy.querySelectorAll(
    passage ? hidden + "," + alerts : hidden,
  ))
    child.remove();
  for (const child of copy.querySelectorAll("[style]"))
    if (hiddenByStyle(child)) child.remove();
  return (copy.textContent ?? "").replace(/\r\n?/g, "\n").trim();
}

function content(root: ParentNode, selector: string): string {
  const field = root.querySelector(selector);
  return field ? visibleText(field) : "";
}

function dateKind(date: string): Book["date"] {
  if (!date) return "missing";
  if (/\d{1,2}:\d{2}|^\d{10}(?:\d{3})?$/.test(date)) return "time";
  if (/\d{4}/.test(date)) return "day";
  return "other";
}

// Round-trip calendar days in UTC to reject rollover dates such as
// February 30 without shifting the shelf date into a different time zone.
export function isAnnotatedDay(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000")
  )
    return false;
  const parsed = new Date(value);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

const months =
  "january february march april may june july august september october november december".split(
    " ",
  );
const weekdays =
  "sunday monday tuesday wednesday thursday friday saturday".split(" ");

function matchesName(token: string, name: string): boolean {
  const short = name.slice(0, 3);
  const abbreviation = token.replace(/\.$/, "");
  return (
    token === name ||
    abbreviation === short ||
    (name === "september" && abbreviation === "sept")
  );
}

function annotatedDay(raw: string): string | undefined {
  const english = raw
    .toLowerCase()
    .match(/^(?:([a-z]+\.?),\s+)?([a-z]+\.?)\s+(\d{1,2}),\s+(\d{4})$/);
  if (!english) return isAnnotatedDay(raw) ? raw : undefined;
  const [, weekday, name, day, year] = english;
  const month = months.findIndex((full) => matchesName(name, full)) + 1;
  if (!month) return;
  const iso = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (!isAnnotatedDay(iso)) return;
  if (weekday && !matchesName(weekday, weekdays[new Date(iso).getUTCDay()]))
    return;
  return iso;
}

// The shelf can finish with a separate page containing only the cursor.
// A blank response or an unexpected HTML page is not an end marker.
function finalLibraryMarker(doc: Document): boolean {
  return (
    !doc.head.children.length &&
    doc.body.children.length === 1 &&
    !!doc.body.firstElementChild?.matches(
      "input.kp-notebook-library-next-page-start",
    ) &&
    !doc.body.textContent?.trim()
  );
}

function structure(doc: Document): string {
  const count = (selector: string) => doc.querySelectorAll(selector).length;
  return `${doc.body.children.length} elements, ${count("input")} inputs, ${count(".kp-notebook-library-next-page-start")} list cursors, ${count(".a-row.a-spacing-base")} rows, ${doc.body.textContent?.trim() ? "text" : "no text"}.`;
}

function shelfCover(entry: Element): string | undefined {
  for (const image of entry.querySelectorAll("img[src]")) {
    // Never resolve a relative path against a notebook-provided base URL.
    const id = parseCoverId(image.getAttribute("src"));
    if (id) return id;
  }
}

function library(
  doc: Document,
  continuation: boolean,
  includeCovers = false,
): ShelfPage<ParsedBook> {
  const books = Array.from(
    doc.querySelectorAll(".kp-notebook-library-each-book"),
    (entry): ParsedBook => {
      if (!asinPattern.test(entry.id))
        throw new ProbeError(
          "Unrecognized book identifier. Library incomplete.",
        );
      // Amazon can hide entire shelf entries until its own scripts reveal
      // them. Their searchable title and author are still authoritative.
      const title =
        entry.querySelector("h2.kp-notebook-searchable") ??
        entry.querySelector("h2");
      const author =
        entry.querySelector("p.kp-notebook-searchable") ??
        entry.querySelector("p");
      const dates = entry.querySelectorAll(
        'input[id^="kp-notebook-annotated-date-"]',
      );
      const date = dates[0]?.getAttribute("value")?.trim() ?? "";
      return {
        asin: entry.id,
        title: title ? fieldText(title) : "",
        author: author ? fieldText(author).replace(/^By:\s*/i, "") : "",
        date: dateKind(date),
        annotatedDay: dates.length === 1 ? annotatedDay(date) : undefined,
        coverId: includeCovers ? shelfCover(entry) : undefined,
      };
    },
  );
  const next = cursor(doc, ".kp-notebook-library-next-page-start");
  if (books.length && !books.some((book) => book.title))
    throw new ProbeError("Kindle book titles missing. Library incomplete.");
  if (!books.length) {
    if (continuation && next === "" && finalLibraryMarker(doc))
      return { kind: "library", books, next };
    const empty = doc.querySelector(
      "#kp-notebook-library-empty, .kp-notebook-library-empty",
    );
    if (continuation || next || !empty || !visibleText(empty)) {
      throw new ProbeError(
        "Library not recognized. " +
          structure(doc) +
          (next ? " Nonempty cursor." : ""),
      );
    }
  }
  return { kind: "library", books, next };
}

function highlightTotal(doc: Document, hasRows: boolean): number | null {
  // Only a Kindle-specific count can establish an empty book. For pages
  // with annotations also accept a separate "N Highlights | M Notes" label.
  const ids = "#kp-notebook-highlights-count, #kp-notebook-annotation-count";
  const excluded =
    annotation +
    ", #highlight, #note, h1, h2, h3, .kp-notebook-library-each-book";
  const counts = new Set<number>();
  for (const el of doc.querySelectorAll(
    hasRows ? ids + ", span, p, div" : ids,
  )) {
    const named = el.matches(ids);
    if (!named && !/highlights?\s*\|/i.test(el.textContent ?? "")) continue;
    if (el.closest(excluded) || el.querySelector(excluded)) continue;
    const text = visibleText(el);
    const label = text.match(
      /^([\d,]+)\s*highlights?(?:\s*\|\s*[\d,]+\s*notes?)?$/i,
    );
    if (!named && !text.includes("|")) continue;
    const digits =
      label?.[1] ?? (el.id === "kp-notebook-highlights-count" ? text : "");
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(digits)) continue;
    const n = Number(digits.replaceAll(",", ""));
    if (Number.isSafeInteger(n)) counts.add(n);
  }
  if (counts.size > 1)
    throw new ProbeError("Conflicting Kindle highlight totals.");
  return counts.values().next().value ?? null;
}

function annotationText(row: Element, selector: string): string {
  const values = Array.from(row.querySelectorAll(selector), (field) =>
    visibleText(field, true),
  ).filter(Boolean);
  if (values.length > 1)
    throw new ProbeError("Ambiguous Kindle annotation fields.");
  return values[0] ?? "";
}

function annotations(
  doc: Document,
  asin: string,
  continuation: boolean,
): ParsedPage {
  for (const field of doc.querySelectorAll(
    "#kp-notebook-asin, #kp-notebook-annotations-asin",
  )) {
    const returned = field.getAttribute("value")?.trim();
    if (returned && returned !== asin)
      throw new ProbeError("Notebook returned a different book.");
  }
  const next = cursor(doc, ".kp-notebook-annotations-next-page-start");
  const rows: ImportRow[] = [];
  // A partially migrated layout can still contain a valid end marker and
  // some recognized rows. Never commit just those rows on a mixed page.
  for (const field of doc.querySelectorAll('[id="highlight"]'))
    if (!field.closest(annotation) && visibleText(field, true))
      throw new ProbeError("Highlight outside a recognized annotation row.");
  // Amazon repeats IDs inside annotation rows. Scope each lookup to its row.
  for (const row of doc.querySelectorAll(annotation)) {
    if (isHidden(row)) continue;
    const text = annotationText(row, '[id="highlight"]');
    const note = annotationText(row, '[id="note"]');
    const location = value(row, '[id="kp-annotation-location"]');
    if (!text && !note && !location) continue;
    const header =
      content(row, '[id="annotationHighlightHeader"]') +
      " " +
      content(row, '[id="annotationNoteHeader"]');
    const classes =
      row.querySelector(".kp-notebook-highlight")?.className ?? "";
    const color =
      classes.match(
        /\bkp-notebook-highlight-(yellow|blue|pink|orange)\b/i,
      )?.[1] ?? header.match(/\b(yellow|blue|pink|orange) highlight/i)?.[1];
    rows.push({
      id: row.id,
      text,
      note,
      location,
      color: color?.toLowerCase() ?? "",
      page:
        header
          .match(/\bpage[:\s]+(\d+(?:,\d{3})*)/i)?.[1]
          .replaceAll(",", "") ?? "",
    });
  }
  const expected = highlightTotal(doc, rows.length > 0);
  if (!rows.length && (continuation || next || expected !== 0)) {
    throw new ProbeError("Annotation layout not recognized. " + structure(doc));
  }
  return {
    kind: "book",
    rows,
    next,
    limit: cursor(doc, ".kp-notebook-content-limit-state") ?? "",
    expected,
    limitWarning: Array.from(doc.querySelectorAll(alerts)).some((el) =>
      /(?:publisher.{0,60}(?:limit|restrict)|export limit|clipping limit)/i.test(
        visibleText(el).replace(/\s+/g, " "),
      ),
    ),
  };
}

function checkAccess(doc: Document) {
  if (
    doc.querySelector(
      '#captchacharacters, form[action*="validateCaptcha"], iframe[src*="captcha"]',
    ) ||
    /robot check|amazon captcha/i.test(doc.title ?? "")
  ) {
    throw new ProbeError(
      "Amazon challenge. Open the notebook in Chrome to continue.",
    );
  }
  if (
    doc.querySelector(
      '#ap_signin_form, #ap_email, form[name="signIn"], form[action*="/ap/signin"]',
    ) ||
    /amazon sign[ -]?in/i.test(doc.title ?? "")
  ) {
    throw new ProbeError(
      "Signed out. Sign in at the notebook, then try again.",
    );
  }
}

function parseNotebook(doc: Document, request: PageRequest): ParsedPage {
  checkAccess(doc);
  return request.kind === "library"
    ? library(doc, !!request.token)
    : annotations(doc, request.asin, !!request.token);
}

// Only an explicit shelf read for the picker can include cover identifiers.
export function parsePickerPage(
  doc: Document,
  request: PageRequest,
): PickerPage {
  if (request.kind !== "library") throw new ProbeError("Expected a book list.");
  checkAccess(doc);
  const page = library(doc, !!request.token, true);
  return {
    ...page,
    books: page.books.map(({ asin, title, author, annotatedDay, coverId }) => ({
      asin,
      title,
      author,
      ...(annotatedDay ? { annotatedDay } : {}),
      ...(coverId ? { coverId } : {}),
    })),
  };
}

// The probe reports only field presence and opaque keys for pagination
// and identity checks. Never add the import payload to diagnostics.
export function parsePage(doc: Document, request: PageRequest): Page {
  const page = parseNotebook(doc, request);
  if (page.kind === "library") {
    return {
      ...page,
      books: page.books.map(({ asin, title, author, date }) => ({
        asin,
        title: !!title,
        author: !!author,
        date,
      })),
    };
  }
  return {
    ...page,
    rows: page.rows.map(({ id, text, note, location, color, page }) => ({
      id,
      highlight: !!text,
      note: !!note,
      location: !!location,
      color: !!color,
      page: !!page,
    })),
  };
}

export function parseImportPage(
  doc: Document,
  request: PageRequest,
): ImportPage {
  const page = parseNotebook(doc, request);
  if (page.kind === "book") return page;
  return {
    ...page,
    books: page.books.map(({ asin, title, author, annotatedDay }) => ({
      asin,
      title,
      author,
      ...(annotatedDay ? { annotatedDay } : {}),
    })),
  };
}
