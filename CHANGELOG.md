# Cptr Changelog

## [0.2.0] - 2026-12-26

### Kindle highlights

- Choose books in the [Chrome companion](companion/kindle/README.md).
  Search by title, author or ASIN, preview covers, and sort by highlight count.
  Long titles and author lists fade at the end of the second line.
- Save a selection for Chrome, Terminal and Raycast. **All books** includes
  future additions. You can also sync a single book by title or ASIN.
- Sync highlights and note revisions into one Markdown file per book under
  `processed/kindle/`. A local index speeds up repeat checks. Use `--full`
  to recheck every book in scope or `--dry-run` to preview changes.

### Capture and search

- Search supports quoted filters such as `tag:"to read"` and keeps results
  separate when you change the Captures Folder. Invalid capture metadata
  is skipped, and cleanup only removes verified staging folders.
- Search loads previews for the selected result and stops scanning for
  superseded queries. Finder PDF imports stream to disk.
- Browser captures distinguish routes that differ after `#` and stop if the
  page changes during a read. If a live page fails to load, cptr asks
  before requesting it logged out.
- Reprocess Captures can repair missing text and retry failed extraction.
  Clipboard capture handles HTML when plain text is blank. Plain-text
  previews display Markdown syntax literally.
- Updated the Raycast API and PDF libraries. The text and Markdown
  readers now share one packaged copy of `unpdf` 3.

## [0.1.0] - 2026-11-19

- Six capture commands, one per kind: Selection, Web Page, Region, Full Screen, Clipboard and PDF. Each capture is a plain folder with a `meta.json` sidecar.
- Web pages are archived from the live tab through the Raycast Browser Extension (reader Markdown, text and a window screenshot), or re-fetched logged-out by a headless browser.
- PDFs get searchable text and a Markdown version with headings.
- Text in screenshots, regions and clipboard images is recognized on the Mac and made searchable.
- Search Captures: full-text search with `kind:`, `app:` and `tag:` filters, ranked by use. Recent Captures: the newest 100, with previews.
- Tags can be edited from either view, and Markdown copied where a capture has it.
- Reprocess Captures fills in text and Markdown that existing captures lack.
- Settings: the captures folder, archiving the page behind a selection, text recognition, keeping the full-page PDF, and the browser used for a re-fetch.
