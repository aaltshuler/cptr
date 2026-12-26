# Developing cptr

## Commands

```bash
npm run dev        # ray develop: builds, installs into Raycast, watches
npm test           # node:test via tsx, everything in src/lib/*.test.ts
npx tsc --noEmit && npx eslint . && npx prettier --check "src/**/*.{ts,tsx}"
```

`npm run build` (`ray build -e dist`) is not a dry run. Like `npm run dev`,
it writes into `~/.config/raycast/extensions/cptr/`, so Raycast runs
whatever was built last. To build without installing, give it a folder:
`npx ray build -e dist -o /tmp/cptr-build`. CI runs the tests, the three
checks above and `npm run test:package`. This builds into a temporary
folder, checks command sizes, then runs both packaged PDF readers against
a generated document. It leaves your installed commands alone.

The [Kindle companion](companion/kindle/README.md) has a Chrome extension
and a Node CLI. CI runs `npm ci && npm run verify` from
`companion/kindle/` using synthetic pages and temporary folders. This
builds the browser package and CLI, type-checks the tests and checks the
shipped permissions, content security policy, PNG sizes and asset list.
Run `npm test` there for only the TypeScript tests. Only `npm run setup`
installs the CLI and registers the native helper.

Keep the version in the companion's manifest and package in sync. Edit
`icon.svg` for icon changes and reload the unpacked `dist/` after
rebuilding. The browser package ships no npm dependencies. The test DOM
uses a pinned `htmlparser2` override under `linkedom` to avoid the
vulnerable transitive `domutils` version. Recheck it when updating the
test dependencies.

## Layout

```
src/capture-*.ts          six no-view commands, one per kind
src/reprocess-captures.ts no-view command over the whole archive
src/kindle.ts             imports Kindle highlights via the companion CLI
src/search-captures.tsx   view commands
src/recent-captures.tsx
src/lib/
  run.ts                  command runner: HUD, failure toast, follow-up work
  engines.ts              selection · web · region · screen · clipboard · pdf
  plan.ts · tabs.ts       pure decisions: what to write, which tab is meant
  browser.ts              live tab through the Raycast Browser Extension
  web.ts                  headless-browser re-fetch (PNG + PDF)
  pdf.ts · thumb.ts       PDF download and naming · thumbnails
  pdftext.ts              PDF text (unpdf) and Markdown (pdf2md, tidied)
  ocr.ts                  text in an image (macOS Vision through osascript)
  reprocess.ts            what an existing bundle lacks, and filling it in
  store.ts · meta.ts      bundle format v1, atomic writes
  scan.ts · preview.ts    scan, search, hit snippets · preview markdown
  capture-item.tsx        the row shared by Search and Recent
  tag-form.tsx            the tag editor
```

The command tests simulate Raycast, browser tabs and the HUD. A decision an
engine makes belongs in one of those (`plan.ts`, `tabs.ts`, `preview.ts`,
`reprocess.ts`) so that it stays testable; `engines.ts` only gathers the
inputs and performs the result. Three tests drive real tools and skip
themselves in CI: the headless-browser render, the Quick Look PDF thumbnail
and the text recognition.

## Constraints

- **A dependency must survive being repackaged.** The build bundles each
  dependency into one file, `node_modules/<name>/__bundle.js`, next to the
  commands, and loads it on first use. A package with a native addon (a
  `.node` file) is refused by the build. One that reads its own files by
  path builds fine and then fails at runtime. That is why PDF text goes
  through `unpdf`, whose pdf.js build needs no worker file and no native
  canvas, why text recognition calls the system's own framework, and why
  the re-fetch drives a browser's command line instead of puppeteer. After
  adding or upgrading a dependency, build to a folder and run the packaged
  file, not the one in the repo's `node_modules`.
- **Keep one copy of PDF.js.** The root npm override makes
  `@opendocsg/pdf2md` use the same `unpdf` 3 release as `pdftext.ts`.
  The converter still declares a 1.x range. We use only its compatible
  document and font APIs, verified by the packaged PDF test. Remove the
  override when the converter accepts the same major version. Check
  `npm ls unpdf` and `npm run test:package` after any change to either.
- **The worker heap is small.** Load the PDF engine only when extracting
  text. With the shared dependency, the engine ships once in a separate
  bundle. With both versions installed, Raycast inlines several megabytes
  of code into each command that works with PDFs.
- **A headless browser writes its output and then often never exits.**
  `web.ts` polls for stable output files and kills the process; it never
  waits for exit.
- **A no-view command is unloaded the moment it settles.** Cleanup on a
  timer may never run, so it is awaited. Work that must outlive the HUD is
  returned as a `followUp` function. The runner starts and awaits it
  after the HUD, including when the HUD itself fails.
- **`skills/` is reserved.** Raycast's build treats a top-level `skills/`
  folder as skills for its own AI, which is why the Claude Code skill lives
  in `companion/`.

## Large archives

Search stores the metadata and title for each row and loads the full
preview for the selected capture. The scan yields every 64 rows. A
superseded search finishes shared reads already in flight and stops
scheduling new ones. Recent keeps previews for its bounded list.

Finder PDFs stream into a private staging folder. Hash the bytes as they
are copied and generate the thumbnail from the staged file so that the
two always describe the same snapshot. Extraction still reads one
committed PDF into memory at a time. The Markdown converter makes its
own copy before PDF.js takes ownership of its input.

## Browsers

| | which browsers |
|---|---|
| Tab URL of the frontmost browser | Safari, Safari Technology Preview, Chrome, Chromium, Brave, Edge (including their beta, dev and canary builds), Arc, Vivaldi |
| Live tab content | any browser with the Raycast Browser Extension |
| Re-fetch | Chrome, Chromium, Brave or Edge in `/Applications` or `~/Applications`, or the Chromium browser picked in the settings |

**Which tab is meant.** When a listed browser is frontmost, its own tab URL
(asked through AppleScript) is the authority, because the Browser Extension
may live in a different browser. In any other app, including a browser that
is not listed (Firefox and its relatives have no AppleScript command for the
tab URL), the Browser Extension's tab is used only when it is unambiguous:
one window with one active tab.

Adding a browser means adding its bundle id to `BROWSER_TAB_SCRIPTS` in
`src/lib/support.ts`. Chrome is the one in daily use. The other Chromium
browsers share its AppleScript wording, and their beta, dev and canary
builds are listed by bundle id without having been tried.

## Not built

In rough order of interest:

1. Raycast AI tools (`capture-page`, `search-archive`), so that Raycast AI
   can save pages and answer from the archive.
2. `AI.ask` titles and tags written to `meta.ai` after a capture. The schema
   already has `ai` {`title`, `tags`} and `geometry`; nothing writes them.
3. A menu-bar command with today's count and recents.

Smaller: a Grid view for image kinds, "Copy Link to Capture" deeplinks, a
live capture count on Recent Captures, text for scanned PDFs, an `@dark`
icon.

Deliberately out: a Services menu item, a `cptr://` URL scheme, a login
item or clipboard watcher, and a one-gesture "smart" capture that guesses
the kind.
