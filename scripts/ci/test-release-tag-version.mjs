// Release tags must match the source version (Cargo.toml and the other places
// check-consistency.ps1 keeps in sync). release.yml calls the script with -Tag,
// so a tag pushed onto a commit whose version was not bumped stops before any
// asset or npm package is published under the wrong version.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repoRoot, "scripts", "ci", "check-consistency.ps1");
const cargoToml = fs.readFileSync(path.join(repoRoot, "apps", "desktop", "src-tauri", "Cargo.toml"), "utf8");
const versionMatch = /^\s*\[package\][\s\S]*?^\s*version\s*=\s*"(\d+)\.(\d+)\.(\d+)"/m.exec(cargoToml);
assert.ok(versionMatch, "could not read the [package] version from Cargo.toml");
const [major, minor, patch] = versionMatch.slice(1).map(Number);
const version = `${major}.${minor}.${patch}`;

function runWithTag(tag) {
  const result = spawnSync(
    "pwsh",
    ["-NoProfile", "-NonInteractive", "-File", script, "-Tag", tag],
    { cwd: repoRoot, encoding: "utf8", timeout: 120000 }
  );
  assert.equal(result.error, undefined, `failed to start pwsh: ${result.error}`);
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

const matching = runWithTag(`v${version}`);
assert.equal(matching.status, 0, `tag v${version} should pass:\n${matching.output}`);
assert.match(matching.output, new RegExp(`OK\\s+release tag v${version.replace(/\./g, "\\.")} matches`));

const bumped = `v${major}.${minor}.${patch + 1}`;
const mismatched = runWithTag(bumped);
assert.equal(mismatched.status, 1, `tag ${bumped} should fail:\n${mismatched.output}`);
assert.match(mismatched.output, /FAIL release tag/);

// A trailing newline must not slip through (.NET's $ matches before a final \n).
for (const malformed of [version, `v${version}-rc.1`, `v${major}.${minor}`, `v${version}\n`]) {
  const result = runWithTag(malformed);
  assert.equal(result.status, 1, `tag ${malformed} should fail:\n${result.output}`);
  assert.match(result.output, /FAIL release tag/);
}

console.log(`OK release tag version gate (source version ${version})`);
