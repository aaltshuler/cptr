import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const hostName = "com.cptr.kindle";
export const local = join(homedir(), ".local", "share", "cptr", "kindle");
export const socketPath = join(local, "notebook.sock");
export const bin = join(homedir(), ".local", "bin", "cptr");
export const host = join(local, "native");
export const manifest = join(
  homedir(),
  "Library",
  "Application Support",
  "Google",
  "Chrome",
  "NativeMessagingHosts",
  hostName + ".json",
);

export function assertPrivateDirectory(dir = local) {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (
    !info?.isDirectory() ||
    info.mode & 0o077 ||
    info.uid !== process.getuid?.()
  )
    throw new Error(
      "The Kindle reader needs a private directory. Run npm run setup from companion/kindle.",
    );
}
