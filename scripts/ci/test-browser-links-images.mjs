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
    extractFunction("getSupportedLocalImageMime"),
    extractFunction("hasValidImageSignature"),
    extractFunction("readLocalImageWithReason"),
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
    `${code}\nthis.api = { readLocalPng, readLocalImageWithReason, hasValidImageSignature, getSupportedLocalImageMime, handleWorkspaceRelativeLinkClick, handleUnsupportedLinkClick, relinkOpenDocumentsToCurrentDirectory, documentBelongsToCurrentDirectory };`,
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

// --- 2b. VM tests for image format signatures & data-URL base64 length measurement ---
{
  const readmeEn = fs.readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const readmeJa = fs.readFileSync(new URL("../../README.ja.md", import.meta.url), "utf8");
  assert.ok(readmeEn.includes("PNG, JPEG, GIF, and WebP"), "README.md documents supported local image formats");
  assert.ok(html.includes("PNG, JPEG, GIF, and WebP"), "embedded README_EN documents supported local image formats");
  assert.ok(readmeJa.includes("PNG・JPEG・GIF・WebP"), "README.ja.md documents supported local image formats");
  assert.ok(html.includes("PNG・JPEG・GIF・WebP"), "embedded README_JA documents supported local image formats");

  const ctx = vm.createContext({
    Uint8Array, String, RegExp,
    pngSignature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  });
  const dataImageReLine = html.match(/^ {6}const DATA_IMAGE_BASE64_RE = .*$/m)?.[0];
  assert.ok(dataImageReLine, "DATA_IMAGE_BASE64_RE exists in browser HTML");
  const code = [
    dataImageReLine,
    "const PREVIEW_DATA_IMAGE_TOTAL_LIMIT_CHARS = 8000000;",
    extractFunction("hasPngSignature"),
    extractFunction("getSupportedLocalImageMime"),
    extractFunction("hasValidImageSignature"),
    extractFunction("measureAndStripDataImages"),
  ].join("\n");
  vm.runInContext(`${code}\nthis.api = { getSupportedLocalImageMime, hasValidImageSignature, measureAndStripDataImages };`, ctx);

  assert.equal(ctx.api.getSupportedLocalImageMime("a.png"), "image/png");
  assert.equal(ctx.api.getSupportedLocalImageMime("a.JPG"), "image/jpeg");
  assert.equal(ctx.api.getSupportedLocalImageMime("a.jpeg"), "image/jpeg");
  assert.equal(ctx.api.getSupportedLocalImageMime("a.gif"), "image/gif");
  assert.equal(ctx.api.getSupportedLocalImageMime("a.webp"), "image/webp");
  assert.equal(ctx.api.getSupportedLocalImageMime("a.bmp"), "");

  assert.equal(ctx.api.hasValidImageSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png"), true);
  assert.equal(ctx.api.hasValidImageSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"), true);
  assert.equal(ctx.api.hasValidImageSignature(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), "image/gif"), true);
  assert.equal(ctx.api.hasValidImageSignature(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "image/webp"), true);
  assert.equal(ctx.api.hasValidImageSignature(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), "image/jpeg"), false, "forged bytes rejected");

  const doc14k = `# Short\n\n![img](data:image/png;base64,${"A".repeat(14500)})\n\nLine 5\nLine 6\nLine 7\nLine 8\n`;
  const m14k = ctx.api.measureAndStripDataImages(doc14k);
  assert.ok(m14k.dataImageTotalChars > 14500, "counts base64 payload chars");
  assert.ok(m14k.measuredText.split("\n").every((l) => l.length < 12000), "excludes base64 image from line length limit");

  const upperAndParam = `# Upper\n\n![u](DATA:IMAGE/PNG;charset=utf-8;base64,${"B".repeat(13000)})\n`;
  const mUpper = ctx.api.measureAndStripDataImages(upperAndParam);
  assert.ok(mUpper.dataImageTotalChars > 13000, "handles uppercase DATA:IMAGE and MIME parameters");
  assert.ok(mUpper.measuredText.split("\n").every((l) => l.length < 12000), "uppercase data image excluded from line length limit");

  const withCodeExamples = [
    "# Docs",
    "Inline: `data:image/png;base64,INLINE_KEEP`",
    "```html",
    "<img src=\"data:image/png;base64,FENCE_KEEP\">",
    "```",
    `![real](data:image/png;base64,${"C".repeat(400)})`,
  ].join("\n");
  const mCode = ctx.api.measureAndStripDataImages(withCodeExamples);
  assert.ok(mCode.strippedMarkdown.includes("INLINE_KEEP"), "inline code data URL preserved verbatim");
  assert.ok(mCode.strippedMarkdown.includes("FENCE_KEEP"), "fenced code block data URL preserved verbatim");
  assert.ok(!mCode.strippedMarkdown.includes("C".repeat(100)), "real markdown image data URL is stripped");

  const plainLongLine = `# Long\n\n${"x".repeat(12500)}\n`;
  const mLong = ctx.api.measureAndStripDataImages(plainLongLine);
  assert.ok(mLong.measuredText.split("\n").some((l) => l.length > 12000), "plain long line still exceeds 12,000 chars");

  const hugeBase64 = `# Huge\n\n![img](data:image/png;base64,${"A".repeat(8000500)})\n\nReadable body\n`;
  const mHuge = ctx.api.measureAndStripDataImages(hugeBase64);
  assert.ok(mHuge.dataImageTotalChars > 8000000, "detects > 8,000,000 base64 chars");
  assert.ok(mHuge.strippedMarkdown.includes("Readable body"), "stripped markdown keeps readable text");
  assert.ok(mHuge.strippedMarkdown.length < 200, "stripped markdown drops huge payload");
}

console.log("OK static & VM relative link resolution, image format signatures, base64 limits, relinking, 50%.md, and wider image root (Browser + Desktop)");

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
      const prevImg = document.querySelector("#preview img");
      src.value += "\n\nAFTER_NARROW_MARKER";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      let imgLoadedAfterNarrow = false;
      for (let i = 0; i < 60; i++) {
        await wait(25);
        const previewEl = document.getElementById("preview");
        const imgEl = previewEl ? previewEl.querySelector("img") : null;
        if (previewEl && previewEl.textContent.includes("AFTER_NARROW_MARKER") && imgEl && imgEl !== prevImg && (imgEl.getAttribute("src") || "").startsWith("blob:")) {
          imgLoadedAfterNarrow = true;
          break;
        }
      }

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

  // Scenario B: Local image formats (PNG/JPEG/GIF/WebP), inline reason placeholders, sibling .jpg compatibility, base64 limits, copy/print/find exclusion, and stale doc isolation
  const validJpegBytes = Buffer.from(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
    "base64"
  );
  const validGifBytes = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const validWebpBytes = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");

  const imagesHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  const b64ToU8 = (s) => {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const pngBytes = b64ToU8("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=");
  const jpgBytes = b64ToU8("${validJpegBytes.toString("base64")}");
  const gifBytes = b64ToU8("${validGifBytes.toString("base64")}");
  const webpBytes = b64ToU8("${validWebpBytes.toString("base64")}");

  function makeFileHandle(fullPath, content, mime = "text/markdown") {
    const name = fullPath.split("/").pop();
    const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(content);
    return {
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
  }
  function makeDirHandle(prefix, childrenSpec) {
    const name = prefix.split("/").pop() || "root";
    return {
      kind: "directory",
      name,
      __prefix: prefix,
      async isSameEntry(other) { return !!other && other.__prefix === prefix; },
      async queryPermission() { return "granted"; },
      async requestPermission() { return "granted"; },
      async *values() { for (const child of childrenSpec) yield child; },
      async resolve(target) {
        if (!target) return null;
        const tp = target.kind === "file" ? target.__fullPath : target.__prefix;
        if (!tp || !tp.startsWith(prefix + "/")) return null;
        return tp.slice(prefix.length + 1).split("/");
      },
      async getDirectoryHandle(seg) {
        const found = childrenSpec.find((c) => c.kind === "directory" && c.name === seg);
        if (found) return found;
        const err = new Error("NotFoundError"); err.name = "NotFoundError"; throw err;
      },
      async getFileHandle(seg) {
        const found = childrenSpec.find((c) => c.kind === "file" && c.name === seg);
        if (found) return found;
        const err = new Error("NotFoundError"); err.name = "NotFoundError"; throw err;
      },
    };
  }

  // Build an embedded 14,500+ char valid-ish data:image/png;base64 payload (valid PNG header + padding)
  const paddedPng = new Uint8Array(11000);
  paddedPng.set(pngBytes);
  let binStr = "";
  for (let i = 0; i < paddedPng.length; i++) binStr += String.fromCharCode(paddedPng[i]);
  const bigDataUrl = "data:image/png;base64," + btoa(binStr);

  const photoDocMd = [
    "# Photo Guide",
    "",
    "Visible text stays readable.",
    "",
    "![Local PNG](img/pic.png)",
    "![Local JPG](img/pic.jpg)",
    "![Local GIF](img/pic.gif)",
    "![Local WebP](img/pic.webp)",
    "![Missing One](img/missing.png)",
    "![Remote One](https://example.invalid/net.png)",
    "![Inline Data](" + bigDataUrl + ")",
    "",
  ].join("\\n");

  const docHandle = makeFileHandle("/photos/photo-doc.md", photoDocMd);
  const otherDocHandle = makeFileHandle("/photos/clean-doc.md", "# Clean Doc\\n\\nNo images here.\\n");
  const imgDir = makeDirHandle("/photos/img", [
    makeFileHandle("/photos/img/pic.png", pngBytes, "image/png"),
    makeFileHandle("/photos/img/pic.jpg", jpgBytes, "image/jpeg"),
    makeFileHandle("/photos/img/pic.gif", gifBytes, "image/gif"),
    makeFileHandle("/photos/img/pic.webp", webpBytes, "image/webp"),
  ]);
  const rootDir = makeDirHandle("/photos", [docHandle, otherDocHandle, imgDir]);

  window.__LAST_PICKER_OPTS__ = null;
  window.__OPEN_FILE_QUEUE__ = [[docHandle], [otherDocHandle]];
  window.showOpenFilePicker = async () => window.__OPEN_FILE_QUEUE__.shift() || [];
  window.showDirectoryPicker = async (opts) => {
    window.__LAST_PICKER_OPTS__ = opts || null;
    return rootDir;
  };
})();
`;

  function runChromiumScenarioWithExtraFiles(name, scriptFn, { windowSize = "1280,800", headScript = "", extraFiles = {} } = {}) {
    const workDir = mkdtempSync(join(tmpDir, `${name}-`));
    const libSrc = join(browserDir, "lib");
    if (fs.existsSync(libSrc)) symlinkSync(libSrc, join(workDir, "lib"), "dir");
    for (const [relName, buf] of Object.entries(extraFiles)) {
      writeFileSync(join(workDir, relName), buf);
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
    if (headScript) patchedHtml = patchedHtml.replace("<head>", `<head><script>${headScript}</script>`);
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
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    const parsed = JSON.parse(decoded);
    assert.equal(parsed.ok, true, `[${name}] browser scenario failed: ${parsed.error}`);
    return parsed.result;
  }

  const imgRes = runChromiumScenarioWithExtraFiles(
    "image-placeholders-formats-and-base64",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const src = document.getElementById("source");
      const preview = document.getElementById("preview");
      const activeName = () => document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";

      // 1. Before opening any file/folder: sibling .jpg next to HTML loads natively, missing .jpg becomes placeholder
      src.value = "# Sibling Check\n\n![OkJpg](sibling.jpg)\n![NoJpg](absent.jpg)\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(300);
      const siblingImg = preview.querySelector('img[alt="OkJpg"]');
      const siblingJpgLoaded = !!(siblingImg && siblingImg.complete && siblingImg.naturalWidth > 0 && !siblingImg.classList.contains("local-image-failed"));
      const absentPlaceholder = preview.querySelector('.preview-image-placeholder[data-image-path="absent.jpg"]');
      const absentJpgHasPlaceholder = !!absentPlaceholder;

      // 2. Open single file photo-doc.md (includes 14k+ inline base64 image + local PNG/JPG/GIF/WebP + missing + remote)
      document.getElementById("openBtn").click();
      for (let i = 0; i < 40 && activeName() !== "photo-doc.md"; i++) await wait(25);
      await wait(250);

      const textVisibleWith14kDataUrl = preview.textContent.includes("Visible text stays readable.") && !preview.classList.contains("hint");
      const inlineDataImgRendered = !!preview.querySelector('img[alt="Inline Data"][src^="data:image/png;base64,"]');
      const pngPlaceholderBefore = preview.querySelector('.preview-image-placeholder[data-image-path="img/pic.png"]');
      const openFolderBtnInPlaceholder = pngPlaceholderBefore ? pngPlaceholderBefore.querySelector(".preview-image-open-folder-btn") : null;
      const openFolderBtnClickable = !!(openFolderBtnInPlaceholder && !openFolderBtnInPlaceholder.disabled);
      const remotePlaceholder = preview.querySelector('.preview-image-placeholder[data-image-reason="remote"]');
      const remoteHasPlaceholder = !!remotePlaceholder;

      // 3. Click Open folder button inside placeholder -> passes startIn = docHandle, opens folder, auto-reloads PNG/JPG/GIF/WebP!
      openFolderBtnInPlaceholder.click();
      await wait(35);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-dir[data-path="img"]'); i++) await wait(25);
      const checkFormats = () => ["Local PNG", "Local JPG", "Local GIF", "Local WebP"].map((alt) => {
        const el = preview.querySelector(`img[alt="${alt}"]`);
        return !!(el && (el.getAttribute("src") || "").startsWith("blob:") && !el.classList.contains("local-image-failed"));
      });
      for (let i = 0; i < 40 && !checkFormats().every(Boolean); i++) await wait(25);

      const startInWasDocHandle = !!(window.__LAST_PICKER_OPTS__ && window.__LAST_PICKER_OPTS__.startIn && window.__LAST_PICKER_OPTS__.startIn.name === "photo-doc.md");
      const loadedBlobFormats = checkFormats();
      const missingPlaceholderAfter = preview.querySelector('.preview-image-placeholder[data-image-path="img/missing.png"]');
      const missingReasonHasPath = !!(missingPlaceholderAfter && missingPlaceholderAfter.textContent.includes("img/missing.png"));

      // 4. Preview find excludes placeholder text (search for "was not found" -> 0 matches!)
      const modeToggle = document.getElementById("modeToggle");
      if (modeToggle.checked) {
        modeToggle.checked = false;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(35);
      }
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(30);
      const findInput = document.getElementById("findInput");
      findInput.value = "was not found";
      findInput.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(40);
      const findCountOnPlaceholderText = document.getElementById("findCount").textContent.trim();
      findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(25);

      // 5. Copy/print exclusion: select preview paragraphs containing visible text + Missing One and verify sharing copy excludes placeholder text & preserves ![Missing One](img/missing.png)
      const firstPara = preview.querySelector("p");
      const missingImg = preview.querySelector('img[alt="Missing One"]');
      const missingPara = missingImg.closest("p");
      const sel = window.getSelection();
      const range = document.createRange();
      range.setStart(firstPara, 0);
      range.setEnd(missingPara, missingPara.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(range);
      // Open sharing copy menu via contextmenu & read cleaned print preview too
      let copiedMd = "";
      let copiedPlain = "";
      try {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            async writeText(t) { copiedMd = t; },
            async write(items) {
              for (const item of items) {
                if (item.types && item.types.includes("text/plain")) {
                  copiedPlain = await (await item.getType("text/plain")).text();
                }
              }
            },
          },
        });
      } catch {}
      preview.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F10", shiftKey: true }));
      await wait(25);
      const copyMdBtn = document.getElementById("sharingCopyMarkdown");
      if (copyMdBtn && !copyMdBtn.closest("[hidden]")) {
        copyMdBtn.click();
        await wait(30);
      }
      sel.removeAllRanges();
      sel.addRange(range);
      preview.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F10", shiftKey: true }));
      await wait(25);
      const copyRichBtn = document.getElementById("sharingCopyRich");
      if (copyRichBtn && !copyRichBtn.closest("[hidden]")) {
        copyRichBtn.click();
        await wait(30);
      }
      // Print preview excludes placeholders
      document.getElementById("printPreviewBtn").click();
      await wait(60);
      const printPaper = document.getElementById("sharingPaper");
      const printHasPlaceholder = !!printPaper.querySelector(".preview-image-placeholder");
      const sharingDlg = document.getElementById("sharingDialog");
      if (sharingDlg.open) sharingDlg.close();
      await wait(25);

      // 6. Switch to clean-doc.md -> no placeholders from photo-doc.md appear
      document.getElementById("openBtn").click();
      for (let i = 0; i < 40 && activeName() !== "clean-doc.md"; i++) await wait(25);
      await wait(80);
      const cleanDocPlaceholders = preview.querySelectorAll(".preview-image-placeholder").length;

      // 7. Plain non-image > 12,000 char line still pauses preview
      if (!modeToggle.checked) {
        modeToggle.checked = true;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
      }
      src.value = "# Long\n\n" + "z".repeat(12500) + "\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(260);
      const plainLongLinePaused = preview.classList.contains("hint");

      // 8. > 8M base64 image still allows Print preview and displays dataTooLarge reason
      src.value = "# BigData\n\n![Huge](data:image/png;base64," + "A".repeat(8000100) + ")\n\nReadable paragraph\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(450);
      const bigDataPlaceholder = preview.querySelector('.preview-image-placeholder[data-image-reason="dataTooLarge"]');
      const bigDataHasDedicatedReason = !!bigDataPlaceholder;
      document.getElementById("printPreviewBtn").click();
      await wait(80);
      const bigDataPrintOpened = sharingDlg.open && printPaper.textContent.includes("Readable paragraph");
      if (sharingDlg.open) sharingDlg.close();
      await wait(25);

      // 9. Untitled doc with local PNG does not show a dead-end Open folder button, and trimmed remote src shows remote reason
      document.getElementById("newBtn").click();
      await wait(40);
      if (!modeToggle.checked) {
        modeToggle.checked = true;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
      }
      src.value = '# Untitled\n\n![Local](img/a.png)\n\n<img alt="Trimmed" src=" https://example.com/pic.png">\n';
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(300);
      const untitledLocalBox = preview.querySelector('.preview-image-placeholder[data-image-path="img/a.png"]');
      const untitledHasNoOpenFolderBtn = !!untitledLocalBox && !untitledLocalBox.querySelector(".preview-image-open-folder-btn");
      const trimmedRemoteBox = preview.querySelector('.preview-image-placeholder[data-image-reason="remote"]');
      const trimmedRemoteDetected = !!trimmedRemoteBox;

      return {
        siblingJpgLoaded,
        absentJpgHasPlaceholder,
        textVisibleWith14kDataUrl,
        inlineDataImgRendered,
        openFolderBtnClickable,
        remoteHasPlaceholder,
        startInWasDocHandle,
        loadedBlobFormats,
        missingReasonHasPath,
        findCountOnPlaceholderText,
        copiedMd,
        copiedPlain,
        printHasPlaceholder,
        cleanDocPlaceholders,
        plainLongLinePaused,
        bigDataHasDedicatedReason,
        bigDataPrintOpened,
        untitledHasNoOpenFolderBtn,
        trimmedRemoteDetected,
      };
    },
    {
      headScript: imagesHeadScript,
      extraFiles: { "sibling.jpg": validJpegBytes },
    }
  );

  assert.equal(imgRes.siblingJpgLoaded, true, "sibling .jpg next to HTML still displays without folder open");
  assert.equal(imgRes.absentJpgHasPlaceholder, true, "missing .jpg shows reason placeholder");
  assert.equal(imgRes.textVisibleWith14kDataUrl, true, "14k base64 image in short doc does not pause preview");
  assert.equal(imgRes.inlineDataImgRendered, true, "14k inline base64 image renders in preview");
  assert.equal(imgRes.openFolderBtnClickable, true, "Open folder button inside placeholder is clickable (not disabled by neutralizeRenderedControls)");
  assert.equal(imgRes.remoteHasPlaceholder, true, "remote image shows blocked placeholder");
  assert.equal(imgRes.startInWasDocHandle, true, "Open folder button passes document file handle as startIn");
  assert.deepEqual(imgRes.loadedBlobFormats, [true, true, true, true], `PNG/JPEG/GIF/WebP all load after folder open: ${JSON.stringify(imgRes.loadedBlobFormats)}`);
  assert.equal(imgRes.missingReasonHasPath, true, "missing local image placeholder includes path");
  assert.ok(/^0\b/.test(imgRes.findCountOnPlaceholderText), `preview find ignores placeholder text (${imgRes.findCountOnPlaceholderText})`);
  assert.ok(imgRes.copiedMd.includes("![Missing One](img/missing.png)"), `Markdown copy preserves original image path: ${imgRes.copiedMd}`);
  assert.ok(!imgRes.copiedMd.includes("was not found"), `Markdown copy excludes placeholder reason: ${imgRes.copiedMd}`);
  assert.ok(!imgRes.copiedPlain.includes("was not found"), `Plain copy excludes placeholder reason: ${imgRes.copiedPlain}`);
  assert.equal(imgRes.printHasPlaceholder, false, "print preview excludes image placeholders");
  assert.equal(imgRes.cleanDocPlaceholders, 0, "previous document image failures never leak into next document");
  assert.equal(imgRes.plainLongLinePaused, true, "plain non-image >12,000 char line still pauses preview");
  assert.equal(imgRes.bigDataHasDedicatedReason, true, ">8M omitted base64 image shows dedicated dataTooLarge placeholder");
  assert.equal(imgRes.bigDataPrintOpened, true, ">8M omitted base64 document still allows Print preview");
  assert.equal(imgRes.untitledHasNoOpenFolderBtn, true, "untitled doc local PNG placeholder does not show a dead-end Open folder button");
  assert.equal(imgRes.trimmedRemoteDetected, true, "remote img src with leading whitespace is classified as remote");
  console.log("OK Chromium image placeholders, PNG/JPEG/GIF/WebP loading, sibling .jpg, base64 limits, copy/print/find exclusion, and stale-doc isolation");
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
