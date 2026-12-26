import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const stage = mkdtempSync(".kindle-build-");
const extension = join(stage, "extension");
const cli = join(stage, "cli");

function compile(config, output) {
  execFileSync(
    process.execPath,
    ["node_modules/typescript/bin/tsc", "-p", config, "--outDir", output],
    { stdio: "inherit" },
  );
}

// Compile both targets before touching either installed build. Swapping
// directories also keeps obsolete code and local files out of the extension.
function replace(source, destination, backup) {
  if (existsSync(destination)) renameSync(destination, backup);
  try {
    renameSync(source, destination);
  } catch (error) {
    if (existsSync(backup)) renameSync(backup, destination);
    throw error;
  }
}

try {
  if (pkg.version !== manifest.version)
    throw new Error("Kindle manifest and package versions differ.");
  compile("tsconfig.json", extension);
  compile("tsconfig.cli.json", cli);
  // Copy only the picker assets. Keep the modular CSS paths intact.
  for (const file of [
    "manifest.json",
    "offscreen.html",
    "options.html",
    "options.css",
    "ledger/ledger-quiet.css",
    "ledger/css/tokens.css",
    "ledger/css/fonts.css",
    "ledger/css/base.css",
    "ledger/css/icons.css",
    "ledger/css/components.css",
    "ledger/css/layout.css",
    "ledger/css/accessibility.css",
    "ledger/assets/fonts/GEIST-OFL-1.1.txt",
    "ledger/assets/fonts/Geist-Regular.otf",
    "ledger/assets/fonts/Geist-Medium.otf",
    "ledger/assets/fonts/Geist-SemiBold.otf",
    "ledger/assets/fonts/GeistMono-Regular.otf",
    "ledger/assets/icons/activity.svg",
    "ledger/assets/icons/arrow-up-right.svg",
    "ledger/assets/icons/bookmark.svg",
    "ledger/assets/icons/download.svg",
    "ledger/assets/icons/eye.svg",
    "ledger/assets/icons/filter.svg",
    "ledger/assets/icons/folder.svg",
    "ledger/assets/icons/repeat.svg",
    "ledger/assets/icons/right.svg",
    "ledger/assets/icons/search.svg",
    "ledger/assets/icons/terminal.svg",
  ]) {
    mkdirSync(join(extension, dirname(file)), { recursive: true });
    copyFileSync(file, join(extension, file));
  }
  const svg = readFileSync("icon.svg");
  mkdirSync(join(extension, "icons"));
  for (const [size, filename] of Object.entries({
    ...manifest.icons,
    ...manifest.action.default_icon,
  })) {
    const rendered = new Resvg(svg, {
      fitTo: { mode: "width", value: Number(size) },
    }).render();
    writeFileSync(join(extension, filename), rendered.asPng());
  }
  replace(cli, "cli/dist", join(stage, "previous-cli"));
  replace(extension, "dist", join(stage, "previous-extension"));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
