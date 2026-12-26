import {
  ProbeError,
  type ImportBook,
  type ImportPage,
  type PageRequest,
} from "./notebook.js";
import { pages } from "./pages.js";

export type Reader = (request: PageRequest) => Promise<ImportPage>;
export async function library(read: Reader) {
  const books = new Map<string, ImportBook>();
  for await (const page of pages(read, { kind: "library" })) {
    if (page.kind !== "library")
      throw new ProbeError("Expected a Kindle book list.");
    if (page.next === null && (page.books.length || books.size))
      throw new ProbeError("Missing library end marker. No files changed.");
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
        throw new ProbeError(
          "Kindle returned different titles for one ASIN. Retry the import.",
        );
      // Overlapping pages can straddle an edit. A conflicting date must
      // force a live annotation read, even when both titles agree.
      const preferred = earlier?.title ? earlier : book;
      if (earlier && earlier.annotatedDay !== book.annotatedDay) {
        const { asin, title, author } = preferred;
        books.set(asin, { asin, title, author });
      } else {
        books.set(book.asin, preferred);
      }
    }
    if (books.size === previous)
      throw new ProbeError(
        "Kindle library pagination stalled. No files changed.",
      );
  }
  return [...books.values()];
}
