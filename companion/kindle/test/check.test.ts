import assert from "node:assert/strict";
import { test } from "node:test";
import { check, countHighlights, type Read } from "../src/check.js";
import {
  ProbeError,
  type Book,
  type Page,
  type PageRequest,
  type Row,
} from "../src/notebook.js";

const books: Book[] = Array.from({ length: 6 }, (_, i) => ({
  asin: "B00000000" + i,
  title: true,
  author: true,
  date: "day",
}));
const shelf = (entries: Book[], next = ""): Page => ({
  kind: "library",
  books: entries,
  next,
});
const row: Row = {
  id: "",
  highlight: true,
  note: false,
  location: true,
  color: true,
  page: false,
};
const detail = {
  kind: "book",
  rows: [row],
  expected: 1,
  limit: "",
  next: "",
  limitWarning: false,
} as const satisfies Page;

function sequence(...pages: Page[]): Read {
  return async () => {
    const page = pages.shift();
    assert.ok(page, "unexpected extra request");
    return page;
  };
}

test("counts readable highlights once across pages, even with a publisher warning", async () => {
  const { asin } = books[0];
  const read = sequence(
    {
      ...detail,
      rows: [
        { ...row, id: "first" },
        { ...row, note: true, highlight: false },
      ],
      next: "more",
      limit: "state",
      expected: null,
    },
    {
      ...detail,
      rows: [
        { ...row, id: "second", note: true },
        { ...row, highlight: false },
      ],
      expected: 2,
      next: null,
      limitWarning: true,
    },
  );
  const requests: PageRequest[] = [];
  const count = await countHighlights(async (request) => {
    requests.push(request);
    return read(request);
  }, asin);
  assert.equal(count, 2);
  assert.deepEqual(requests, [
    { kind: "book", asin },
    { kind: "book", asin, token: "more", limit: "state" },
  ]);
});

test("an explicit empty book or a complete notes-only book has zero highlights", async () => {
  const { asin } = books[0];
  const empty = { ...detail, rows: [], expected: 0, next: null };
  const notes = {
    ...detail,
    rows: [{ ...row, highlight: false, note: true }],
    expected: null,
  };
  assert.equal(await countHighlights(sequence(empty), asin), 0);
  assert.equal(await countHighlights(sequence(notes), asin), 0);
});

test("incomplete or inconsistent books never return a partial highlight count", async () => {
  const page = { ...detail, expected: null };
  const first = { ...page, next: "more" };
  const rows = [{ ...row, id: "duplicate" }];
  const cases: [RegExp, ...Page[]][] = [
    [/verify the end/i, { ...page, next: null }],
    [/verify the end/i, { ...page, rows: [] }],
    [/duplicate annotation/i, { ...first, rows }, { ...page, rows }],
    [/page repeated/i, first, first],
    [/conflicting/i, { ...first, expected: 1 }, { ...page, expected: 2 }],
    [/total differs/i, { ...page, expected: 2, limitWarning: true }],
  ];
  for (const [message, ...pages] of cases) {
    await assert.rejects(
      countHighlights(sequence(...pages), books[0].asin),
      (error) => {
        assert.ok(error instanceof ProbeError);
        assert.match(error.message, message);
        return true;
      },
    );
  }
});

test("later pages can supply a missing total but cannot contradict one", async () => {
  const first = { ...detail, next: "next", expected: null };
  const last = { ...detail, expected: 2 };
  const report = await check("full", sequence(shelf([books[0]]), first, last));
  assert.equal(report.countsChecked, 1);
  assert.equal(report.mismatches, 0);
  await assert.rejects(
    check("full", sequence(shelf([books[0]]), { ...first, expected: 1 }, last)),
    /conflicting/i,
  );
});

test("pagination passes on both cursors and counts each book and annotation once", async () => {
  const first = {
    ...detail,
    next: "private-book-token",
    limit: "private-limit",
    rows: [{ ...row, id: "private-id-1" }],
  };
  const last = {
    ...detail,
    expected: null,
    limitWarning: true,
    rows: [{ ...row, id: "private-id-2", note: true, highlight: false }],
  };
  const read = sequence(
    shelf([books[0]], "private-shelf-token"),
    shelf([books[0], { ...books[1], author: false, date: "missing" }]),
    first,
    last,
    first,
    last,
    detail,
  );
  const requests: PageRequest[] = [];
  const report = await check(
    "full",
    async (request) => {
      requests.push(request);
      return read(request);
    },
    (progress) => assert.doesNotMatch(JSON.stringify(progress), /private|B000/),
  );
  assert.deepEqual(requests[1], {
    kind: "library",
    token: "private-shelf-token",
  });
  assert.deepEqual(requests[3], {
    kind: "book",
    asin: books[0].asin,
    token: first.next,
    limit: first.limit,
  });
  assert.deepEqual(report, {
    requests: 7,
    libraryPages: 2,
    firstPage: 1,
    books: 2,
    titles: 2,
    authors: 1,
    dates: { day: 1, time: 0, other: 0, missing: 1 },
    selected: 2,
    checked: 2,
    unverifiedLibraryEnd: false,
    unverifiedBookEnds: 0,
    multiPage: 1,
    rows: 3,
    highlights: 2,
    notes: 1,
    ids: 2,
    locations: 3,
    colors: 3,
    pages: 0,
    limitWarnings: 1,
    countsChecked: 2,
    mismatches: 0,
    repeatedIds: "Matched across two reads",
  });
});

test("missing markers need independent counts to verify the end of a list or book", async () => {
  const list = { ...shelf(books.slice(0, 3)), next: null };
  const unverified = { ...detail, expected: null, next: null };
  for (const expectedBooks of [undefined, 3]) {
    const report = await check(
      "full",
      sequence(
        list,
        unverified,
        { ...detail, next: null },
        { ...detail, expected: null },
      ),
      undefined,
      expectedBooks,
    );
    assert.equal(report.unverifiedLibraryEnd, expectedBooks === undefined);
    assert.equal(report.unverifiedBookEnds, 1);
    assert.equal(report.countsChecked, 1);
  }
});

test("sample checks both ends of a large shelf and full mode reads every book", async () => {
  for (const scope of ["sample", "full"] as const) {
    const seen: string[] = [];
    const report = await check(scope, async (request) => {
      if (request.kind === "library") return shelf(books);
      seen.push(request.asin);
      return detail;
    });
    const expected =
      scope === "sample" ? [...books.slice(0, 4), books[5]] : books;
    assert.deepEqual(
      seen,
      expected.map((book) => book.asin),
    );
    assert.equal(report.repeatedIds, "Not checked");
  }
});

test("a short library without a cursor fails before any book request", async () => {
  await assert.rejects(
    check("sample", sequence(shelf(books.slice(0, 2))), undefined, 6),
    /library count differs/i,
  );
});

test("a terminal cursor after a page of books counts only as a request", async () => {
  const result = await check(
    "sample",
    sequence(shelf([books[0]], "more"), shelf([]), detail),
    undefined,
    1,
  );
  assert.equal(result.books, 1);
  assert.equal(result.requests, 3);
  assert.equal(result.libraryPages, 1);
  assert.equal(result.checked, 1);
});

test("missing totals are unverified, mismatches and changed ids surface separately", async () => {
  const report = await check(
    "sample",
    sequence(
      shelf(books.slice(0, 2)),
      { ...detail, expected: null },
      { ...detail, expected: 2, rows: [{ ...row, id: "a" }] },
      { ...detail, expected: 2, rows: [{ ...row, id: "b" }] },
    ),
  );
  assert.equal(report.countsChecked, 1);
  assert.equal(report.mismatches, 1);
  assert.equal(report.repeatedIds, "Changed between reads");
});

test("repeated cursors, stalled library pages and duplicate row ids fail closed", async () => {
  const first = shelf([books[0]], "more");
  await assert.rejects(
    check("full", sequence(first, shelf([books[1]], "more"))),
    /page repeated/i,
  );
  await assert.rejects(
    check("full", sequence(first, shelf([books[0]]))),
    /no new books/i,
  );
  const rows = [{ ...row, id: "same" }];
  await assert.rejects(
    check(
      "full",
      sequence(
        shelf([books[0]]),
        { ...detail, rows, next: "more" },
        { ...detail, rows },
      ),
    ),
    /duplicate annotation/i,
  );
});
