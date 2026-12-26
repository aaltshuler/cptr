import { createHash, randomUUID } from "node:crypto";
import {
  linkSync,
  unlinkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  lstatSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  assertPrivateDirectory,
  bin,
  host,
  hostName,
  local,
  manifest,
} from "./paths.js";

const cli = dirname(fileURLToPath(import.meta.url));
const dist = realpathSync(join(cli, "../../../dist"));
// Chrome derives the id of a keyless unpacked extension from its absolute path.
const id = createHash("sha256")
  .update(dist)
  .digest("hex")
  .slice(0, 32)
  .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const marker = "# Installed by cptr Kindle setup";
function launcher(name: string) {
  return `#!/bin/sh\n${marker}\nexec ${quote(process.execPath)} ${quote(join(cli, name + ".js"))} "$@"\n`;
}

const registration =
  JSON.stringify(
    {
      name: hostName,
      description: "cptr Kindle local notebook reader",
      path: host,
      type: "stdio",
      allowed_origins: [`chrome-extension://${id}/`],
    },
    null,
    2,
  ) + "\n";
const files = new Map([
  [bin, launcher("main")],
  [host, launcher("host")],
  [manifest, registration],
]);
// A user may already have a cptr command or a different Chrome integration.
// Check every target before replacing any file. Never follow an existing
// symlink into another directory or include a malformed manifest in errors.
function preflight(path: string) {
  const home = resolve(homedir());
  for (let dir = dirname(resolve(path)); dir !== home; dir = dirname(dir)) {
    if (dir === dirname(dir))
      throw new Error("Expected a setup path inside the home directory.");
    const parent = lstatSync(dir, { throwIfNoEntry: false });
    if (parent && !parent.isDirectory())
      throw new Error(`Expected a directory at ${dir}`);
  }
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isFile() && info.uid === process.getuid?.()) {
    const current = readFileSync(path, "utf8");
    if (path !== manifest) {
      if (current.startsWith("#!/bin/sh\n" + marker + "\n")) return current;
    } else {
      try {
        const registration = JSON.parse(current);
        if (
          registration?.path === host &&
          registration.name === hostName &&
          registration.type === "stdio"
        )
          return current;
      } catch {
        // Do not expose file contents in JSON parser errors.
      }
    }
  }
  throw new Error(`Won't replace an existing file at ${path}`);
}

const originals = new Map(
  [...files.keys()].map((path) => [path, preflight(path)]),
);
mkdirSync(local, { recursive: true, mode: 0o700 });
assertPrivateDirectory();
for (const [path, data] of files) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp-" + randomUUID();
  writeFileSync(tmp, data, {
    mode: path === manifest ? 0o600 : 0o700,
    flag: "wx",
  });
  try {
    const original = originals.get(path);
    if (original === undefined) {
      // Linking a staged file fails if anyone has since taken the name.
      linkSync(tmp, path);
    } else {
      if (preflight(path) !== original)
        throw new Error(`Changed during setup: ${path}`);
      renameSync(tmp, path);
    }
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}
console.log(
  `Installed ${bin}\nLoad or reload ${dist} in your Kindle Chrome profile (id ${id}).`,
);
