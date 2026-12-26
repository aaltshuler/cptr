import type { ImportBook } from "../src/notebook.js";
import type { Checkpoint } from "./index.js";
import { bookHash } from "./store.js";

const day = 86_400_000;

export async function reusableBooks(
  directory: string,
  selected: ImportBook[],
  entries: Map<string, Checkpoint>,
  now: number,
) {
  const reusable = new Map<string, Checkpoint>();
  const review: [string, number][] = [];
  for (const book of selected) {
    const check = entries.get(book.asin);
    if (!check || !book.annotatedDay || check.day !== book.annotatedDay)
      continue;

    // A day is not a revision. Require a successful read AFTER the day
    // ended everywhere, even if the next sync is weeks later. Otherwise
    // two edits on the same date can permanently look identical.
    const age = now - check.verifiedAt;
    if (
      age < 0 ||
      age >= 30 * day ||
      !(check.verifiedAt >= Date.parse(check.day) + 2 * day) ||
      (await bookHash(directory, book)) !== check.hash
    )
      continue;
    reusable.set(book.asin, check);
    if (age >= day) review.push([book.asin, check.verifiedAt]);
  }
  // Catch edits that Amazon doesn't reflect on the shelf. Rotate at most
  // five older books per run, without repeatedly opening today's books.
  review.sort((a, b) => a[1] - b[1]);
  for (const [asin] of review.slice(0, 5)) reusable.delete(asin);
  return reusable;
}
