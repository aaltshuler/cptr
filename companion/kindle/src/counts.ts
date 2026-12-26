import { countHighlights } from "./check.js";
import {
  isAnnotatedDay,
  ProbeError,
  type PickerBook,
  type Reply,
} from "./notebook.js";
import { requestPacer } from "./pace.js";

type Book = Pick<PickerBook, "asin" | "annotationDays">;
const key = (asin: string) => "kindle.count.v1." + asin;
const lifetime = 30 * 24 * 60 * 60 * 1000;

// Display data only. Counts must never make a book eligible for a sync skip.
export function cachedCount({
  asin,
  annotationDays,
}: Book): number | undefined {
  if (!annotationDays?.length || !annotationDays.every(isAnnotatedDay)) return;
  try {
    const raw = localStorage.getItem(key(asin));
    if (!raw) return;
    const { day, checkedAt, count } = JSON.parse(raw);
    const age = Date.now() - checkedAt;
    if (
      day === annotationDays.join(",") &&
      Number.isSafeInteger(checkedAt) &&
      age >= 0 &&
      age < lifetime &&
      Number.isSafeInteger(count) &&
      count >= 0
    )
      return count;
  } catch {
    // Storage can be disabled or incomplete. Leave the count unknown.
  }
}

function remember({ asin, annotationDays }: Book, count: number) {
  if (!annotationDays?.length || !annotationDays.every(isAnnotatedDay)) return;
  try {
    localStorage.setItem(
      key(asin),
      JSON.stringify({
        day: annotationDays.join(","),
        checkedAt: Date.now(),
        count,
      }),
    );
  } catch {
    // Still show verified counts in this tab if browser storage is unavailable.
  }
}

// Use the diagnostic reader so the picker receives no highlights or notes.
export function countReader(signal: AbortSignal) {
  const pace = requestPacer();
  return async (book: Book) => {
    const count = await countHighlights(async (request) => {
      signal.throwIfAborted();
      await pace();
      signal.throwIfAborted();
      const reply: Reply = await chrome.runtime.sendMessage({
        action: "read",
        request,
      });
      signal.throwIfAborted();
      if ("error" in reply) throw new ProbeError(reply.error);
      return reply.page;
    }, book.asin);
    remember(book, count);
    return count;
  };
}
