import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { after, before, test } from "node:test";

// Exercise the compiled installer in a checkout with spaces and quotes.
// Neither the real installation nor the developer's dist is used.
const root = mkdtempSync("/tmp/cptr-setup-");
const checkout = join(root, "Reader's files");
const setup = join(checkout, "cli/dist/cli/setup.js");
const dist = join(checkout, "dist");

before(() => {
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(checkout, "package.json"), '{"type":"module"}');
  execFileSync(process.execPath, [
    "node_modules/typescript/bin/tsc",
    "--project",
    "tsconfig.cli.json",
    "--outDir",
    join(checkout, "cli/dist"),
  ]);
});
after(() => rmSync(root, { recursive: true, force: true }));

function fixture() {
  const home = mkdtempSync(join(root, "home-"));
  const env = { ...process.env, HOME: home };
  const bin = join(home, ".local/bin/cptr");
  const host = join(home, ".local/share/cptr/kindle/native");
  const registration = join(
    home,
    "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.cptr.kindle.json",
  );
  const run = () =>
    spawnSync(process.execPath, [setup], {
      env,
      encoding: "utf8",
      timeout: 5000,
    });
  return { home, env, bin, host, registration, run };
}

test("the installer supports quoted paths, limits Chrome access to the unpacked extension and reruns safely", () => {
  const { env, bin, host, registration, run } = fixture();
  for (let i = 0; i < 2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(registration, "utf8"));
    const id = [
      ...createHash("sha256")
        .update(realpathSync(dist))
        .digest()
        .subarray(0, 16),
    ]
      .map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
      .join("");
    assert.equal(manifest.name, "com.cptr.kindle");
    assert.equal(manifest.path, host);
    assert.equal(manifest.type, "stdio");
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${id}/`]);
    for (const file of [bin, host, dirname(host), registration]) {
      assert.equal(
        statSync(file).mode & 0o777,
        file === registration ? 0o600 : 0o700,
      );
    }
    assert.match(
      execFileSync(bin, ["--help"], { env, encoding: "utf8" }),
      /cptr kindle/,
    );
  }
});

test("a pre-existing foreign launcher or malformed Chrome registration prevents all installation writes", () => {
  for (const file of ["bin", "host", "registration"] as const) {
    const targets = fixture();
    const path = targets[file];
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, "Original contents");
    const result = targets.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Won't replace/);
    assert.doesNotMatch(result.stderr, /Original contents/);
    assert.equal(readFileSync(path, "utf8"), "Original contents");
    for (const check of [targets.bin, targets.host, targets.registration])
      if (check !== path) assert.equal(existsSync(check), false);
  }
});

test("the installer never follows symlink targets or changes permissions on a pre-existing public directory", () => {
  for (const kind of ["file", "parent", "public"]) {
    const { home, bin, host, registration, run } = fixture();
    const other = join(home, "unrelated");
    mkdirSync(other);
    if (kind === "public") {
      mkdirSync(dirname(host), { recursive: true });
      chmodSync(dirname(host), 0o755);
    } else {
      const path = kind === "file" ? bin : dirname(host);
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(other, path);
    }
    const result = run();
    assert.notEqual(result.status, 0);
    assert.deepEqual(readdirSync(other), []);
    if (kind === "public")
      assert.equal(statSync(dirname(host)).mode & 0o777, 0o755);
    assert.equal(existsSync(registration), false);
  }
});
