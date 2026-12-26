import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { assertPrivateDirectory, local } from "./paths.js";

const home = homedir();

function checkPath(file: string) {
  const folder = dirname(file);
  // As in setup, do not traverse links between the home and the host folder.
  if (folder === local) {
    for (let dir = dirname(local); dir !== home; dir = dirname(dir)) {
      if (
        dir === dirname(dir) ||
        !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
      )
        throw new Error(
          "Check the Kindle helper directory. Run npm run setup from companion/kindle.",
        );
    }
  }
  assertPrivateDirectory(folder);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (
    info &&
    (!info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077 ||
      info.nlink !== 1)
  )
    throw new Error(
      `Expected a private ${basename(file)} file owned by this user.`,
    );
  return info;
}

/** Only a missing file returns undefined. The caller decides whether a
 * damaged file is a harmless cache miss or must stop the import. */
export function readPrivateJSON(file: string, maxBytes: number): unknown {
  const info = checkPath(file);
  if (!info) return undefined;
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const current = fstatSync(fd);
    if (
      current.ino !== info.ino ||
      current.dev !== info.dev ||
      current.size > maxBytes
    )
      throw new Error(`Invalid Kindle ${basename(file)}.`);
    try {
      return JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      // JSON parser errors can include the private contents of the file.
      throw new Error(`Invalid Kindle ${basename(file)}.`);
    }
  } finally {
    closeSync(fd);
  }
}

export function writePrivateJSON(file: string, data: unknown): void {
  checkPath(file);
  const temp = file + ".tmp-" + randomUUID();
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(data) + "\n");
    fsyncSync(fd);
    renameSync(temp, file);
  } finally {
    closeSync(fd);
    rmSync(temp, { force: true });
  }
}
