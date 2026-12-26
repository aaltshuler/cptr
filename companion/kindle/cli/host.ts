// Chrome launches this helper. It relays a single local importer at a time.
// It has no HTTP listener and accepts neither shell commands nor file paths.
import { once } from "node:events";
import { createConnection, createServer, type Socket } from "node:net";
import { lstatSync, unlinkSync } from "node:fs";
import { control } from "./controls.js";
import {
  decodeFrames,
  encodeFrame,
  maxRequest,
  parseRequest,
} from "./protocol.js";
import { assertPrivateDirectory, socketPath } from "./paths.js";

process.umask(0o077);
let active: Socket | undefined;
let serial = 0;
let pending: number | undefined;
const server = createServer((socket) => {
  socket.on("error", () => socket.destroy());
  if (active) {
    socket.end(
      JSON.stringify({ error: "Another Kindle import is running." }) + "\n",
    );
    return;
  }
  active = socket;
  // An abandoned or malformed client must not hold the import lock forever.
  socket.setTimeout(90000, () => socket.destroy());
  socket.on("close", () => {
    if (active === socket) {
      active = undefined;
      pending = undefined;
    }
  });
  let chunks: Buffer[] = [];
  let length = 0;
  socket.on("data", (chunk: Buffer) => {
    length += chunk.length;
    if (active !== socket || pending !== undefined || length > maxRequest)
      return socket.destroy();
    chunks.push(chunk);
    const end = chunk.indexOf(10);
    if (end < 0) return;
    // The CLI waits for each response before requesting the next page.
    if (end !== chunk.length - 1) return socket.destroy();
    try {
      const request = parseRequest(Buffer.concat(chunks, length));
      chunks = [];
      length = 0;
      pending = ++serial;
      process.stdout.write(encodeFrame({ seq: pending, request }));
    } catch {
      socket.destroy();
    }
  });
});

async function clearStaleSocket() {
  const stale = lstatSync(socketPath, { throwIfNoEntry: false });
  if (!stale) return;
  if (!stale.isSocket() || stale.uid !== process.getuid?.())
    throw new Error("Unexpected file at the cptr socket path.");
  const probe = createConnection(socketPath);
  try {
    await once(probe, "connect");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    if (code !== "ECONNREFUSED") throw error;
    // Only clear the exact socket that failed. Another profile might be
    // starting at the same time.
    const current = lstatSync(socketPath, { throwIfNoEntry: false });
    if (
      current?.isSocket() &&
      current.ino === stale.ino &&
      current.dev === stale.dev
    )
      unlinkSync(socketPath);
    return;
  } finally {
    probe.destroy();
  }
  throw new Error("Another profile is connected.");
}

async function listen() {
  assertPrivateDirectory();
  await clearStaleSocket();
  server.listen(socketPath);
  await once(server, "listening");
  process.stdout.write(encodeFrame({ ready: true }));
  for await (const message of decodeFrames(process.stdin)) {
    // Only Chrome can issue controls. Reject mixed frames so a control can
    // never settle a pending page request, even when both IDs coincide.
    if (message?.controlId !== undefined || message?.command !== undefined) {
      const { controlId } = message;
      if (!Number.isSafeInteger(controlId) || controlId <= 0) continue;
      const result =
        Object.keys(message).length === 2
          ? control(message.command, !!active)
          : { error: "Invalid Kindle control." };
      process.stdout.write(encodeFrame({ controlId, result }));
      continue;
    }
    // Ignore late replies for clients that closed during a read.
    if (!active || pending === undefined || pending !== message?.seq) continue;
    pending = undefined;
    active.write(JSON.stringify(message.reply) + "\n");
  }
}

function close() {
  active?.destroy();
  server.close();
  process.stdin.destroy();
}
process.stdout.on("error", close);
listen()
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(close);
