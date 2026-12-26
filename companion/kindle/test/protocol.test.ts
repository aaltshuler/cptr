import assert from "node:assert/strict";
import { test } from "node:test";
import { validPage } from "../cli/protocol.js";
import type { ImportPage } from "../src/notebook.js";

test("library replies accept only optional, normalized calendar days", () => {
  const valid = (fields: Record<string, unknown>) =>
    validPage(
      {
        kind: "library",
        next: "",
        books: [
          { asin: "B000000001", title: "Book", author: "Writer", ...fields },
        ],
      } as ImportPage,
      "library",
    );
  assert.equal(valid({}), true);
  assert.equal(valid({ annotatedDay: "2024-02-29" }), true);
  for (const annotatedDay of [
    null,
    true,
    20261225,
    {},
    ["2026-12-25"],
    "",
    "December 25, 2026",
    "2026-12-25 ",
    "2026-02-29",
    "2026-04-31",
    "2026-01-01T00:00:00Z",
  ])
    assert.equal(valid({ annotatedDay }), false, JSON.stringify(annotatedDay));
});
