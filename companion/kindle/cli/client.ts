import { lstatSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { PageRequest, ImportPage } from "../src/notebook.js";
import { assertPrivateDirectory, socketPath } from "./paths.js";
import { validPage } from "./protocol.js";

const offline =
  "Kindle reader disconnected. Open your signed-in Chrome profile and click the cptr Kindle extension. If needed, run npm run setup from companion/kindle and reload the extension.";

export function notebook(path = socketPath) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) throw new Error(offline);
  assertPrivateDirectory(dirname(path));
  if (!info.isSocket() || info.uid !== process.getuid?.())
    throw new Error("Unexpected file at the cptr socket path.");
  const socket = createConnection(path);
  const lines = createInterface({ input: socket });
  const replies = lines[Symbol.asyncIterator]();
  socket.on("error", () => socket.destroy());
  socket.on("close", () => lines.close());
  return {
    async read(request: PageRequest): Promise<ImportPage> {
      const timeout = setTimeout(() => socket.destroy(), 45000);
      let line;
      try {
        if (socket.destroyed) throw new Error();
        socket.write(JSON.stringify(request) + "\n");
        line = await replies.next();
        if (line.done) throw new Error();
      } catch {
        throw new Error(offline);
      } finally {
        clearTimeout(timeout);
      }
      let response;
      try {
        response = JSON.parse(line.value);
      } catch {
        throw new Error("Invalid Kindle reader response.");
      }
      if (typeof response?.error === "string") throw new Error(response.error);
      if (!validPage(response?.page, request.kind))
        throw new Error("Unexpected Kindle reader response.");
      return response.page;
    },
    close() {
      lines.close();
      socket.destroy();
    },
  };
}
