import { test } from "node:test";
import assert from "node:assert/strict";
import { coverUrl, parseCoverId } from "../src/covers.js";

const directory = "https://m.media-amazon.com/images/I/";
const thumbnail = "81Test+-cLL._SY160.jpg";

test("accept only Kindle thumbnails and rebuild their URLs from the image ID", () => {
  const src = directory + thumbnail;
  assert.equal(parseCoverId(src), "81Test+-cLL");
  assert.equal(parseCoverId(src.replace("+", "%2B")), "81Test+-cLL");
  assert.equal(coverUrl("81Test+-cLL"), src);
  for (const value of [
    null,
    "",
    src.replace("https:", "http:"),
    src.replace(".com/", ".com.example.org/"),
    src.replace(".com/", ".com@example.org/"),
    src.replace("/I/", "/other/"),
    src + "?id=other",
    src + "#other",
    src.replace(".jpg", ".svg"),
    src.replace("._SY160", ""),
  ])
    assert.equal(parseCoverId(value), undefined);
  for (const id of ["../cover", "a%2Fpath", "abc?123", "x".repeat(41), src]) {
    assert.equal(parseCoverId(directory + id + "._SY160.jpg"), undefined);
    assert.equal(coverUrl(id), undefined);
  }
  assert.equal(coverUrl(), undefined);
});
