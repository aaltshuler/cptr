# cptr Kindle

Companion 0.3.0 · 2026-12-26

Import Kindle highlights on demand into the local processed folder.
Chrome, Terminal and Raycast share a saved book selection and a local
importer. One Markdown file per book is both the readable output and
the record of what has been imported.

## 1. Book selection and commands

### Chrome picker

Opening **cptr Kindle** from the monochrome open book icon or clicking
**Refresh library** reads the complete book list. Show a cover thumbnail
beside each title, author and ASIN. Searching matches all terms across
the text fields. **Selected only** narrows the view further. Filtering
alone never changes the selection.

- **Select all** adds every book in the current library to a fixed list,
  including hidden rows. Preserve unavailable choices already on that list.
- **Select none** clears the entire list, including hidden and unavailable
  choices, and turns off **Selected only**.
- When a filter shows some but not all books, **Select shown** and
  **Deselect shown** affect only visible matches. Unchecking a book or
  deselecting matches in **All books** switches to a fixed list with the
  other current books still checked.

| Saved choice | Import scope |
|---|---|
| **All books** (default) | Every book in the current notebook, including books added later. |
| **Choose books** | Only the saved ASINs present in the current notebook. Future additions start unchecked. |
| Empty fixed list | Pause sync. Disable Preview and Sync and reject unqualified commands before reading the library. |

Keep changes in the picker until **Save selection**. **Discard changes**
restores the saved choice. Disable **Preview** and **Sync selected** or
**Sync all** while there are unsaved changes or no available books in
scope. A preview calculates changes without creating an archive, writing
Markdown or updating the sync index. **Recheck every book in scope**
bypasses the index for the next preview or sync and resets when the
helper accepts the request. Save alone never imports highlights.

Keep unavailable ASINs in the saved list. Show the count in the picker
and skip those books during sync. If every saved ASIN is unavailable,
stop without writing. **Remove unavailable books** edits the draft.
Saving it drops those IDs. Deselecting a book never removes its files.

### Highlight counts

The library supplies no per-book totals. Show a dash for an unknown count
and `0` for a verified zero. Clicking **Highlights** cycles through highest
first, lowest first and original library order. Sort unknowns last in
both directions.

**Count highlights** queues all books with unknown counts in the filtered
list at click time, including unchecked books. Later filter changes leave
the queue intact. When all shown books have counts, **Recount highlights**
reads all of them again to catch same-day edits. Run the scan in the
picker tab. **Stop counting** preserves completed results. The scan never
changes the selection or writes Markdown or the sync index.

Read all annotation pages for each queued ASIN. Count rows with readable
highlight text, excluding notes without a passage and suppressed text.
A publisher warning alone permits a count. Never report a partial count
for an incomplete book or one whose reported total differs.

Cache completed counts in the extension's `localStorage`, keyed by ASIN.
Store only the sorted set of validated annotation dates, count and check
timestamp per entry. Reuse a count only when it is less than 30 days old
and all occurrences of the ASIN supply the same set of valid dates as
before. **Refresh library** rereads dates. Conflicting dates still prevent
skipping an annotation read during sync.

### Terminal and Raycast

```sh
cptr kindle new
cptr kindle new --dry-run
cptr kindle new --full
cptr kindle new --full --dry-run
cptr kindle Deep Work new
cptr kindle "Deep Work" new
cptr kindle deep_work new
cptr kindle B000000001 new --dry-run
```

In Raycast choose **Cptr → Kindle** and enter `new` or `Deep Work new`.
The argument also accepts a pasted Terminal command. Either entry point
accepts `--full` and `--dry-run` after `new`, once each in either order.
A missing argument must never launch an all-books import.

| Request | Result |
|---|---|
| `new` | Apply the saved selection. Import readable highlights missing from this destination. |
| `<title> new` | Import only the matching book from the full library. Prefer the exact normalized title, then a unique partial title. Ignore case, punctuation, accents and word separators such as underscores. |
| `<ASIN> new` | Select that edition directly, regardless of the saved selection. |
| No match or multiple matches | Stop before writing. For ambiguity show matching titles and ASINs so the user can narrow the request. |
| `--full` | Reread all annotation pages for the books in scope. Keep the saved selection unless a title or ASIN overrides it. |
| `--dry-run` | Calculate changes without creating a folder, modifying Markdown or updating the sync index. |

An explicit title or ASIN bypasses both the selection file and the index
lookup for that run, including when the saved list is empty. It never
changes the saved choice.
On the **first run**, every available passage is new for a book with no
local record. A single-book run does not mark other books as seen. A
later all-books run brings in everything still missing. Print progress
during the run and summarize highlights, note revisions, books checked
(including the count from the index), unavailable choices, destination
and publisher warnings when done.

## 2. Destination

Append `processed/kindle/` to the archive root. Chrome's native helper and
the Terminal command each use their own process's `CPTR_DIR`, defaulting
to `~/cptr`. Chrome shows the resolved destination under **Chrome saves to**.
Raycast passes its **Captures Folder** preference as `CPTR_DIR` to the
same executable. Only imports into the same root share import history.

```text
~/cptr/processed/
  kindle/
    a-small-book-B000000001.md
    another-book-B000000002.md
  papers/
  …existing topic digests…
```

Each file contains the title, author, notebook link, blockquoted passages
and any available location, page, color and attached note. Include only
passages with readable highlight text. Escape Markdown and HTML from
Amazon. A publisher warning signals that some text may be unavailable.
Do not guess a hidden count.

Kindle imports go directly to processed Markdown. They create no dated
capture bundles, require no digest pass and make no changes to Search
Captures or Recent Captures. There is no scheduled sync or browser folder
permission. Keep the book list in memory.

## 3. Identity, edits and retries

- Identify a book by ASIN, including when the displayed title changes.
  The generated name includes the ASIN. A hidden book marker also lets
  the file be renamed within the folder.
- Use HTML comments in each file to record hashed annotation ids, fallback
  location and passage keys, and the last imported note hash. The markers
  belong to the passages. Removing a marker makes the corresponding
  passage eligible for import again.
- For a known id, keep the saved quote and local edits. When an id is
  missing, compare location and normalized passage text. Skip unchanged
  passages. Append changed notes or a note removal beneath their passage.
  Preserve prior revisions. Never delete a saved passage because it
  disappeared from Amazon.
- Write only changed books. Stage each file in the destination directory,
  flush it, then link a new file exclusively or replace an existing owned
  file after checking for concurrent edits. Refuse ambiguous or damaged
  book records. Do not overwrite unrelated files.
- Complete all pages for a book before writing it. Stop on an error and
  report how far the command got. Earlier books stay committed. A retry
  consults the files again. The Markdown alone is sufficient for recovery.

### Incremental checks

Every import reads the complete book list. On first use or after upgrading
without an index, read annotations for every book in scope. A successful
non-preview read establishes a baseline for that book in this destination
when the library provides a valid annotation day.

On later runs, skip a book's annotation pages only if all of these hold.

1. The run has no explicit title, ASIN or request for a full check.
2. The current annotation day matches the saved calendar date. The
   previous successful check occurred at least 48 hours after midnight
   UTC at the start of that date. Waiting 48 hours after an early check
   cannot make that check eligible.
3. The check is less than 30 days old. Reject future timestamps.
4. The book's local Markdown still has the same SHA-256 hash, or the
   file was absent at both checks. Apply the usual file ownership and
   duplicate checks before trusting a match.

Of the eligible books last checked at least 24 hours ago, reread up to
five per run, oldest first. Reuse the publisher warning for each skipped
book without advancing its timestamp. A day is an imperfect signal.
An edit that leaves the date unchanged may appear only on a later check.
An explicit title, ASIN or full check forces a fresh read immediately.

Store the disposable index in `~/.local/share/cptr/kindle/index-<hash>.json`.
The filename uses the lowercase SHA-256 digest of the resolved destination
path. A version 1 file contains `version` and `entries`, an object keyed
by ASIN. Each entry contains only these fields.

| Field | Value |
|---|---|
| `day` | Valid calendar day in `YYYY-MM-DD` from the library. |
| `verifiedAt` | Successful check's run start time in Unix milliseconds. |
| `hash` | Lowercase SHA-256 digest of the resulting Markdown, or `null` when there is no file. |
| `limited` | Boolean indicating a publisher warning. |

Treat missing, malformed or unsafe index files as empty. Ignore invalid
entries. On a real sync, invalidate a book's old entry before fetching
annotations and replace it only after a successful read and merge. Save
changed entries atomically in a private file (mode `0600`), even when a
later book fails. Index write failures must not invalidate an import.
Previews may read the index but never change it.

## 4. Reading and transport

The [setup command](README.md) installs the user-local executable and
registers a [Chrome native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
for the specific unpacked extension. Chrome launches the helper. It waits
on a Unix socket inside a private user directory and accepts one local
import at a time. It exposes no network listener. Other processes running
as the same macOS user can also request notebook pages through this socket.
Use one trusted Chrome profile and one Kindle account per archive.

### Preferences and progress

The helper atomically saves `~/.local/share/cptr/kindle/selection.json`
as a private file (mode `0600`) for the macOS user. A version 1 record
has exactly two fields, `version` and `selection`. Store `null` for all
books or an array of unique ASINs for a fixed selection, including `[]`.
Missing preferences default to all books. Invalid data, an unknown
version or an unsafe path must stop a selection-based import. The
preference is shared across archives and Kindle accounts. It contains
no titles, authors, passages or notes.

The options page requests status, saves a choice or starts a preview or
sync through the service worker. Reject stale sync requests if their
selection differs from the saved choice. Reject saves and additional
imports during an active import. The helper runs the import independently
of the options tab and retains progress or the latest result in memory
for that connection. The page polls status while its job runs. Closing
the tab does not cancel the job. Keep Chrome running.

### Notebook reads

1. The extension worker fetches only pages under
   `https://read.amazon.com/notebook` using Chrome's existing session.
   Permissions are limited to the notebook host, native messaging and an
   offscreen document. No password entry, cookie extraction, browser
   debugging or scripted clicks are needed.
2. Read the [entire library](https://github.com/ebastos/highlights/blob/bb8bfd75c205a49232118e68a9ccd77374b5c751/src/lib/extract.js#L38-L77)
   with `?library=list&token=`. Follow the cursor until the end. A response
   consisting only of a terminal library input without a value is valid
   on a continuation. Reject blank HTML and unknown markup.
3. Select books, then request [annotation pages](https://github.com/hadynz/obsidian-kindle-plugin/blob/2639ea1f8b9a8984d9d6814f255895c641529106/src/scraper/scrapeBookHighlights.ts#L20-L51)
   only for books requiring a read, using the ASIN, content limit state
   and token. In each import, picker library load or highlight count,
   serialize requests and space their starts at least 400 ms apart.
   Count network and parsing time toward that interval.
4. Parse HTML in an offscreen document with an `img-src 'none'` policy
   in effect before the parser loads. Send only ASINs, titles, authors,
   optional cover image IDs and valid annotation days in the picker
   library response. Keep the book list in memory. Count highlights with
   the same text-free annotation data used for diagnostics. Return
   passage text and notes only to the local importer for sync or preview.
   Diagnostic reports contain counts and status only and cover the
   sample or full notebook independently of the saved selection.
   Stop on redirects, sign-in challenges, repeated cursors, duplicate
   annotation ids, missing end markers without totals or conflicting
   totals. A publisher warning by itself permits saving readable passages.

### Cover thumbnails

Use the existing book list for covers without additional notebook
requests. Only the picker loads thumbnails. Set `loading="lazy"` and
`referrerpolicy="no-referrer"` before setting the image source. Restrict
remote images to `https://m.media-amazon.com/images/I/` in the extension
page policy. Keep host permissions and `connect-src` unchanged. Use a
local placeholder for missing, invalid or failed images. Never archive
covers or their URLs.

## 5. Verification

Run `npm run verify` in `companion/kindle` for offline tests of the
extension, native helper, installer, importer and built package. Run
`npm test` at the repository root for the Raycast command and its
argument handling. Use synthetic notebook pages and temporary archives
in CI. Keep personal notebook contents and identifiers out of fixtures.

### Live smoke test

1. Reload the extension in the signed-in Chrome profile. Confirm **Local
   helper connected**. Open **Notebook diagnostics** and run **Check 5
   books**. Check title and author coverage, page endings and warnings.
2. In a test profile, record the original selection. Choose and save one
   book. Reload the picker and verify the choice. Use **Preview**. Point
   the Terminal command's `CPTR_DIR` at an empty temporary root, run
   `cptr kindle new --dry-run` and verify the same scope and no writes.
3. Import that title. Compare the resulting Markdown with the notebook,
   including locations, notes and available page numbers and colors.
   Repeat using underscores in the query. Confirm the file contents
   and modification time stay identical.
4. For a book with an old, valid annotation day, repeat `new` immediately
   with the same destination and saved selection. Confirm the summary
   includes **1 from index**. Run `new --full --dry-run` and verify a
   fresh read with no changes to the Markdown or index.
5. Preview the same selection in Raycast. Verify the destination matches
   **Captures Folder**. Filter to a few uncounted books including an
   unchecked book. Run **Count highlights**, change the filter and confirm
   only the original matches were counted. Check the sort cycle and reload
   to verify reuse for matching dates. Restore the filter and run
   **Recount highlights**. Confirm the selection, Markdown and index
   are unchanged.
6. Compare **Select all** and **Select shown** under a search filter.
   Use **Select none**, save and confirm `new` stops while an explicit
   title preview still works. Restore the original selection before
   finishing.

### Observations and limits

The 0.2.0 companion passed the sample check, one-book import, repeat
import and Raycast preview. The live checks used a temporary archive for
writes. Chrome restart recovery remains unverified.

- The library can end in a separate response containing only an empty
  cursor. Some books require multiple annotation pages. Amazon did not
  supply independent highlight totals in the observed responses.
- Some annotation rows lacked readable highlight text. Publisher warnings
  did not establish how many passages were hidden.
- Annotation IDs matched across repeat reads. Stability across live
  edits remains unverified. Dates had day-level precision. The index
  cannot guarantee immediate detection of every edit.
- Signed-out, challenge and empty-library responses have synthetic
  coverage. Stop on unrecognized markup.
