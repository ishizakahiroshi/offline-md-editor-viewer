import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const htmlPath = new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url);
const html = fs.readFileSync(htmlPath, "utf8");

function extractFunction(name) {
  let start = html.indexOf(`      async function ${name}(`);
  if (start === -1) start = html.indexOf(`      function ${name}(`);
  assert.notEqual(start, -1, `function not found: ${name}`);
  const end = html.indexOf("\n      }\n", start);
  assert.notEqual(end, -1, `function end not found: ${name}`);
  return html.slice(start, end + "\n      }\n".length);
}

// --- 1. Static structural contracts ---
assert.match(html, /async function relinkOpenDocumentsToCurrentDirectory\(/, "relinkOpenDocumentsToCurrentDirectory exists");
assert.match(html, /function handleWorkspaceRelativeLinkClick\(/, "handleWorkspaceRelativeLinkClick exists");
assert.match(html, /async function expandDirectoryTreeToPath\(/, "expandDirectoryTreeToPath exists");
assert.match(html, /async function loadDirectoryNodeChildren\(/, "loadDirectoryNodeChildren exists");
assert.match(html, /imageDirectoryRootHandle:\s*null/, "document state tracks wider browser image root");
assert.match(html, /imageDirectoryRootPath:\s*""/, "document state tracks wider desktop image root");
assert.match(html, /"openFolderForLink"/, "NOTICE_KINDS includes openFolderForLink");
assert.match(html, /const a = e\.target\.closest\("a, area"\);/, "handleLinkActivation preserves closest('a, area')");

// --- 2. VM unit tests (Browser & Desktop relative links, collapsed folders, 4 distinct messages, relinking, wider image root, 50%.md) ---
async function runLinkVmSuite({ isTauri }) {
  const documentStates = new Map();
  let activeDocumentId = "doc-1";
  const statuses = [];
  const notices = [];
  const removedNotices = [];
  const openedEntries = [];
  let activeSelection = "";
  let renderFileListCount = 0;

  // Virtual filesystem
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const makeBrowserFileHandle = (fullPath, content = "# ok\n", opts = {}) => ({
    kind: "file",
    name: fullPath.split("/").pop(),
    __fullPath: fullPath,
    async getFile() {
      if (opts.unreadable) {
        const err = new Error("NotAllowedError");
        err.name = "NotAllowedError";
        throw err;
      }
      const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(content);
      return {
        name: fullPath.split("/").pop(),
        size: bytes.length,
        slice(start, end, type) {
          const sliced = bytes.slice(start, end);
          return new Blob([sliced], { type });
        },
        async arrayBuffer() { return bytes.slice().buffer; },
      };
    },
  });

  const makeBrowserDirHandle = (prefix, entriesByRelPath) => {
    const h = {
      kind: "directory",
      name: prefix.split("/").pop() || "root",
      __prefix: prefix,
      async resolve(target) {
        if (!target) return null;
        if (target.kind === "file" && target.__fullPath) {
          if (target.__fullPath.startsWith(prefix + "/")) {
            return target.__fullPath.slice(prefix.length + 1).split("/");
          }
          return null;
        }
        if (target.kind === "directory" && target.__prefix) {
          if (target.__prefix.startsWith(prefix + "/")) {
            return target.__prefix.slice(prefix.length + 1).split("/");
          }
          return null;
        }
        return null;
      },
      async getDirectoryHandle(name) {
        const subPrefix = `${prefix}/${name}`;
        const subMap = new Map();
        for (const [k, v] of entriesByRelPath) {
          if (k.startsWith(name + "/")) subMap.set(k.slice(name.length + 1), v);
        }
        if (subMap.size > 0) return makeBrowserDirHandle(subPrefix, subMap);
        const err = new Error("NotFoundError");
        err.name = "NotFoundError";
        throw err;
      },
      async getFileHandle(name) {
        if (entriesByRelPath.has(name)) {
          const item = entriesByRelPath.get(name);
          if (item && item.__throwOnGetHandle) {
            const err = new Error(item.__throwOnGetHandle);
            err.name = item.__throwOnGetHandle;
            throw err;
          }
          return item;
        }
        const err = new Error("NotFoundError");
        err.name = "NotFoundError";
        throw err;
      },
    };
    return h;
  };

  const wideFiles = new Map([
    ["docs/guide.md", makeBrowserFileHandle("/workspace/docs/guide.md", "# Guide\n")],
    ["docs/sibling.md", makeBrowserFileHandle("/workspace/docs/sibling.md", "# Sibling\n")],
    ["docs/notes/target.md", makeBrowserFileHandle("/workspace/docs/notes/target.md", "# Target\n")],
    ["docs/50%.md", makeBrowserFileHandle("/workspace/docs/50%.md", "# Fifty\n")],
    ["docs/unreadable.md", { __throwOnGetHandle: "NotAllowedError" }],
    ["img/a.png", makeBrowserFileHandle("/workspace/img/a.png", pngBytes)],
  ]);
  const wideRootHandle = makeBrowserDirHandle("/workspace", wideFiles);
  const narrowFiles = new Map([
    ["guide.md", wideFiles.get("docs/guide.md")],
    ["sibling.md", wideFiles.get("docs/sibling.md")],
    ["notes/target.md", wideFiles.get("docs/notes/target.md")],
    ["50%.md", wideFiles.get("docs/50%.md")],
    ["unreadable.md", wideFiles.get("docs/unreadable.md")],
  ]);
  const narrowRootHandle = makeBrowserDirHandle("/workspace/docs", narrowFiles);
  const narrowRootHandleReopened = makeBrowserDirHandle("/workspace/docs", narrowFiles);

  const dirState = {
    handle: null,
    path: "",
    displayName: "",
    files: [],
    expandedDirs: new Set(),
    entryPath: "",
    entryTauriPath: "",
    selectedPaths: new Set(),
  };

  const tauriExisting = new Set([
    "c:/workspace/docs/guide.md",
    "c:/workspace/docs/sibling.md",
    "c:/workspace/docs/notes/target.md",
    "c:/workspace/docs/50%.md",
    "c:/workspace/img/a.png",
  ]);
  const tauriUnreadable = new Set(["c:/workspace/docs/unreadable.md"]);

  const ctx = vm.createContext({
    Map, Set, Array, String, Boolean, Object, Error, Blob, Uint8Array, Promise,
    decodeURIComponent,
    isTauri,
    supportsDirectoryAccess: true,
    MAX_FILE_BYTES: 64 * 1024 * 1024,
    pngSignature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    dirState,
    documentStates,
    get activeDocumentId() { return activeDocumentId; },
    set activeDocumentId(v) { activeDocumentId = v; },
    get fileState() { return documentStates.get(activeDocumentId); },
    getDocumentState: (id = activeDocumentId) => documentStates.get(id) || null,
    t: (group, key) => `${group}.${key}`,
    setStatus: (msg, isErr) => statuses.push({ msg, isErr }),
    showNotice: (n) => notices.push(n),
    removeNotice: (kind, docId) => removedNotices.push({ kind, docId }),
    renderDocumentTabs: () => {},
    renderFileList: () => { renderFileListCount += 1; },
    updateActiveSelection: (p) => { activeSelection = p; },
    openFolder: async () => {},
    reportTauriListingWarning: () => {},
    getExternalHref: (a) => (/^https?:/i.test(a.getAttribute("href") || "") ? a.getAttribute("href") : ""),
    isViewableFile: (p) => /\.(md|txt)$/i.test(p),
    safeDecodeUriComponent: (s) => { try { return decodeURIComponent(s); } catch { return s; } },
    bytesToArrayBuffer: (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
    getNodeParentPath: (node) => {
      const parts = String(node?.path || "").split("/");
      parts.pop();
      return parts.join("/");
    },
    flattenTreeFiles: (nodes) => {
      const out = [];
      const walk = (arr) => {
        for (const n of arr || []) {
          if (n.kind === "file") out.push(n);
          else if (n.kind === "dir" && Array.isArray(n.children)) walk(n.children);
        }
      };
      walk(nodes);
      return out;
    },
    findDirectoryNode: (nodes, targetPath) => {
      const walk = (arr) => {
        for (const n of arr || []) {
          if (n.kind === "dir") {
            if (n.path === targetPath) return n;
            if (Array.isArray(n.children)) {
              const found = walk(n.children);
              if (found) return found;
            }
          }
        }
        return null;
      };
      return walk(nodes);
    },
    getNestedFileHandle: async (root, relPath) => {
      const parts = String(relPath || "").split("/").filter(Boolean);
      let dir = root;
      for (const seg of parts.slice(0, -1)) {
        dir = await dir.getDirectoryHandle(seg);
      }
      return dir.getFileHandle(parts[parts.length - 1]);
    },
    collectDirectoryHandleFiles: async (_dirHandle, prefix) => {
      if (prefix === "notes" || prefix === "docs/notes") {
        return [{ kind: "file", name: "target.md", path: `${prefix}/target.md`, fileHandle: wideFiles.get("docs/notes/target.md") }];
      }
      return [];
    },
    collectTauriShallowFiles: async (dirPath, rootPath) => {
      const norm = String(dirPath).replace(/\\/g, "/").toLowerCase();
      if (norm.endsWith("/notes") || norm === "notes") {
        const relPrefix = norm.endsWith("/docs/notes") && rootPath.toLowerCase().endsWith("/workspace") ? "docs/notes" : "notes";
        return {
          files: [{ kind: "file", name: "target.md", path: `${relPrefix}/target.md`, tauriPath: "C:\\workspace\\docs\\notes\\target.md" }],
        };
      }
      return { files: [] };
    },
    invokeTauri: async (cmd, args) => {
      if (cmd === "desktop_workspace_file_exists") {
        const joined = `${String(args.root).replace(/\\/g, "/").replace(/\/+$/, "")}/${args.relativePath}`.toLowerCase();
        if (tauriUnreadable.has(joined)) throw new Error("Access denied");
        return tauriExisting.has(joined);
      }
      if (cmd === "desktop_read_file_bytes") {
        const norm = String(args.path).replace(/\\/g, "/").toLowerCase();
        if (norm === "c:/workspace/img/a.png") return pngBytes;
        throw new Error("File not found");
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    },
    loadDirectoryEntry: async (entry) => {
      openedEntries.push(entry);
      const id = `opened-${openedEntries.length}`;
      const st = {
        id,
        name: entry.name,
        closed: false,
        handle: isTauri ? { tauriPath: entry.tauriPath, name: entry.name } : entry.fileHandle,
        directoryRootHandle: dirState.handle,
        directoryRootPath: isTauri ? dirState.handle : "",
        directoryEntryPath: entry.path,
        directoryEntryTauriPath: entry.tauriPath || "",
      };
      documentStates.set(id, st);
      activeDocumentId = id;
      return st;
    },
  });

  const code = [
    extractFunction("hasPngSignature"),
    extractFunction("readLocalPng"),
    extractFunction("inspectWorkspaceReference"),
    extractFunction("getRelativeLinkPathPart"),
    extractFunction("resolveRelativeDisplayPath"),
    extractFunction("getDirectoryRelativeLinkEntry"),
    extractFunction("resolveUnencodedWorkspaceFallback"),
    extractFunction("handleWorkspaceRelativeLinkClick"),
    extractFunction("handleUnsupportedLinkClick"),
    extractFunction("getPathFileName"),
    extractFunction("getPathDirectoryName"),
    extractFunction("normalizePathForCompare"),
    extractFunction("getTauriDisplayPath"),
    extractFunction("updateDocumentDirectoryMetadata"),
    extractFunction("documentBelongsToCurrentDirectory"),
    extractFunction("syncDirectorySelectionForDocument"),
    extractFunction("isPathInsideDirectory"),
    extractFunction("isTauriPathInsideDirectory"),
    extractFunction("loadDirectoryNodeChildren"),
    extractFunction("expandDirectoryTreeToPath"),
    "let relinkDirectoryGeneration = 0;",
    extractFunction("relinkOpenDocumentsToCurrentDirectory"),
  ].join("\n");

  vm.runInContext(
    `${code}\nthis.api = { readLocalPng, handleWorkspaceRelativeLinkClick, handleUnsupportedLinkClick, relinkOpenDocumentsToCurrentDirectory, documentBelongsToCurrentDirectory };`,
    ctx
  );

  const makeAnchor = (href) => ({ getAttribute: (k) => (k === "href" ? href : null) });
  const makeEvent = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  const flush = () => new Promise((r) => setTimeout(r, 10));

  // 1. Single file open (no folder yet) -> link triggers openFolderForLink notice with Open folder button
  const doc1 = {
    id: "doc-1",
    name: "guide.md",
    closed: false,
    handle: isTauri ? { tauriPath: "C:\\workspace\\docs\\guide.md", name: "guide.md" } : wideFiles.get("docs/guide.md"),
    directoryRootHandle: null,
    directoryRootPath: "",
    directoryRootName: "",
    directoryEntryPath: "",
    directoryEntryTauriPath: "",
    imageDirectoryRootHandle: null,
    imageDirectoryRootPath: "",
  };
  documentStates.set("doc-1", doc1);
  activeDocumentId = "doc-1";

  const evNoFolder = makeEvent();
  assert.equal(ctx.api.handleWorkspaceRelativeLinkClick(evNoFolder, makeAnchor("notes/target.md")), false, "no folder skips workspace link handler");
  assert.equal(ctx.api.handleUnsupportedLinkClick(evNoFolder, makeAnchor("notes/target.md")), true, "unsupported link handler handles single-file relative link");
  assert.equal(notices.length, 1, "single-file link shows persistent notice");
  assert.equal(notices[0].kind, "openFolderForLink", "notice uses openFolderForLink kind");
  assert.equal(notices[0].text(), "status.linkMd", "notice uses status.linkMd");
  assert.equal(notices[0].actions.length, 1, "notice includes Open folder action button");
  assert.equal(notices[0].actions[0].label(), "ui.cmdFolder", "action button uses ui.cmdFolder label");

  // 2. Open wide folder (/workspace) -> relinks doc1 and removes openFolderForLink notice
  dirState.handle = isTauri ? "C:\\workspace" : wideRootHandle;
  dirState.path = isTauri ? "C:\\workspace" : "workspace";
  dirState.displayName = "workspace";
  dirState.files = [
    { kind: "dir", name: "docs", path: "docs", tauriPath: "C:\\workspace\\docs", children: null },
    { kind: "dir", name: "other", path: "other", tauriPath: "C:\\workspace\\other", children: [] },
  ];
  await ctx.api.relinkOpenDocumentsToCurrentDirectory();
  assert.equal(doc1.directoryEntryPath, "docs/guide.md", `[tauri=${isTauri}] relink sets docs/guide.md`);
  assert.equal(ctx.api.documentBelongsToCurrentDirectory(doc1), true, `[tauri=${isTauri}] doc1 belongs to wide folder`);
  assert.ok(removedNotices.some((r) => r.kind === "openFolderForLink" && r.docId === "doc-1"), "relink clears openFolderForLink notice");

  // Verify ../img/a.png reads under wide folder
  const imgWide = await ctx.api.readLocalPng(doc1, "../img/a.png");
  assert.ok(imgWide, `[tauri=${isTauri}] ../img/a.png readable under wide folder`);

  // 3. Open narrower subfolder (/workspace/docs) -> doc1 relinks to guide.md, STILL reads ../img/a.png via preserved wider image root!
  dirState.handle = isTauri ? "C:\\workspace\\docs" : narrowRootHandle;
  dirState.path = isTauri ? "C:\\workspace\\docs" : "docs";
  dirState.displayName = "docs";
  dirState.files = [
    { kind: "dir", name: "notes", path: "notes", tauriPath: "C:\\workspace\\docs\\notes", directoryHandle: {}, children: null },
    { kind: "dir", name: "other", path: "other", tauriPath: "C:\\workspace\\docs\\other", directoryHandle: {}, children: [] },
    { kind: "file", name: "guide.md", path: "guide.md", tauriPath: "C:\\workspace\\docs\\guide.md", fileHandle: wideFiles.get("docs/guide.md") },
    { kind: "file", name: "50%.md", path: "50%.md", tauriPath: "C:\\workspace\\docs\\50%.md", fileHandle: wideFiles.get("docs/50%.md") },
  ];
  await ctx.api.relinkOpenDocumentsToCurrentDirectory();
  assert.equal(doc1.directoryEntryPath, "guide.md", `[tauri=${isTauri}] narrowed relink updates entryPath to guide.md`);
  const imgAfterNarrow = await ctx.api.readLocalPng(doc1, "../img/a.png");
  assert.ok(imgAfterNarrow, `[tauri=${isTauri}] ../img/a.png stays readable after opening narrower subfolder`);

  // 4. Re-pick same folder (fresh handle object in Browser) -> still relinks cleanly
  if (!isTauri) {
    dirState.handle = narrowRootHandleReopened;
    await ctx.api.relinkOpenDocumentsToCurrentDirectory();
    assert.equal(ctx.api.documentBelongsToCurrentDirectory(doc1), true, "re-picking same folder keeps doc linked");
  }

  // 5. Click another folder in #fileList (changes dirState.entryPath to "other") -> link still resolves from doc1 ("guide.md"), opening collapsed notes/target.md & expanding notes!
  dirState.entryPath = "other";
  activeDocumentId = "doc-1";
  const evCollapsed = makeEvent();
  assert.equal(ctx.api.handleWorkspaceRelativeLinkClick(evCollapsed, makeAnchor("notes/target.md")), true);
  assert.equal(evCollapsed.defaultPrevented, true, "preventDefault called synchronously");
  await flush();
  assert.equal(openedEntries.length, 1, `[tauri=${isTauri}] collapsed folder link opened target.md`);
  assert.equal(openedEntries[0].path, "notes/target.md", `[tauri=${isTauri}] resolved path is notes/target.md`);
  assert.equal(dirState.expandedDirs.has("notes"), true, `[tauri=${isTauri}] collapsed ancestor 'notes' expanded`);
  assert.equal(activeSelection, "notes/target.md", `[tauri=${isTauri}] target row highlighted`);

  // 6. 50%.md link opens via unverified fallback
  activeDocumentId = "doc-1";
  const evPct = makeEvent();
  assert.equal(ctx.api.handleWorkspaceRelativeLinkClick(evPct, makeAnchor("50%.md")), true);
  await flush();
  assert.equal(openedEntries[openedEntries.length - 1].path, "50%.md", `[tauri=${isTauri}] 50%.md link opens`);

  // 7. Distinct messages for missing, outside, and unreadable
  activeDocumentId = "doc-1";
  statuses.length = 0;
  ctx.api.handleWorkspaceRelativeLinkClick(makeEvent(), makeAnchor("notes/last-year.md"));
  await flush();
  assert.equal(statuses[statuses.length - 1].msg, "status.linkFileNotFound", `[tauri=${isTauri}] missing file uses status.linkFileNotFound`);

  statuses.length = 0;
  ctx.api.handleWorkspaceRelativeLinkClick(makeEvent(), makeAnchor("../secret.md"));
  await flush();
  assert.equal(statuses[statuses.length - 1].msg, "status.linkOutsideFolder", `[tauri=${isTauri}] outside link uses status.linkOutsideFolder`);

  statuses.length = 0;
  ctx.api.handleWorkspaceRelativeLinkClick(makeEvent(), makeAnchor("unreadable.md"));
  await flush();
  assert.equal(statuses[statuses.length - 1].msg, "status.linkOpenFailed", `[tauri=${isTauri}] unreadable file uses status.linkOpenFailed`);
}

await runLinkVmSuite({ isTauri: false });
await runLinkVmSuite({ isTauri: true });
console.log("OK static & VM relative link resolution, collapsed folder expansion, 4 error messages, relinking, 50%.md, and wider image root (Browser + Desktop)");

// --- 3. Optional headless Chromium end-to-end tests ---
function parseChromiumArg() {
  const idx = process.argv.indexOf("--chromium");
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env.CHROMIUM_BIN || "";
}

const chromiumBin = parseChromiumArg();
if (!chromiumBin) {
  console.log("SKIP Chromium links/images tests (pass --chromium <path> to run)");
  process.exit(0);
}

const browserDir = dirname(resolve(htmlPath.pathname));
const tmpDir = mkdtempSync(join(tmpdir(), "md-links-images-test-"));

function runChromiumScenario(name, scriptFn, { windowSize = "1280,800", headScript = "" } = {}) {
  const workDir = mkdtempSync(join(tmpDir, `${name}-`));
  const libSrc = join(browserDir, "lib");
  if (fs.existsSync(libSrc)) {
    symlinkSync(libSrc, join(workDir, "lib"), "dir");
  }
  const injected = `<script>
window.addEventListener("load", () => {
  setTimeout(async () => {
    const out = document.createElement("pre");
    out.id = "__LINKS_TEST_RESULT__";
    try {
      const result = await (${scriptFn.toString()})();
      out.textContent = JSON.stringify({ ok: true, result });
    } catch (err) {
      out.textContent = JSON.stringify({ ok: false, error: err && err.stack ? err.stack : String(err) });
    }
    document.body.appendChild(out);
  }, 80);
});
</script>`;
  let patchedHtml = html;
  if (headScript) {
    patchedHtml = patchedHtml.replace("<head>", `<head><script>${headScript}</script>`);
  }
  patchedHtml = patchedHtml.replace("</body>", `${injected}\n</body>`);
  const testHtmlPath = join(workDir, "index.html");
  writeFileSync(testHtmlPath, patchedHtml, "utf8");

  const stdout = execFileSync(
    chromiumBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--allow-file-access-from-files",
      `--window-size=${windowSize}`,
      "--virtual-time-budget=12000",
      "--dump-dom",
      pathToFileURL(testHtmlPath).href,
    ],
    { encoding: "utf8", maxBuffer: 25 * 1024 * 1024 }
  );

  const match = stdout.match(/<pre id="__LINKS_TEST_RESULT__">([\s\S]*?)<\/pre>/);
  assert.ok(match, `[${name}] missing __LINKS_TEST_RESULT__ in DOM dump`);
  const decoded = match[1]
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  const parsed = JSON.parse(decoded);
  assert.equal(parsed.ok, true, `[${name}] browser scenario failed: ${parsed.error}`);
  return parsed.result;
}

const mockWorkspaceHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  // Minimal valid 1x1 PNG
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const pngBin = atob(pngBase64);
  const pngBytes = new Uint8Array(pngBin.length);
  for (let i = 0; i < pngBin.length; i++) pngBytes[i] = pngBin.charCodeAt(i);

  function makeFileHandle(fullPath, content, mime = "text/markdown") {
    const name = fullPath.split("/").pop();
    const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(content);
    const h = {
      kind: "file",
      name,
      __fullPath: fullPath,
      async isSameEntry(other) { return !!other && other.__fullPath === fullPath; },
      async queryPermission() { return "granted"; },
      async requestPermission() { return "granted"; },
      async getFile() {
        return {
          name,
          size: bytes.length,
          type: mime,
          lastModified: Date.now(),
          slice(start, end, type) { return new Blob([bytes.slice(start, end)], { type: type || mime }); },
          async arrayBuffer() { return bytes.slice().buffer; },
          async text() { return new TextDecoder().decode(bytes); },
        };
      },
    };
    return h;
  }

  function makeDirHandle(prefix, childrenSpec) {
    const name = prefix.split("/").pop() || "root";
    const h = {
      kind: "directory",
      name,
      __prefix: prefix,
      async isSameEntry(other) { return !!other && other.__prefix === prefix; },
      async queryPermission() { return "granted"; },
      async requestPermission() { return "granted"; },
      async *values() {
        for (const child of childrenSpec) yield child;
      },
      async resolve(target) {
        if (!target) return null;
        const tp = target.kind === "file" ? target.__fullPath : target.__prefix;
        if (!tp || !tp.startsWith(prefix + "/")) return null;
        return tp.slice(prefix.length + 1).split("/");
      },
      async getDirectoryHandle(seg) {
        const found = childrenSpec.find((c) => c.kind === "directory" && c.name === seg);
        if (found) return found;
        const err = new Error("NotFoundError");
        err.name = "NotFoundError";
        throw err;
      },
      async getFileHandle(seg) {
        const found = childrenSpec.find((c) => c.kind === "file" && c.name === seg);
        if (found) return found;
        const err = new Error("NotFoundError");
        err.name = "NotFoundError";
        throw err;
      },
    };
    return h;
  }

  const guideMd = [
    "# Guide",
    "",
    "- [Collapsed](notes/target.md)",
    "- [Missing](notes/last-year.md)",
    "- [Outside](../outside.md)",
    "- [Pct](50%.md)",
    "",
    "![Pic](../img/a.png)",
    "",
  ].join("\\n");

  const guideHandle = makeFileHandle("/workspace/docs/guide.md", guideMd);
  const targetHandle = makeFileHandle("/workspace/docs/notes/target.md", "# Target Inside Notes\\n");
  const pctHandle = makeFileHandle("/workspace/docs/50%.md", "# Fifty Percent\\n");
  const imgHandle = makeFileHandle("/workspace/img/a.png", pngBytes, "image/png");

  const notesDir = makeDirHandle("/workspace/docs/notes", [targetHandle]);
  const otherDir = makeDirHandle("/workspace/docs/other", []);
  const docsDir = makeDirHandle("/workspace/docs", [notesDir, otherDir, guideHandle, pctHandle]);
  const imgDir = makeDirHandle("/workspace/img", [imgHandle]);
  const wideRoot = makeDirHandle("/workspace", [docsDir, imgDir]);

  window.__OPEN_FILE_QUEUE__ = [[guideHandle]];
  window.__OPEN_DIR_QUEUE__ = [wideRoot, docsDir];
  window.showOpenFilePicker = async () => window.__OPEN_FILE_QUEUE__.shift() || [];
  window.showDirectoryPicker = async () => window.__OPEN_DIR_QUEUE__.shift();
})();
`;

try {
  const res = runChromiumScenario(
    "relative-links-and-relink-e2e",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const activeName = () => document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";

      // 1. Open single file guide.md
      document.getElementById("openBtn").click();
      for (let i = 0; i < 40 && activeName() !== "guide.md"; i++) await wait(25);
      await wait(40);

      // 2. Click [Collapsed](notes/target.md) before opening folder -> notice with Open folder button appears
      document.querySelector('#preview a[href="notes/target.md"]').click();
      await wait(30);
      const noticeBeforeFolder = document.querySelector("#noticeArea .notice");
      const noticeOpenFolderBtn = noticeBeforeFolder ? noticeBeforeFolder.querySelector("button:not(.notice-close)") : null;
      const hasOpenFolderNotice = !!noticeBeforeFolder && !!noticeOpenFolderBtn;

      // 3. Click Open folder inside notice -> opens wideRoot (/workspace), relinks guide.md, clears notice, renders ../img/a.png!
      noticeOpenFolderBtn.click();
      await wait(30);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-dir[data-path="docs"]'); i++) await wait(25);
      await wait(60);
      const noticeClearedAfterFolder = !document.querySelector("#noticeArea .notice");

      // Re-open narrower subfolder docsDir (/workspace/docs) -> guide.md relinks AND ../img/a.png STILL displays!
      document.getElementById("folderBtn").click();
      await wait(30);
      const ackBtn2 = document.getElementById("statusAckBtn");
      if (ackBtn2 && !ackBtn2.closest("[hidden]")) ackBtn2.click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-dir[data-path="notes"]'); i++) await wait(25);
      await wait(60);

      // Trigger re-render of preview to verify ../img/a.png loads with preserved wider image root
      const src = document.getElementById("source");
      src.value += " ";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(260);
      const imgEl = document.querySelector("#preview img");
      const imgLoadedAfterNarrow = !!(imgEl && imgEl.getAttribute("src") && imgEl.getAttribute("src").startsWith("blob:"));

      // 4. Click another folder ('other') in file list -> then click [Collapsed](notes/target.md) -> opens target.md & expands notes!
      document.querySelector('.file-list-dir[data-path="other"]').click();
      await wait(30);
      document.querySelector('#preview a[href="notes/target.md"]').click();
      for (let i = 0; i < 40 && activeName() !== "target.md"; i++) await wait(25);
      await wait(50);
      const targetOpened = activeName() === "target.md";
      const targetRow = document.querySelector('.file-list-item[data-path="notes/target.md"]');
      const targetRowActive = !!(targetRow && targetRow.classList.contains("active"));

      // Switch back to guide.md tab
      const guideTab = Array.from(document.querySelectorAll("#documentTabs .document-tab")).find(
        (t) => t.querySelector(".document-tab-name")?.textContent === "guide.md"
      );
      guideTab.querySelector(".document-tab-select").click();
      await wait(40);

      // 5. Missing file shows last-year.md in status
      document.querySelector('#preview a[href="notes/last-year.md"]').click();
      await wait(40);
      const missingStatus = document.getElementById("statusMessage").textContent.trim();

      // 6. Outside folder shows outside message
      document.querySelector('#preview a[href="../outside.md"]').click();
      await wait(40);
      const outsideStatus = document.getElementById("statusMessage").textContent.trim();

      // 7. 50%.md opens cleanly
      document.querySelector('#preview a[href="50%.md"]').click();
      for (let i = 0; i < 40 && activeName() !== "50%.md"; i++) await wait(25);
      const pctOpened = activeName() === "50%.md";

      return {
        hasOpenFolderNotice,
        noticeClearedAfterFolder,
        imgLoadedAfterNarrow,
        targetOpened,
        targetRowActive,
        missingStatus,
        outsideStatus,
        pctOpened,
      };
    },
    { headScript: mockWorkspaceHeadScript }
  );

  assert.equal(res.hasOpenFolderNotice, true, "single-file link shows notice with Open folder button");
  assert.equal(res.noticeClearedAfterFolder, true, "opening folder relinks doc and clears link notice");
  assert.equal(res.imgLoadedAfterNarrow, true, "../img/a.png stays visible after opening narrower subfolder");
  assert.equal(res.targetOpened, true, "collapsed folder link opens target.md even after clicking another folder");
  assert.equal(res.targetRowActive, true, "collapsed ancestor expands and highlights target.md row");
  assert.ok(res.missingStatus.includes("last-year.md"), `missing link shows filename: ${res.missingStatus}`);
  assert.ok(res.outsideStatus.length > 0 && res.outsideStatus !== res.missingStatus, `outside link shows distinct message: ${res.outsideStatus}`);
  assert.equal(res.pctOpened, true, "50%.md opens via relative link");
  console.log("OK Chromium relative link E2E (notice + Open folder, collapsed expand, 50%.md, distinct errors, wider image root)");
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
