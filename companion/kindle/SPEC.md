# cptr Kindle

Companion 0.2.0 · 2026-12-26

Import Kindle highlights on demand into the local processed folder. The
same command runs from Terminal and Raycast. One Markdown file per book
is both the readable output and the record of what has been imported.

## 1. Commands

```sh
cptr kindle new
cptr kindle Deep Work new
cptr kindle "Deep Work" new
cptr kindle deep_work new
cptr kindle B000000001 new --dry-run
```

In Raycast choose **Cptr → Kindle** and enter `new` or `Deep Work new`.
The argument also accepts a pasted Terminal command, including a trailing
`--dry-run` flag.
A missing argument must never launch an all-books import.

| Request | Result |
|---|---|
| `new` | Read every book in the signed-in Kindle notebook. Import every available highlight missing from this destination. |
| `<title> new` | Import only the matching book. Prefer the exact normalized title, then a unique partial title. Ignore case, punctuation, accents and word separators such as underscores. |
| `<ASIN> new` | Select that edition directly. |
| No match or multiple matches | Stop before writing. For ambiguity show matching titles and ASINs so the user can narrow the request. |
| Trailing `--dry-run` in Terminal or Raycast | Calculate changes without creating a folder or modifying files. |

On the **first run**, every available passage is new for a book with no
local record. A single-book run does not mark other books as seen. A
later all-books run brings in everything still missing. Print progress
during the run and summarize highlights, note revisions and publisher
warnings when done.

## 2. Destination

Use `<Captures Folder>/processed/kindle/`. Terminal defaults to `~/cptr`
as the archive root. `CPTR_DIR` overrides it. Raycast passes its existing
**Captures Folder** preference to the same executable. Set both roots
to the same location to share import history.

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
Captures or Recent Captures. There is no badge, scheduled polling,
browser export picker or persistent copy of the notebook in a database.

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
  consults the files again, so a failed import needs no separate checkpoint.

## 4. Reading and transport

The [setup command](README.md) installs the user-local executable and
registers a [Chrome native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
for the specific unpacked extension. Chrome launches the helper. It waits
on a Unix socket inside a private user directory and accepts one local
import at a time. It exposes no network listener. Other processes running
as the same macOS user can also request notebook pages through this socket.
Use one trusted Chrome profile and one Kindle account per archive.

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
   using the ASIN, content limit state and token. Serialize requests with a
   400 ms pause. Read every selected book on every invocation. Day-only
   dates cannot rule out a same-day addition or note edit.
4. Parse HTML in an offscreen document. Return text to the local importer
   only for an import request. Keep the diagnostic probe counts-only.
   Stop on redirects, sign-in challenges, repeated cursors, duplicate
   annotation ids, missing end markers without totals or conflicting
   totals. A publisher warning by itself permits saving readable passages.

## 5. Verification

Run `npm run verify` in `companion/kindle` for offline tests of the
extension, native helper, installer, importer and built package. Run
`npm test` at the repository root for the Raycast command and its
argument handling. Use synthetic notebook pages and temporary archives
in CI. Keep personal notebook contents and identifiers out of fixtures.

### Live smoke test

1. Reload the extension in the signed-in Chrome profile. Confirm **Local
   helper connected** and run **Check 5 books**. Check title and author
   coverage, page endings and any warnings.
2. Point `CPTR_DIR` at an empty temporary root. Preview one book using
   `--dry-run` and confirm the destination does not exist.
3. Import that title. Compare the resulting Markdown with the notebook,
   including locations, notes and available page numbers and colors.
   Repeat using underscores in the query. Confirm the file contents
   and modification time stay identical.
4. Preview the same title in Raycast. Verify the destination matches the
   **Captures Folder** preference. A preview must leave the folder alone.

### Observations and limits

The installed companion passed the sample check, one-book import,
repeat import and Raycast preview. The live checks used a temporary
archive for writes. Chrome restart recovery remains unverified.

- The library can end in a separate response containing only an empty
  cursor. Some books require multiple annotation pages. Amazon did not
  supply independent highlight totals in the observed responses.
- Some annotation rows lacked readable highlight text. Publisher warnings
  did not establish how many passages were hidden.
- Annotation IDs matched across repeat reads. Stability across live
  edits remains unverified. Dates had day-level precision, so every
  selected book is reread on each import.
- Signed-out, challenge and empty-library responses have synthetic
  coverage. Stop on unrecognized markup.
