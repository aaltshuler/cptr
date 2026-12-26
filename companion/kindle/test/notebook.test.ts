import assert from "node:assert/strict";
import { test } from "node:test";
import { DOMParser, parseHTML } from "linkedom";
import {
  notebookURL,
  parseImportPage,
  parsePage,
  parsePickerPage,
} from "../src/notebook.js";
import { pages } from "../src/pages.js";

const library = { kind: "library" } as const;
const book = { kind: "book", asin: "B000000001" } as const;

function documentFor(body: string) {
  return parseHTML(`<!doctype html><html><body>${body}</body></html>`).document;
}

test("the library reports field coverage without returning titles or authors", () => {
  const doc = documentFor(`
    <div class="kp-notebook-library-each-book" id="B000000001">
      <img src="https://m.media-amazon.com/images/I/81TestABcLL._SY160.jpg">
      <h2 class="kp-notebook-searchable">Private title</h2>
      <p class="kp-notebook-searchable">By: Private author</p>
      <input id="kp-notebook-annotated-date-B000000001" value="2026-12-19">
    </div>
    <div class="kp-notebook-library-each-book" id="B000000002">
      <h2 class="kp-notebook-searchable">Private second title</h2>
    </div>
    <input class="kp-notebook-library-next-page-start" value="x%2By%2Fz%3D">
  `);
  const page = parsePage(doc, library);
  assert.equal(page.kind, "library");
  assert.deepEqual(
    page.books.map(({ asin, title, author, date }) => [
      asin,
      title,
      author,
      date,
    ]),
    [
      ["B000000001", true, true, "day"],
      ["B000000002", true, false, "missing"],
    ],
  );
  assert.equal(page.next, "x%2By%2Fz%3D");
  assert.doesNotMatch(
    JSON.stringify(page),
    /Private|annotatedDay|2026-12-19|coverId|81TestABcLL/,
  );
  assert.deepEqual(parsePickerPage(doc, library), {
    kind: "library",
    next: page.next,
    books: [
      {
        asin: book.asin,
        title: "Private title",
        author: "Private author",
        annotatedDay: "2026-12-19",
        coverId: "81TestABcLL",
      },
      { asin: "B000000002", title: "Private second title", author: "" },
    ],
  });
  assert.deepEqual(parseImportPage(doc, library), {
    kind: "library",
    next: page.next,
    books: [
      {
        asin: book.asin,
        title: "Private title",
        author: "Private author",
        annotatedDay: "2026-12-19",
      },
      { asin: "B000000002", title: "Private second title", author: "" },
    ],
  });
});

test("only valid, entry-scoped cover sources reach the picker", () => {
  const image = "https://m.media-amazon.com/images/I/81TestABcLL._SY160.jpg";
  const doc = documentFor(`
    <base href="https://m.media-amazon.com">
    <img src="${image}">
    <div id="${book.asin}" class="kp-notebook-library-each-book">
      <h2>A title</h2>
      <img src="/images/I/81TestABcLL._SY160.jpg" srcset="${image}">
      <img src="${image}?tracking=private">
      <img src="https://example.org/images/I/81TestABcLL._SY160.jpg">
    </div>
  `);
  assert.deepEqual(parsePickerPage(doc, library).books, [
    { asin: book.asin, title: "A title", author: "" },
  ]);
  assert.throws(() => parsePickerPage(doc, book), /book list/);
  assert.throws(
    () =>
      parsePickerPage(
        documentFor('<form id="ap_signin_form"></form>'),
        library,
      ),
    /Signed out/,
  );
});

function shelfBook(...dates: string[]) {
  const doc = documentFor(`
    <div id="${book.asin}" class="kp-notebook-library-each-book">
      <h2>A title</h2>
      ${dates.map((date, index) => `<input type="hidden" id="kp-notebook-annotated-date-${index}" value="${date}">`).join("")}
    </div>
    <input class="kp-notebook-library-next-page-start">
  `);
  const page = parseImportPage(doc, library);
  assert.equal(page.kind, "library");
  assert.deepEqual(parsePickerPage(doc, library).books, page.books);
  return page.books[0];
}

test("import and picker normalize Kindle calendar days independently of local time", () => {
  for (const [source, expected] of [
    ["Friday, December 25, 2026", "2026-12-25"],
    ["December 25, 2026", "2026-12-25"],
    ["Fri, Dec 25, 2026", "2026-12-25"],
    [" Feb. 29, 2024 ", "2024-02-29"],
    ["Sept. 8, 2026", "2026-09-08"],
    ["JAN 1, 2026", "2026-01-01"],
    ["2026-12-31", "2026-12-31"],
  ])
    assert.equal(shelfBook(source).annotatedDay, expected, source);
});

test("missing, ambiguous or invalid annotation dates are omitted without dropping books", () => {
  const metadata = { asin: book.asin, title: "A title", author: "" };
  assert.deepEqual(shelfBook(), metadata);
  assert.deepEqual(shelfBook("2026-01-01", "2026-01-02"), metadata);
  for (const raw of [
    "",
    "Yesterday",
    "01/02/2026",
    "2026-1-2",
    "2026-00-01",
    "2026-13-01",
    "0000-01-01",
    "2026-02-29",
    "February 29, 2025",
    "April 31, 2026",
    "Saturday, December 25, 2026",
    "Month 25, 2026",
    "December 2026",
    "2026-01-02T00:00:00Z",
    "December 25, 2026 at 3:45 PM",
    "1766620800",
  ])
    assert.deepEqual(shelfBook(raw), metadata, raw);
});

test("search metadata in a hidden shelf still supports title-based imports", () => {
  const doc = documentFor(`
    <div class="kp-notebook-library-each-book aok-hidden" id="B000000001" style="display:none">
      <h2 class="kp-notebook-searchable" aria-hidden="true">A <b>Book</b><script>ignore</script></h2>
      <p>Other label</p>
      <p class="kp-notebook-searchable">By: Some Writer</p>
    </div>
    <input class="kp-notebook-library-next-page-start">
  `);
  assert.deepEqual(parseImportPage(doc, library), {
    kind: "library",
    next: "",
    books: [{ asin: book.asin, title: "A Book", author: "Some Writer" }],
  });
  const broken = documentFor(
    '<div class="kp-notebook-library-each-book" id="B000000001"></div>',
  );
  for (const parse of [parsePage, parseImportPage])
    assert.throws(() => parse(broken, library), /titles missing/);
});

test("library and annotation cursors reach the notebook exactly once encoded", () => {
  assert.equal(
    notebookURL(library).href,
    "https://read.amazon.com/notebook?library=list&token=&",
  );
  const token = "x%2By%2Fz%3D";
  const shelf = notebookURL({ ...library, token });
  assert.equal(shelf.searchParams.get("library"), "list");
  const detail = notebookURL({ ...book, token, limit: "42" });
  assert.equal(detail.searchParams.get("contentLimitState"), "42");
  assert.equal(detail.searchParams.get("asin"), book.asin);
  for (const url of [shelf, detail]) {
    assert.equal(url.origin, "https://read.amazon.com");
    assert.equal(url.pathname, "/notebook");
    assert.deepEqual(url.searchParams.getAll("token"), ["x+y/z="]);
  }
  const raw = "a+b&asin=bad#fragment";
  const url = notebookURL({ ...book, token: raw });
  assert.equal(url.searchParams.get("token"), raw);
  assert.deepEqual(url.searchParams.getAll("asin"), [book.asin]);
  assert.throws(() => notebookURL({ ...book, asin: "../account?token=bad" }));
});

test("only an explicit empty state on the first library page can confirm zero books", () => {
  const empty = documentFor(
    '<div id="kp-notebook-library-empty">No books</div>',
  );
  const page = parsePage(empty, library);
  assert.equal(page.kind, "library");
  assert.deepEqual(page.books, []);
  assert.throws(() => parsePage(empty, { ...library, token: "continue" }));
  const hidden = documentFor(
    '<div id="kp-notebook-library-empty" hidden>No books</div>',
  );
  assert.throws(() => parsePage(hidden, library));
});

test("equivalent cursor encodings cannot loop or reread a resumed page", async () => {
  const next = "x%2By%2Fz%3D";
  for (const start of [library, book]) {
    const page =
      start.kind === "library"
        ? parseImportPage(
            documentFor(`
          <div class="kp-notebook-library-each-book" id="B000000001"><h2>Test</h2></div>
          <input class="kp-notebook-library-next-page-start" value="${next}">
        `),
            start,
          )
        : parseImportPage(
            documentFor(`
          <div class="a-row a-spacing-base"><span id="highlight">Quote</span></div>
          <input class="kp-notebook-annotations-next-page-start" value="${next}">
        `),
            start,
          );
    const request = { ...start, token: "x+y/z=" };
    const resumed = pages(async () => page, request);
    await assert.rejects(resumed.next(), /page repeated/i);
    let calls = 0;
    const listing = pages(
      async () => (++calls === 1 ? page : { ...page, next: request.token }),
      start,
    );
    assert.equal((await listing.next()).done, false);
    await assert.rejects(listing.next(), /page repeated/i);
    assert.equal(calls, 2);
  }
});

test("hidden templates and unrelated labels never prove an empty library or book", () => {
  for (const hidden of [
    "hidden",
    'aria-hidden="true"',
    'class="aok-hidden"',
    'style="display: none !important"',
    'style="color: red; visibility: hidden;"',
  ]) {
    const doc = documentFor(`
      <section ${hidden}>
        <span id="kp-notebook-library-empty">No books</span>
        <span id="kp-notebook-highlights-count">0</span>
      </section>
      <div>0 Highlights | 0 Notes</div>
    `);
    for (const request of [library, book]) {
      assert.throws(() => parsePage(doc, request), /not recognized/);
      assert.throws(() => parseImportPage(doc, request), /not recognized/);
    }
  }
  assert.throws(
    () =>
      parsePage(
        documentFor(
          '<div class="kp-notebook-library-empty"><script>text</script></div>',
        ),
        library,
      ),
    /not recognized/,
  );
});

test("only a continuation can finish with a bare empty library cursor", () => {
  const more = { ...library, token: "more" };
  const marker =
    '<input type="hidden" class="kp-notebook-library-next-page-start" value="">';
  assert.deepEqual(parsePage(documentFor(marker), more), {
    kind: "library",
    books: [],
    next: "",
  });
  assert.throws(
    () => parsePage(documentFor(marker), library),
    /not recognized/,
  );
  assert.throws(() => parsePage(documentFor(""), more), /not recognized/);
  assert.deepEqual(
    parsePage(documentFor(marker.replace('value=""', "")), more),
    { kind: "library", books: [], next: "" },
  );
  assert.deepEqual(
    parseImportPage(documentFor(marker.replace('value=""', "")), more),
    { kind: "library", books: [], next: "" },
  );
  assert.throws(() => parseImportPage(documentFor(""), more), /not recognized/);
  assert.throws(
    () =>
      parsePage(documentFor(marker.replace('value=""', 'value="token"')), more),
    /not recognized/,
  );
  assert.throws(
    () => parsePage(documentFor("<main>private</main>"), more),
    (e: Error) =>
      !e.message.includes("private") && e.message.includes("not recognized"),
  );
});

test("a missing or ambiguous continuation field cannot confirm the last page", () => {
  const row =
    '<div class="a-row a-spacing-base"><span id="highlight">text</span></div>';
  const marker =
    '<input class="kp-notebook-annotations-next-page-start" value="">';
  assert.equal(parsePage(documentFor(row), book).next, null);
  assert.equal(parsePage(documentFor(row + marker), book).next, "");
  assert.equal(
    parsePage(documentFor(row + marker.replace('value=""', "")), book).next,
    "",
  );
  assert.equal(
    parsePage(documentFor(row + marker.replace("input", "div")), book).next,
    null,
  );
  assert.throws(
    () => parsePage(documentFor(row + marker + marker), book),
    /ambiguous/i,
  );
  assert.equal(parseImportPage(documentFor(row), book).next, null);
  assert.throws(
    () => parseImportPage(documentFor(row + marker + marker), book),
    /ambiguous/i,
  );
});

test("repeated field ids stay scoped to the annotation that contains them", () => {
  const doc = documentFor(`
    <input id="kp-notebook-asin" value="${book.asin}">
    <span id="kp-notebook-annotation-count">1,200&nbsp;Highlights | 1&nbsp;Note</span>
    <div id="kp-notebook-annotations">
      <div class="a-row a-spacing-base" id="annotation-1">
        <input id="kp-annotation-location" value="21">
        <span id="annotationHighlightHeader">Yellow highlight | Page: 7</span>
        <span id="highlight" class="kp-notebook-highlight kp-notebook-highlight-yellow">Private passage</span>
        <span id="note">   </span>
      </div>
      <div class="a-row a-spacing-base" id="annotation-2">
        <input id="kp-annotation-location" value="34">
        <span id="highlight">Private second passage</span>
        <span id="note">Private note</span>
      </div>
    </div>
    <input class="kp-notebook-annotations-next-page-start" value="next">
    <input class="kp-notebook-content-limit-state" value="42">
  `);
  const page = parsePage(doc, book);
  assert.equal(page.kind, "book");
  assert.equal(page.expected, 1200);
  assert.equal(page.next, "next");
  assert.equal(page.limit, "42");
  assert.deepEqual(
    page.rows.map(({ id, highlight, note, location, color, page }) => [
      id,
      highlight,
      note,
      location,
      color,
      page,
    ]),
    [
      ["annotation-1", true, false, true, true, true],
      ["annotation-2", true, true, true, false, false],
    ],
  );
  assert.doesNotMatch(JSON.stringify(page), /Private/);
  assert.deepEqual(parseImportPage(doc, book), {
    kind: "book",
    next: "next",
    expected: 1200,
    limit: "42",
    limitWarning: false,
    rows: [
      {
        id: "annotation-1",
        text: "Private passage",
        note: "",
        location: "21",
        color: "yellow",
        page: "7",
      },
      {
        id: "annotation-2",
        text: "Private second passage",
        note: "Private note",
        location: "34",
        color: "",
        page: "",
      },
    ],
  });
});

test("imports preserve multiline text, distinguish notes from unavailable passages and retain publisher warnings", () => {
  const doc = documentFor(`
    <div class="a-alert-content">Unrelated alert</div>
    <div class="a-row a-spacing-base" id="a">
      <span id="annotationHighlightHeader">Blue highlight | Page: 1,234</span>
      <span id="highlight"> First &amp; second<br>third <em>line</em> </span>
      <span id="note">A<br/>B</span>
      <input id="kp-annotation-location" value="4321">
    </div>
    <div class="a-row a-spacing-base" id="b">
      <span id="note">Standalone note</span>
    </div>
    <div class="a-row a-spacing-base" id="c">
      <span id="highlight"><span class="a-alert-content">Publisher export limit</span></span>
      <input id="kp-annotation-location" value="9000">
    </div>
    <input class="kp-notebook-annotations-next-page-start">
  `);
  const page = parseImportPage(doc, book);
  assert.equal(page.kind, "book");
  assert.equal(page.limitWarning, true);
  assert.equal(page.next, "");
  assert.deepEqual(page.rows, [
    {
      id: "a",
      text: "First & second\nthird line",
      note: "A\nB",
      location: "4321",
      color: "blue",
      page: "1234",
    },
    {
      id: "b",
      text: "",
      note: "Standalone note",
      location: "",
      color: "",
      page: "",
    },
    { id: "c", text: "", note: "", location: "9000", color: "", page: "" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(parsePage(doc, book)),
    /Standalone|third line|4321|9000/,
  );
});

test("a response for a different ASIN must never count toward this book", () => {
  const doc = documentFor(`
    <input id="kp-notebook-asin" value="B000000002">
    <span id="kp-notebook-annotation-count">0 Highlights | 0 Notes</span>
    <div id="kp-notebook-annotations"></div>
  `);
  assert.throws(() => parsePage(doc, book), /different book/i);
  assert.throws(() => parseImportPage(doc, book), /different book/i);
  const conflicting = documentFor(`
    <input id="kp-notebook-asin" value="${book.asin}">
    <input id="kp-notebook-annotations-asin" value="B000000002">
    <span id="kp-notebook-highlights-count">0</span>
  `);
  assert.throws(() => parseImportPage(conflicting, book), /different book/i);
});

test("a hidden publisher warning or template cannot replace a visible passage", () => {
  const doc = documentFor(`
    <div class="aok-hidden">
      <div class="a-row a-spacing-base"><span id="highlight">template</span></div>
      <div class="a-alert-content">Publisher limit</div>
    </div>
    <div class="a-alert-content"><span hidden>Export limit</span></div>
    <div class="a-row a-spacing-base" id="a">
      <span id="highlight" class="aok-hidden">hidden</span>
      <span id="highlight">One<br>two<script>hidden</script><style>hidden</style><i style="display:none">hidden</i></span>
      <span id="note" aria-hidden="true">hidden</span>
      <input type="hidden" id="kp-annotation-location" value="17">
    </div>
    <div class="a-row a-spacing-base" id="b">
      <span id="highlight" class="kp-notebook-content-limit">Unavailable</span>
      <input type="hidden" id="kp-annotation-location" value="18">
    </div>
  `);
  const result = parseImportPage(doc, book);
  assert.equal(result.kind, "book");
  assert.equal(result.limitWarning, false);
  assert.deepEqual(
    result.rows.map((r) => [r.text, r.note, r.location]),
    [
      ["One\ntwo", "", "17"],
      ["", "", "18"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /template|hidden|Unavailable/);
});

test("multiple visible passages in one row abort instead of silently choosing the first", () => {
  const doc = documentFor(`
    <div class="a-row a-spacing-base" id="a">
      <span id="highlight">First private quote</span>
      <span id="highlight">Second private quote</span>
    </div>
  `);
  assert.throws(
    () => parseImportPage(doc, book),
    (error: Error) =>
      /ambiguous/i.test(error.message) && !/private/i.test(error.message),
  );
});

test("a partial layout change or conflicting page state stops a mixed annotation page", () => {
  const validRow = `<div class="a-row a-spacing-base"><span id="highlight">Recognized</span></div>`;
  const mixed = documentFor(`
    ${validRow}
    <div class="other"><span id="highlight">Unrecognized</span></div>
    <input class="kp-notebook-annotations-next-page-start">
  `);
  assert.throws(() => parseImportPage(mixed, book), /outside a recognized/i);
  const ambiguous = documentFor(`
    ${validRow}
    <input class="kp-notebook-annotations-next-page-start" value="more">
    <input class="kp-notebook-content-limit-state" value="1">
    <input class="kp-notebook-content-limit-state" value="2">
  `);
  assert.throws(
    () => parseImportPage(ambiguous, book),
    /ambiguous pagination/i,
  );
});

test("annotation totals can span labels and never come from the passage", () => {
  const row =
    '<div class="a-row a-spacing-base"><span id="highlight">321 Highlights | 9 Notes</span></div>';
  const plain = parsePage(documentFor("<div>" + row + "</div>"), book);
  assert.equal(plain.kind, "book");
  assert.equal(plain.expected, null);
  const tagged = parsePage(
    documentFor(
      "<div><span>1</span>&nbsp;Highlight | <span>0</span> Notes</div>" + row,
    ),
    book,
  );
  assert.equal(tagged.kind, "book");
  assert.equal(tagged.expected, 1);
  for (const [label, total] of [
    ["1,200", 1200],
    ["--", null],
  ] as const) {
    const page = parsePage(
      documentFor(
        `<span id="kp-notebook-highlights-count">${label}</span>` + row,
      ),
      book,
    );
    assert.equal(page.kind, "book");
    assert.equal(page.expected, total);
  }
});

test("count comparisons require consistent, well-formed labels outside annotations", () => {
  const row =
    '<div class="a-row a-spacing-base"><span id="highlight"><span id="kp-notebook-highlights-count">27</span></span></div>';
  for (const label of [
    ", Highlights | 1 Note",
    "1,2 Highlights | 0 Notes",
    "1.5 Highlights",
    "Only the first 40 highlights are available",
    "999999999999999999999 Highlights",
  ]) {
    const doc = documentFor(`
      <span hidden id="kp-notebook-highlights-count">99</span>
      <span id="kp-notebook-annotation-count">${label}</span>
      ${row}
    `);
    const result = parseImportPage(doc, book);
    assert.equal(result.kind, "book");
    assert.equal(result.expected, null);
  }
  const conflict = documentFor(`
    <span id="kp-notebook-highlights-count">1</span>
    <span id="kp-notebook-annotation-count">10 Highlights | 0 Notes</span>
    ${row}
  `);
  assert.throws(() => parseImportPage(conflict, book), /conflicting/i);
});

test("a book with zero highlights is distinct from a missing page or an export limit", () => {
  const doc = documentFor(
    '<span id="kp-notebook-annotation-count">0 Highlights | 0 Notes</span>',
  );
  const page = parsePage(doc, book);
  assert.equal(page.kind, "book");
  assert.equal(page.expected, 0);
  assert.equal(page.limitWarning, false);
  assert.throws(() => parsePage(doc, { ...book, token: "continue" }));
  const limited = parsePage(
    documentFor(`
    <div class="a-alert-content">The publisher has set an export limit.</div>
    <div class="a-row a-spacing-base"><span id="note">Private note</span></div>
  `),
    book,
  );
  assert.equal(limited.kind, "book");
  assert.equal(limited.limitWarning, true);
  assert.equal(limited.expected, null);
  assert.equal(limited.rows[0].highlight, false);
  assert.equal(limited.rows[0].note, true);
});

test("unknown markup, sign-in and challenges cannot look like successful empty reads", () => {
  for (const [html, reason] of [
    ["", /not recognized/i],
    ["<main>Private page with new markup</main>", /not recognized/i],
    [
      '<form name="signIn" action="/ap/signin"><input id="ap_email"></form>',
      /signed out/i,
    ],
    [
      '<form action="/errors/validateCaptcha"><input id="captchacharacters"></form>',
      /challenge/i,
    ],
  ] as const) {
    for (const request of [library, book]) {
      assert.throws(() => parsePage(documentFor(html), request), reason);
      assert.throws(() => parseImportPage(documentFor(html), request), reason);
    }
  }
});

test("the offscreen parser discloses passages only on explicit worker imports", async (t) => {
  const id = "synthetic";
  const getURL = (path: string) => `chrome-extension://${id}/${path}`;
  let listener!: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
  const runtime = {
    id,
    getURL,
    onMessage: {
      addListener(fn: typeof listener) {
        listener = fn;
      },
    },
  };
  Object.assign(globalThis, { chrome: { runtime }, DOMParser });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "chrome");
    Reflect.deleteProperty(globalThis, "DOMParser");
  });
  await import("../src/offscreen.js");
  function send(
    mode: unknown,
    sender: chrome.runtime.MessageSender = { url: getURL("worker.js") },
  ) {
    const html =
      '<html><body><div class="a-row a-spacing-base"><span id="highlight">Private passage</span></div></body></html>';
    let result: unknown;
    listener(
      { action: "parse", html, request: book, mode },
      { id, ...sender },
      (response) => {
        result = response;
      },
    );
    return JSON.stringify(result);
  }
  for (const flag of [undefined, false, true, "true", "diagnostic"]) {
    assert.doesNotMatch(send(flag), /Private/);
    assert.match(send(flag), /"highlight":true/);
  }
  for (const mode of ["import", "diagnostic", "picker"]) {
    assert.equal(send(mode, { url: getURL("options.html") }), undefined);
    assert.equal(send(mode, { documentId: "test" }), undefined);
    assert.equal(send(mode, { id: "other" }), undefined);
  }
  let invalid: unknown;
  listener(
    {
      action: "parse",
      request: book,
      mode: "import",
      html: { private: "data" },
    },
    { id },
    (response) => {
      invalid = response;
    },
  );
  assert.deepEqual(invalid, { error: "Expected a notebook HTML response." });
  assert.match(send("picker"), /Expected a book list/);
  assert.match(send("import", {}), /Private passage/);
  assert.match(send("import"), /Private passage/);
});
