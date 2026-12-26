<img src="icon.svg" width="56" height="56" alt="">

# cptr Kindle

Save highlights and attached notes from [Kindle Notebook](https://read.amazon.com/notebook)
to **`~/cptr/processed/kindle/`**. You get one Markdown file per book.
Run an import from Terminal or Raycast whenever you want to catch up.

## Import highlights

After [setup](#set-up-on-macos), try a preview for one book. Replace
`Deep Work` with a title in your notebook.

| Terminal | Raycast → Cptr → Kindle | Scope |
| --- | --- | --- |
| `cptr kindle "Deep Work" new --dry-run` | `Deep Work new --dry-run` | Preview changes without writing files |
| `cptr kindle deep_work new` | `deep_work new` | Import one book |
| `cptr kindle new` | `new` | Import all books |

In Raycast, search for **cptr kindle**, press Tab to enter the argument,
then press Return to run it. You can paste a full Terminal command into
the argument. Add `--dry-run` at the end of either command to preview.

**The first run saves every readable highlight missing from the folder.**
Later runs append new passages and record changes to attached notes.
Unchanged files keep their modification times. The summary shows the
counts, destination and any publisher warnings. To open the default
destination in Finder after importing, run `open ~/cptr/processed/kindle`.

Title matching ignores case, accents and punctuation. An exact title wins,
then a unique partial match. If several books match, use a longer title or
the ASIN shown in the error. A one-book import reads the book list and
only that book's annotations. An all-books import rereads every book to
catch edits, which can take several minutes for a large library.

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
   helper connected**. **Check 5 books** verifies notebook access without
   writing files. **Copy report** copies counts and status only.
5. For Raycast, also [install or rebuild cptr](../../README.md#install)
   from the repository root. Terminal works independently.

Terminal uses `~/cptr` as the archive root. To change it, set
`export CPTR_DIR="$HOME/Notes/cptr"`. Set Raycast's **Captures Folder**
to the same root to share import history. Both append `processed/kindle/`
to that path. Use a separate root for each Kindle account.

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
| `https://read.amazon.com/*` | Fetch Kindle Notebook pages. The worker and content security policy restrict requests to `/notebook`. |
| `offscreen` | Parse HTML locally without running Amazon's scripts. |
| `nativeMessaging` | Connect to the local helper registered for this unpacked extension's ID. |

Chrome starts the [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).
It accepts one importer at a time on a local Unix socket at
`~/.local/share/cptr/kindle/notebook.sock`. Its directory is private to
your macOS user. **Other processes running as that user can request
notebook data while the helper is connected.** There is no HTTP listener.
The CLI writes the Markdown files. The browser's diagnostic checks show
aggregate counts only.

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
- **Unexpected counts** — try **Check 5 books** or **Check all books**.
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

## Development

Run `npm ci && npm run verify` here to build both targets and run the
offline tests. They use synthetic notebook pages and temporary folders.
The build renders the [hand-coded SVG](icon.svg) into
[Chrome's PNG icon sizes](https://developer.chrome.com/docs/extensions/develop/ui/configure-icons).
Only `npm run setup` installs the launchers. See the [spec](SPEC.md)
for import rules and live checks.
