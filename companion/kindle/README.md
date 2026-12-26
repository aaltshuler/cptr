<img src="icon.svg" width="56" height="56" alt="">

# cptr Kindle

Save highlights and attached notes from [Kindle Notebook](https://read.amazon.com/notebook)
to **`~/cptr/processed/kindle/`**. You get one Markdown file per book.
Choose books in Chrome, then sync from Chrome, Terminal or Raycast.

## Choose books in Chrome

After [setup](#set-up-on-macos), click the monochrome open book icon for
**cptr Kindle** in Chrome. The picker shows titles, authors, ASINs and
available cover thumbnails. Opening it doesn't start an import.

**All books** is the default and includes future additions. To sync a
fixed list instead, click **Choose books**.

Search by title, author or ASIN and check the editions you want. Use
**Selected only** to review your choices. Click anywhere on a row or
press Space on its checkbox to toggle it. The first Tab stop, **Skip to
sync controls**, jumps past the book list.

| Action | Effect |
| --- | --- |
| **Select all** | Checks every current book, even with a filter active. The list excludes future additions. |
| **Select none** | Clears all choices, including hidden and unavailable books. |
| **Select shown** or **Deselect shown** | Changes only the visible matches when a filter narrows the list. |

Click **Save selection** to apply changes across Chrome, Terminal and
Raycast. **Discard changes** restores the last saved choice.

Check **Chrome saves to**, then click **Preview** to see what would
change without writing Markdown or updating the sync index. Click
**Sync selected** or **Sync all** to import. Keep Chrome running. You
can close the picker and reopen it to check progress.

In **Choose books**, new books start unchecked. Saving an empty list
pauses sync. Removing a book keeps its existing Markdown. If a selected
book disappears from the notebook, cptr skips it and remembers the choice.
To forget it, click **Remove unavailable books**, then **Save selection**.
If none of your choices are available, sync stops.

### Count and sort highlights

The Kindle book list has no highlight totals. A dash in **Highlights**
means the count is unknown. Filter the list first to save time, then click
**Count highlights**. Chrome checks every book showing a dash in the
filtered list, including unchecked books. Changing the filter during the
scan leaves that queue intact.

Keep the picker tab open. Larger scans take longer because Chrome reads
every annotation page for each queued book, spacing requests at least
400 ms apart. **Stop counting** keeps completed counts. Counting leaves
your selection, Markdown and sync index unchanged. Only readable highlights
count. Notes without a passage and text withheld by the publisher are
excluded.

Click **Highlights** to cycle through highest first, lowest first and
original order. Dashes sort last in both directions. **Refresh library**
checks for changed annotation dates. When every book shown has a count,
use **Recount highlights** to catch edits made on the same day.

## Import from Terminal or Raycast

Use `new` to sync your saved selection. A title or ASIN overrides the
selection for one run, even if you saved an empty list. Replace
`Deep Work` with a title in your notebook.

| Terminal | Raycast → Cptr → Kindle | Scope |
| --- | --- | --- |
| `cptr kindle "Deep Work" new --dry-run` | `Deep Work new --dry-run` | Preview changes without writing files |
| `cptr kindle deep_work new` | `deep_work new` | Import one book |
| `cptr kindle new --dry-run` | `new --dry-run` | Preview the saved selection |
| `cptr kindle new` | `new` | Import the saved selection, initially all books |
| `cptr kindle new --full` | `new --full` | Reread every book in the saved selection |

In Raycast, search for **cptr kindle**, press Tab to enter the argument,
then press Return to run it. You can paste a full Terminal command into
the argument. Combine the flags to preview a full check with
`cptr kindle new --full --dry-run`.

Title matching ignores case, accents and punctuation. An exact title wins,
then a unique partial match. If several books match, use a longer title or
the ASIN shown in the error.

## How repeat imports work

**The first run saves every readable highlight missing from the folder.**
Later runs append new passages and record changes to attached notes.
Unchanged files keep their modification times. To open the default
destination in Finder, run `open ~/cptr/processed/kindle`.

The first sync after upgrading from 0.2 reads every book in scope to build a
local index. This can take several minutes. Later runs still read the
book list but can skip annotation pages when Amazon's last annotation
date and your local file are unchanged. The summary shows how many books
came **from index**, along with changes, the destination and any publisher
warnings. Previews can use the index but never update it.

Amazon's dates have day-level precision and may miss note edits. cptr
rechecks recent activity and rotates through older books. After 30 days
the next sync in scope always rereads the book. To catch an edit
immediately, name the book or use `--full` for your saved selection.
In Chrome, check **Recheck every book in scope** before the next preview
or sync. This applies once and keeps the same selection.

## Set up on macOS

Use Google Chrome 116 or later and Node.js 22.22.2 or later. Keep this
checkout in a stable location. From the repository root, run

```sh
cd companion/kindle
npm ci
npm run setup
```

1. Make sure `~/.local/bin` is on your shell's `PATH`. Run `cptr --help`
   to check the launcher. Add `export PATH="$HOME/.local/bin:$PATH"`
   to `~/.zshrc` if needed and open a new Terminal window.
2. In **one** trusted Chrome profile, go to `chrome://extensions`, enable
   **Developer mode**, choose **Load unpacked** and select the
   **`companion/kindle/dist`** folder printed by setup.
3. Sign in to [Kindle Notebook](https://read.amazon.com/notebook) in that
   profile. Keep Chrome running. You can close the notebook tab.
4. Click **cptr Kindle** in Chrome's Extensions menu. Look for **Local
   helper connected** and [choose books](#choose-books-in-chrome).
5. For Raycast, also [install or rebuild cptr](../../README.md#install)
   from the repository root. Terminal works independently.

### Where files go

The three entry points share a book selection. They share import history
when they write to the same archive. Each appends `processed/kindle/` to
its archive root.

| Run from | Archive root |
| --- | --- |
| Chrome | The helper's `CPTR_DIR`, defaulting to `~/cptr`. Check **Chrome saves to** for the actual destination. |
| Terminal | The shell's `CPTR_DIR`, defaulting to `~/cptr`. To change it, run `export CPTR_DIR="$HOME/Notes/cptr"`. |
| Raycast | The **Captures Folder** preference. |

Changing a shell variable doesn't change the environment of an already
running Chrome helper. Use a separate archive for each Kindle account
and review your selection when switching accounts.

## Keep local edits

A file such as `deep-work-B000000001.md` contains a link to the notebook,
quoted passages, attached notes and available location, page and color
details. These files go straight into `processed/` and do not appear in
Search Captures or Recent Captures.

You can edit a file or rename it within the folder. Keep its
`<!-- cptr-kindle … -->` and `<!-- cptr-highlight … -->` comments with
their passages. They identify the book and track imported highlights and
notes. A changed or removed note adds a revision under the original quote.
A deletion on Amazon leaves your local copy intact. Moving the file out
of the folder makes that book eligible for a fresh import.

## Privacy and permissions

Chrome uses your signed-in session to fetch notebook pages on demand.
There is no scheduled sync, cookie export, telemetry or third-party upload.
The [Manifest V3 extension](manifest.json) requests three kinds of access.

| Access | Purpose |
| --- | --- |
| `https://read.amazon.com/*` | Fetch Kindle Notebook pages. The worker and content security policy restrict notebook requests to `/notebook`. |
| `offscreen` | Parse HTML locally with images blocked and without running Amazon's scripts. |
| `nativeMessaging` | Connect to the local helper registered for this unpacked extension's ID. |

Only the picker loads cover thumbnails, as rows approach the visible
area. Amazon receives image requests under
`https://m.media-amazon.com/images/I/` without a referrer. This needs no
extra notebook requests. If a cover is missing or fails to load, the
picker shows a local placeholder. cptr never saves covers to the archive.

The picker caches counts separately in the extension's `localStorage`.
Each entry contains only the ASIN, annotation dates, count and check time.
Chrome reuses a count only if it is less than 30 days old and the book's
annotation dates still match. When Kindle lists an edition twice, both
dates must match. A missing or invalid date prevents reuse.

Chrome starts the [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).
It accepts one importer at a time on a local Unix socket at
`~/.local/share/cptr/kindle/notebook.sock`. Its directory is private to
your macOS user. **Other processes running as that user can request
notebook data while the helper is connected.** There is no HTTP listener.
The local importer writes the Markdown files. The helper and importer
keep private JSON files under `~/.local/share/cptr/kindle/`.

- `selection.json` records a version and the selected ASINs. A missing
  file or a `null` selection means **All books**. An empty array means none.
- Each `index-<hash>.json` covers one destination. Its name uses a hash of
  the resolved folder path. It records a version and, per ASIN, the
  annotation date, last check time, local file hash (or `null` if absent)
  and a publisher warning flag. A missing or damaged index prompts a
  fresh check at the next sync. The Markdown files keep the import history.

Neither file contains titles, authors, highlights or notes. Diagnostic
reports contain counts and status only.

## Updates and troubleshooting

- **Update** — run `npm ci` and `npm run setup` again in this directory.
  Reload **cptr Kindle** at `chrome://extensions`. Rebuild the root
  Raycast extension if its command changed. Setup records absolute paths
  to Node and the checkout. After moving the checkout, remove the old
  extension and load the new `dist` folder.
- **Helper unavailable** — make sure only one profile has cptr Kindle
  enabled. Click the toolbar icon and **Reconnect**. If the Node path
  changed, repeat setup and reload the extension.
- **Sign-in, challenge or rate limit** — open the notebook, resolve any
  prompts, or wait for the rate limit to clear. Retry the same command.
  Completed books stay saved. An incomplete book is left unchanged.
- **Missing books** — click **Open notebook** to confirm the account,
  then **Refresh library**. Clear the search and turn off **Selected only**
  to see the entire list.
- **Invalid selection file** — back up `selection.json` and move it out
  of the helper directory. Reload the picker and save your choices before
  running `new`. A missing file restores the all-books default.
- **Unexpected counts** — expand **Notebook diagnostics** and try
  **Check 5 books** or **Check all books**. These read-only checks use
  the library independently of your saved selection.
  Enter a known book count under **Expected books** to check the list.
  Amazon may omit independent totals and limit visible passages. A
  publisher warning cannot tell you how much text is missing.
- **Conflicting files** — back up local edits. Keep one Markdown file
  per ASIN in the folder and restore damaged markers from a backup.
  Setup also refuses to replace an unrelated `cptr` executable.

To uninstall, remove **cptr Kindle** from Chrome, then remove only the
files created by setup listed below. The two launchers carry an
`Installed by cptr Kindle setup` comment. Keep your Markdown archive.

- `~/.local/bin/cptr`
- `~/.local/share/cptr/kindle/native`
- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.cptr.kindle.json`

To clear your choices and cached checks as well, remove `selection.json`
and the `index-<hash>.json` files from `~/.local/share/cptr/kindle/`.
Without a saved selection, the next install defaults to **All books**.

## Development

Run `npm ci && npm run verify` here to build both targets and run the
offline tests. They use synthetic notebook pages and temporary folders.
The build renders the [hand-coded SVG](icon.svg) into
[Chrome's PNG icon sizes](https://developer.chrome.com/docs/extensions/develop/ui/configure-icons).
Only `npm run setup` installs the launchers. See the [spec](SPEC.md)
for import rules and live checks.

The picker uses a local subset of [Ledger Quiet](ledger/ledger-quiet.css)
1.0.0 and follows the system's light or dark appearance. The extension
bundles its styles, SVG masks and Geist fonts, including the
[font license](ledger/assets/fonts/GEIST-OFL-1.1.txt). The build needs no
separate design system checkout. When adding an icon or typeface, include
it in the asset list in [the build script](scripts/build.mjs) and run
`npm run verify` to check the packaged references.
