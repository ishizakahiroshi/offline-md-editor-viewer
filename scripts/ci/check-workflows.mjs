import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workflowsDir = path.join(repoRoot, ".github", "workflows");
const workflowFiles = fs.readdirSync(workflowsDir)
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .sort();
assert.ok(workflowFiles.length > 0, "no workflow files found");

const actionUses = [];
for (const fileName of workflowFiles) {
  const filePath = path.join(workflowsDir, fileName);
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = /^\s+(?:-\s+)?uses:\s*([^\s#]+)(?:\s+#\s*(.*))?$/.exec(line);
    if (match) actionUses.push({ fileName, line: index + 1, ref: match[1], comment: match[2] || "" });
  });
}

assert.ok(actionUses.length > 0, "no GitHub Actions uses entries found");
for (const action of actionUses) {
  const at = action.ref.lastIndexOf("@");
  assert.notEqual(at, -1, `${action.fileName}:${action.line} has no action ref`);
  const digest = action.ref.slice(at + 1);
  assert.match(
    digest,
    /^[0-9a-f]{40}$/,
    `${action.fileName}:${action.line} must use a full immutable SHA: ${action.ref}`
  );
  assert.match(
    action.comment,
    /\bv\d+\.\d+(?:\.\d+)?\b|\bstable\b/i,
    `${action.fileName}:${action.line} must retain a human-readable action version comment`
  );
}

const release = fs.readFileSync(path.join(workflowsDir, "release.yml"), "utf8");
assert.match(release, /permissions:\s*\n\s+contents: read/);
assert.match(release, /publish-release:[\s\S]*?permissions:\s*\n\s+contents: write/);
assert.match(release, /publish-npm:[\s\S]*?id-token: write/);

// Release gate: a tag only ships when its commit is already on main, the tag
// matches the source version, existing releases are never overwritten, and the
// npm publish waits for the protected `release` environment.
function releaseJobs(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  assert.notEqual(start, -1, "release.yml has no jobs: block");
  const jobs = new Map();
  let current = null;
  for (const line of lines.slice(start + 1)) {
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = header[1];
      jobs.set(current, []);
    } else if (current) {
      jobs.get(current).push(line);
    }
  }
  return new Map([...jobs].map(([name, body]) => [name, body.join("\n")]));
}

const jobs = releaseJobs(release);
const gateJob = "verify-release-source";
assert.ok(jobs.has(gateJob), `release.yml must define the ${gateJob} job`);
const gate = jobs.get(gateJob);
assert.match(gate, /fetch-depth:\s*0/, `${gateJob} must fetch full history to compare against main`);
assert.match(gate, /git merge-base --is-ancestor/, `${gateJob} must require the tag commit to be on main`);
assert.match(gate, /origin\/main/, `${gateJob} must compare against origin/main`);
assert.match(gate, /check-consistency\.ps1[^\n]*-Tag/, `${gateJob} must compare the tag with the source version`);
assert.match(gate, /outputs:\s*\n\s+sha:/, `${gateJob} must expose the verified commit SHA`);
// The script that runs is the one in the tag's commit. A version from before -Tag
// existed drops the argument and exits 0, so the gate must also see the line that
// proves the tag was compared, not only the exit code.
assert.match(
  gate,
  /grep -Fqx "OK {3}release tag \$\{RELEASE_TAG\} matches the source version"/,
  `${gateJob} must require check-consistency.ps1 to confirm the tag, not only exit 0`
);

for (const name of ["build-browser", "build-desktop-windows", "publish-npm"]) {
  assert.ok(jobs.has(name), `release.yml must define the ${name} job`);
  const body = jobs.get(name);
  assert.match(body, new RegExp(`needs:[\\s\\S]*?- ${gateJob}`), `${name} must depend on ${gateJob}`);
  assert.match(
    body,
    /ref:\s*\$\{\{\s*needs\.verify-release-source\.outputs\.sha\s*\}\}/,
    `${name} must check out the verified commit SHA`
  );
}

const releaseLines = release.split(/\r?\n/);
releaseLines.forEach((line, index) => {
  if (!/uses:\s*actions\/checkout@/.test(line)) return;
  const indent = line.search(/\S/);
  const block = [];
  for (const next of releaseLines.slice(index + 1)) {
    // The step's keys (uses:, with:) share one indent; the next step starts shallower.
    if (next.trim() !== "" && next.search(/\S/) < indent) break;
    block.push(next);
  }
  assert.match(
    block.join("\n"),
    /persist-credentials:\s*false/,
    `release.yml:${index + 1} checkout must set persist-credentials: false`
  );
});

assert.doesNotMatch(release, /--clobber/, "release.yml must not overwrite assets of an existing release");
assert.match(
  jobs.get("publish-npm"),
  /^ {4}environment:\s*(?:\n\s+name:\s*)?release\s*$/m,
  "publish-npm must run in the protected release environment"
);
assert.match(
  jobs.get("publish-npm"),
  /needs\.verify-release-source\.result == 'success'/,
  "publish-npm must not run when the release source gate failed"
);
// Release assets (ZIP and SHA256SUMS.txt alike) can be replaced through the API,
// so publish-npm must rebuild the single HTML from the verified commit and require
// the release ZIP's HTML to be byte-identical before publishing it.
{
  const npmJob = jobs.get("publish-npm");
  const rebuildAt = npmJob.search(/build-browser-single-html\.ps1/);
  const downloadAt = npmJob.search(/gh release download/);
  const compareAt = npmJob.search(
    /cmp -s "\$\{GITHUB_WORKSPACE\}\/apps\/npm\/offline-md-editor-viewer\.html" \\\s*\n\s*"\$\{GITHUB_WORKSPACE\}\/dist\/browser\/offline-md-editor-viewer\.html"/
  );
  const publishAt = npmJob.search(/npm publish /);
  assert.notEqual(rebuildAt, -1, "publish-npm must rebuild the single HTML at the verified commit");
  assert.doesNotMatch(
    npmJob.slice(rebuildAt, npmJob.indexOf("\n", rebuildAt)),
    /-Package/,
    "publish-npm must not package a new ZIP; it only rebuilds the reference HTML"
  );
  assert.notEqual(compareAt, -1, "publish-npm must compare the release ZIP HTML with the rebuilt HTML");
  assert.ok(
    rebuildAt < compareAt && downloadAt < compareAt && compareAt < publishAt,
    "publish-npm must compare the HTML after rebuilding and downloading it, and before npm publish"
  );
}

const dependabotPath = path.join(repoRoot, ".github", "dependabot.yml");
const dependabot = fs.readFileSync(dependabotPath, "utf8");
assert.match(dependabot, /package-ecosystem:\s*github-actions/);
assert.match(dependabot, /interval:\s*monthly/);

console.log(`OK workflow contracts (${actionUses.length} pinned actions)`);
