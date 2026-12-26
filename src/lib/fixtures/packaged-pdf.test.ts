// Run separately with npm run test:package. Test the files Raycast ships,
// outside this repo so resolution cannot fall back to development packages.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { textPDF } from "./text-pdf";

test("Raycast ships one working shared PDF engine", async (t) => {
  const output = mkdtempSync(join(tmpdir(), "cptr-ray-"));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  execFileSync(
    resolve("node_modules/.bin/ray"),
    ["build", "-e", "dist", "-o", output],
    { stdio: "inherit" },
  );

  // A duplicated engine previously inflated each entry point to 2–4 MB.
  for (const command of [
    "capture-pdf",
    "capture-web",
    "capture-selection",
    "reprocess-captures",
  ]) {
    const bytes = statSync(join(output, command + ".js")).size;
    assert.ok(
      bytes < 512 * 1024,
      command + " unexpectedly contains a PDF engine",
    );
  }
  const packaged = createRequire(join(output, "capture-pdf.js"));
  const converter = packaged.resolve("@opendocsg/pdf2md");
  assert.equal(
    createRequire(converter).resolve("unpdf"),
    packaged.resolve("unpdf"),
  );
  const { getDocumentProxy, extractText } = packaged(
    "unpdf",
  ) as typeof import("unpdf");
  const markdown = packaged(
    "@opendocsg/pdf2md",
  ) as typeof import("@opendocsg/pdf2md").default;

  const bytes = textPDF("Bundled document", [
    "A test paragraph set in a smaller font than the title.",
    "A second line establishes the body font.",
    "The reader must preserve this last line.",
  ]);
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    const result = await extractText(pdf, { mergePages: true });
    assert.match(result.text, /Bundled document/);
    assert.match(result.text, /preserve this last line/);
  } finally {
    await pdf.loadingTask.destroy();
  }
  const md = await markdown(new Uint8Array(bytes));
  assert.match(md, /^# Bundled document/m);
  assert.match(md, /preserve this last line/);
});
