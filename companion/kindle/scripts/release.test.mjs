import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { parseHTML } from "linkedom";

const read = (name) => readFileSync(join("dist", name), "utf8");
const manifest = JSON.parse(read("manifest.json"));

test("MV3 requests only the notebook host and the two required Chrome APIs", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(
    manifest.version,
    JSON.parse(readFileSync("package.json", "utf8")).version,
  );
  assert.equal(manifest.minimum_chrome_version, "116");
  assert.deepEqual(manifest.permissions.slice().sort(), [
    "nativeMessaging",
    "offscreen",
  ]);
  assert.deepEqual(manifest.host_permissions, ["https://read.amazon.com/*"]);
  for (const key of [
    "optional_permissions",
    "optional_host_permissions",
    "content_scripts",
    "externally_connectable",
    "web_accessible_resources",
    "key",
    "update_url",
  ])
    assert.ok(!(key in manifest), key);
  assert.deepEqual(manifest.background, {
    service_worker: "worker.js",
    type: "module",
  });
  assert.deepEqual(manifest.options_ui, {
    page: "options.html",
    open_in_tab: true,
  });
  assert.ok(manifest.description.length <= 132);
  const policy = manifest.content_security_policy.extension_pages
    .split(";")
    .map((line) => line.trim());
  for (const rule of [
    "default-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "connect-src https://read.amazon.com/notebook",
  ])
    assert.ok(policy.includes(rule), rule);
  assert.doesNotMatch(policy.join(";"), /unsafe-|data:|\*/);
});

test("Chrome receives transparent PNGs in each declared size, rendered from the SVG", () => {
  assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
  assert.deepEqual(Object.keys(manifest.action.default_icon), [
    "16",
    "24",
    "32",
  ]);
  for (const map of [manifest.icons, manifest.action.default_icon]) {
    for (const [width, name] of Object.entries(map)) {
      assert.equal(name, `icons/${width}.png`);
      const data = readFileSync(join("dist", name));
      assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(data.readUInt32BE(16), Number(width));
      assert.equal(data.readUInt32BE(20), Number(width));
      assert.equal(data[25], 6);
    }
  }
});

test("extension package contains only reachable browser assets, without helper code, fixtures or inline scripts", () => {
  const shipped = new Set([
    "manifest.json",
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ]);
  for (const name of [manifest.options_ui.page, "offscreen.html"]) {
    shipped.add(name);
    const { document } = parseHTML(read(name));
    assert.equal(document.querySelectorAll("script").length, 1);
    assert.equal(
      document.querySelectorAll("script[type=module][src]").length,
      1,
    );
    for (const node of document.querySelectorAll("*")) {
      for (const attr of node.getAttributeNames())
        assert.doesNotMatch(attr, /^(?:on|style$)/i);
    }
    for (const tag of document.querySelectorAll("[src],link[href]")) {
      const asset = tag.getAttribute("src") ?? tag.getAttribute("href");
      assert.match(asset, /^(?:icons\/)?[\w.-]+$/);
      shipped.add(asset);
    }
  }
  for (const asset of shipped) {
    if (!asset.endsWith(".js")) continue;
    const source = read(asset);
    assert.doesNotMatch(
      source,
      /\beval\(|new Function\(|\binnerHTML\s*=|\bnode:|showDirectoryPicker/,
    );
    for (const [, path] of source.matchAll(/\bfrom\s+"([^"]+)"/g)) {
      assert.match(path, /^\.\/[\w.-]+\.js$/);
      shipped.add(path.slice(2));
    }
  }
  const files = readdirSync("dist", { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice("dist/".length));
  assert.deepEqual(files.sort(), [...shipped].sort());
});
