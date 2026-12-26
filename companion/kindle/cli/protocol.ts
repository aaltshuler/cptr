import {
  isAnnotatedDay,
  notebookURL,
  type ImportPage,
  type PageRequest,
} from "../src/notebook.js";

// Chrome native messaging uses 32-bit native-endian lengths. macOS runs
// little-endian CPUs. One read from stdin need not be a complete message.
export const maxRequest = 1024 * 1024;
const maxReply = 64 * 1024 * 1024;

export function encodeFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message));
  if (payload.length > maxRequest) throw new Error("Request too large.");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

// Accumulate each byte once. Repeatedly concatenating the entire buffered
// reply makes a large, fragmented notebook page quadratic in size.
export async function* decodeFrames(stream: AsyncIterable<Buffer>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const header = Buffer.alloc(4);
  let payload: Buffer | undefined;
  let offset = 0;
  for await (const chunk of stream) {
    for (let pos = 0; pos < chunk.length;) {
      const target = payload ?? header;
      const bytes = chunk.copy(target, offset, pos);
      pos += bytes;
      offset += bytes;
      if (offset < target.length) continue;
      offset = 0;
      if (!payload) {
        const length = header.readUInt32LE();
        if (!length || length > maxReply)
          throw new Error("Invalid native message length.");
        payload = Buffer.allocUnsafe(length);
      } else {
        const message = JSON.parse(decoder.decode(payload));
        payload = undefined;
        yield message;
      }
    }
  }
  if (offset || payload) throw new Error("Incomplete native message.");
}

export function parseRequest(line: Buffer): PageRequest {
  const request = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(line),
  );
  // Use the same ASIN, token and route checks as the extension. Never pass
  // arbitrary fields (including paths or URLs) across the native boundary.
  notebookURL(request);
  const allowed =
    request.kind === "library"
      ? ["kind", "token"]
      : ["kind", "token", "asin", "limit"];
  if (Object.keys(request).some((key) => !allowed.includes(key)))
    throw new Error("Invalid Kindle request.");
  return request;
}

export function validPage(
  page: ImportPage,
  kind: PageRequest["kind"],
): boolean {
  if (
    !page ||
    page.kind !== kind ||
    (page.next !== null && typeof page.next !== "string")
  )
    return false;
  if (page.kind === "library") {
    return (
      Array.isArray(page.books) &&
      page.books.every(
        (book) =>
          book &&
          typeof book.asin === "string" &&
          /^[A-Z0-9]{10}$/.test(book.asin) &&
          typeof book.title === "string" &&
          typeof book.author === "string" &&
          (book.annotatedDay === undefined ||
            isAnnotatedDay(book.annotatedDay)),
      )
    );
  }
  return (
    typeof page.limit === "string" &&
    typeof page.limitWarning === "boolean" &&
    (page.expected === null ||
      (Number.isSafeInteger(page.expected) && page.expected >= 0)) &&
    Array.isArray(page.rows) &&
    page.rows.every(
      (row) =>
        row &&
        [row.id, row.text, row.note, row.location, row.color, row.page].every(
          (value) => typeof value === "string",
        ),
    )
  );
}
