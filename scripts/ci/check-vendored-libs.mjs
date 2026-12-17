// Keeps the browser libraries vendored in apps/browser/lib/ honest about their versions.
//
// dependabot does not see these files, and their versions are written by hand in
// several places. apps/browser/lib/vendor.json is the source of truth, and this script
// checks that everything else agrees with it (runs on every PR via validate.yml):
//   - every file in apps/browser/lib/ is listed in vendor.json, and every listed file exists
//   - each file's license header names the manifest version
//   - THIRD_PARTY_NOTICES.md has a section per library with the same Version and Project,
//     listing the same files
//   - the About dialog in apps/browser/offline-md-editor-viewer.html shows the same version
//
// With --latest (monthly, vendored-libs-update-check.yml) it also asks the npm registry
// for each package's `latest` dist-tag and fails when a newer version is published.
// Upgrading stays a manual step; this only makes sure a stale copy gets noticed. That
// matters most for DOMPurify, which is the XSS guard of the Markdown preview.
//
// Usage: node scripts/ci/check-vendored-libs.mjs [--latest]
// exit 0 = OK / exit 1 = mismatch, outdated library, or registry query failed

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LIB_DIR = "apps/browser/lib";
const MANIFEST = `${LIB_DIR}/vendor.json`;
const NOTICES = "THIRD_PARTY_NOTICES.md";
const HTML = "apps/browser/offline-md-editor-viewer.html";
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const HEADER_CHARS = 1024;

const args = process.argv.slice(2);
const unknownArgs = args.filter((arg) => arg !== "--latest");
if (unknownArgs.length > 0) {
  console.error(`Unknown argument(s): ${unknownArgs.join(" ")}`);
  console.error("Usage: node scripts/ci/check-vendored-libs.mjs [--latest]");
  process.exit(2);
}
const checkLatest = args.includes("--latest");

const failures = [];
const fail = (message) => failures.push(message);
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function stopOnFailures() {
  if (failures.length === 0) return;
  for (const message of failures) console.error(`FAIL ${message}`);
  console.error(`\n${failures.length} problem(s) with the vendored libraries. ${MANIFEST} is the source of truth.`);
  process.exit(1);
}

// --- Manifest shape -------------------------------------------------------------

const manifest = JSON.parse(read(MANIFEST));
const libraries = Array.isArray(manifest.libraries) ? manifest.libraries : [];
if (libraries.length === 0) fail(`${MANIFEST}: "libraries" is missing or empty`);
for (const lib of libraries) {
  const where = `${MANIFEST}: ${lib.name ?? "(unnamed library)"}`;
  for (const key of ["name", "version", "npm", "repository"]) {
    if (typeof lib[key] !== "string" || lib[key] === "") fail(`${where}: "${key}" must be a non-empty string`);
  }
  if (typeof lib.version === "string" && !VERSION_RE.test(lib.version)) {
    fail(`${where}: version "${lib.version}" is not in X.Y.Z form`);
  }
  if (!Array.isArray(lib.files) || lib.files.length === 0) {
    fail(`${where}: "files" is missing or empty`);
    lib.files = [];
  }
  for (const file of lib.files) {
    if (typeof file.path !== "string" || !file.path.startsWith(`${LIB_DIR}/`)) {
      fail(`${where}: file path must be under ${LIB_DIR}/: ${file.path}`);
    }
    if (typeof file.source !== "string" || file.source === "") {
      fail(`${where}: ${file.path}: "source" must name the file inside the npm package`);
    }
    if (file.headerLabel !== null && (typeof file.headerLabel !== "string" || file.headerLabel === "")) {
      fail(`${where}: ${file.path}: "headerLabel" must be a non-empty string or null`);
    }
  }
}
// Every later check reads these fields, so stop here if they are unusable.
stopOnFailures();

// --- Files in apps/browser/lib/ and their license headers ------------------------

const listed = new Set();
for (const lib of libraries) {
  for (const file of lib.files) {
    if (listed.has(file.path)) fail(`${MANIFEST}: ${file.path} is listed more than once`);
    listed.add(file.path);
  }
}
for (const name of fs.readdirSync(path.join(repoRoot, LIB_DIR))) {
  const filePath = `${LIB_DIR}/${name}`;
  if (filePath !== MANIFEST && !listed.has(filePath)) fail(`${filePath} is vendored but not listed in ${MANIFEST}`);
}

for (const lib of libraries) {
  for (const file of lib.files) {
    const absolute = path.join(repoRoot, file.path);
    if (!fs.existsSync(absolute)) {
      fail(`${file.path} is listed in ${MANIFEST} but does not exist`);
      continue;
    }
    if (file.headerLabel === null) continue;
    const head = fs.readFileSync(absolute, "utf8").slice(0, HEADER_CHARS);
    const match = new RegExp(`${escapeRegExp(file.headerLabel)}\\s+v?(\\d+\\.\\d+\\.\\d+)`).exec(head);
    if (!match) {
      fail(`${file.path}: license header no longer shows "${file.headerLabel} <version>" in its first ${HEADER_CHARS} characters`);
    } else if (match[1] !== lib.version) {
      fail(`${file.path}: license header says ${match[1]}, ${MANIFEST} says ${lib.name} ${lib.version}`);
    }
  }
}

// --- THIRD_PARTY_NOTICES.md ------------------------------------------------------

const sections = new Map();
for (const part of read(NOTICES).split(/^## /m).slice(1)) {
  const [heading, ...body] = part.split(/\r?\n/);
  sections.set(heading.trim(), body.join("\n"));
}
const isSectionOf = (heading, lib) => heading === lib.name || heading.startsWith(`${lib.name} (`);

for (const lib of libraries) {
  const heading = [...sections.keys()].find((candidate) => isSectionOf(candidate, lib));
  if (!heading) {
    fail(`${NOTICES}: no "## ${lib.name}" section`);
    continue;
  }
  const body = sections.get(heading);
  const version = /^- Version:\s*(\S+)\s*$/m.exec(body)?.[1];
  if (version !== lib.version) {
    fail(`${NOTICES} "## ${heading}": Version is ${version ?? "(missing)"}, ${MANIFEST} says ${lib.version}`);
  }
  const project = /^- Project:\s*(\S+)\s*$/m.exec(body)?.[1];
  if (project !== lib.repository) {
    fail(`${NOTICES} "## ${heading}": Project is ${project ?? "(missing)"}, ${MANIFEST} says ${lib.repository}`);
  }
  for (const file of lib.files) {
    if (!body.includes(`\`${file.path}\``)) fail(`${NOTICES} "## ${heading}": does not list \`${file.path}\``);
  }
}
for (const [heading, body] of sections) {
  if (body.includes(`\`${LIB_DIR}/`) && !libraries.some((lib) => isSectionOf(heading, lib))) {
    fail(`${NOTICES} "## ${heading}": refers to ${LIB_DIR}/ but has no entry in ${MANIFEST}`);
  }
}

// --- About dialog in the browser HTML --------------------------------------------

const html = read(HTML);
const shownCounts = new Map();
for (const lib of libraries) {
  const shown = [...html.matchAll(new RegExp(`(?<![\\w.-])${escapeRegExp(lib.name)} v?(\\d+\\.\\d+\\.\\d+)`, "g"))]
    .map((match) => match[1]);
  shownCounts.set(lib.name, shown.length);
  if (shown.length === 0) fail(`${HTML}: the About dialog no longer shows "${lib.name} <version>"`);
  for (const version of new Set(shown)) {
    if (version !== lib.version) fail(`${HTML}: shows ${lib.name} ${version}, ${MANIFEST} says ${lib.version}`);
  }
  const tagged = [...html.matchAll(new RegExp(`${escapeRegExp(lib.repository)}/releases/tag/v?(\\d+\\.\\d+\\.\\d+)`, "g"))]
    .map((match) => match[1]);
  for (const version of new Set(tagged)) {
    if (version !== lib.version) fail(`${HTML}: links to the ${lib.name} ${version} release, ${MANIFEST} says ${lib.version}`);
  }
}

stopOnFailures();
for (const lib of libraries) {
  console.log(
    `OK ${lib.name} ${lib.version}: ${lib.files.length} file(s), ${NOTICES}, About dialog (${shownCounts.get(lib.name)} mention(s))`
  );
}
console.log(`OK ${libraries.length} vendored libraries agree with ${MANIFEST}`);
if (!checkLatest) process.exit(0);

// --- --latest: compare with the npm registry ----------------------------------------

function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

async function latestVersion(pkg) {
  const url = `https://registry.npmjs.org/-/package/${encodeURIComponent(pkg)}/dist-tags`;
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  const tags = await response.json();
  if (typeof tags.latest !== "string" || !VERSION_RE.test(tags.latest)) {
    throw new Error(`unexpected "latest" dist-tag ${JSON.stringify(tags.latest)} from ${url}`);
  }
  return tags.latest;
}

// GitHub Actions annotations put the result on the run's summary page.
const annotate = process.env.GITHUB_ACTIONS === "true";
const escapeAnnotation = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

const outdated = [];
const errors = [];
for (const lib of libraries) {
  try {
    const latest = await latestVersion(lib.npm);
    const order = compareVersions(latest, lib.version);
    if (order > 0) {
      outdated.push(`${lib.name} ${lib.version} -> ${latest} (npm ${lib.npm})`);
    } else if (order < 0) {
      errors.push(`${lib.name}: vendored ${lib.version} is newer than npm ${lib.npm} latest ${latest}; check "npm" in ${MANIFEST}`);
    } else {
      console.log(`OK ${lib.name} ${lib.version} is the latest on npm (${lib.npm})`);
    }
  } catch (error) {
    errors.push(`${lib.name}: could not read the latest version of ${lib.npm} from the npm registry: ${error.message}`);
  }
}

if (outdated.length > 0) {
  console.error(`\nOUTDATED: newer versions are published for ${outdated.length} vendored librar${outdated.length === 1 ? "y" : "ies"}:`);
  for (const line of outdated) console.error(`  - ${line}`);
  console.error(
    `\nTo update a library, copy each file's "source" from the npm package over its "path" (see ${MANIFEST}), ` +
      `set the new version in ${MANIFEST}, ${NOTICES} and the About dialog of ${HTML}, ` +
      "then run node scripts/ci/check-vendored-libs.mjs."
  );
  if (annotate) console.log(`::error title=Vendored libraries are outdated::${escapeAnnotation(outdated.join(", "))}`);
}
for (const message of errors) {
  console.error(`FAIL ${message}`);
  if (annotate) console.log(`::error title=Vendored library update check failed::${escapeAnnotation(message)}`);
}
process.exit(outdated.length > 0 || errors.length > 0 ? 1 : 0);
