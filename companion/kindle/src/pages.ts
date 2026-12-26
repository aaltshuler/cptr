import {
  notebookURL,
  ProbeError,
  type Page,
  type ImportPage,
  type PageRequest,
} from "./notebook.js";

export async function* pages<P extends Page | ImportPage>(
  read: (request: PageRequest) => Promise<P>,
  start: PageRequest,
) {
  let request = start;
  const cursors = new Set<string>();
  if (start.token) cursors.add(notebookURL(start).searchParams.get("token")!);
  for (;;) {
    const page = await read(request);
    if (page.kind !== start.kind)
      throw new ProbeError("Unexpected notebook response.");
    if (page.next === null || page.next === "") {
      yield page;
      return;
    }
    if (typeof page.next !== "string")
      throw new ProbeError("Invalid pagination data.");
    request =
      start.kind === "book" && page.kind === "book"
        ? { ...start, token: page.next, limit: page.limit }
        : { ...start, token: page.next };
    // Amazon can alternate between raw and already escaped cursors. Compare
    // the token sent to the notebook rather than its spelling in the HTML.
    const cursor = notebookURL(request).searchParams.get("token")!;
    if (cursors.has(cursor))
      throw new ProbeError("A page repeated. Check incomplete.");
    cursors.add(cursor);
    yield page;
  }
}
