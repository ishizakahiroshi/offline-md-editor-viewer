import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const htmlPath = new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url);
const html = fs.readFileSync(htmlPath, "utf8");

function extractFunction(name) {
  const signature = new RegExp(`function\\s+${name}\\s*\\(`);
  const match = signature.exec(html);
  assert.ok(match, `source function not found: ${name}`);
  const functionStart = html.slice(Math.max(0, match.index - 6), match.index) === "async "
    ? match.index - 6
    : match.index;
  const bodyMarker = html.indexOf(") {", match.index + match[0].length);
  assert.notEqual(bodyMarker, -1, `source function has no body: ${name}`);
  const bodyStart = bodyMarker + 2;
  let depth = 0;
  let state = "code";
  let quote = "";
  for (let index = bodyStart; index < html.length; index += 1) {
    const ch = html[index];
    const next = html[index + 1];
    if (state === "line-comment") {
      if (ch === "\n") state = "code";
      continue;
    }
    if (state === "block-comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        index += 1;
      }
      continue;
    }
    if (state === "quote") {
      if (ch === "\\") index += 1;
      else if (ch === quote) state = "code";
      continue;
    }
    if (ch === "/" && next === "/") {
      state = "line-comment";
      index += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "block-comment";
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      state = "quote";
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return html.slice(functionStart, index + 1);
    }
  }
  assert.fail(`source function has unbalanced braces: ${name}`);
}

// Same brace-balancing walk as extractFunction, but for an inline
// addEventListener("click", () => { ... }) body that has no function name to
// anchor on. startMarker must end at the body's opening "{".
function extractBracedBlock(startMarker) {
  const markerIndex = html.indexOf(startMarker);
  assert.ok(markerIndex !== -1, `block start not found: ${startMarker}`);
  const bodyStart = markerIndex + startMarker.length;
  let depth = 1;
  let state = "code";
  let quote = "";
  for (let index = bodyStart; index < html.length; index += 1) {
    const ch = html[index];
    const next = html[index + 1];
    if (state === "line-comment") {
      if (ch === "\n") state = "code";
      continue;
    }
    if (state === "block-comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        index += 1;
      }
      continue;
    }
    if (state === "quote") {
      if (ch === "\\") index += 1;
      else if (ch === quote) state = "code";
      continue;
    }
    if (ch === "/" && next === "/") {
      state = "line-comment";
      index += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "block-comment";
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      state = "quote";
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return html.slice(bodyStart, index);
    }
  }
  assert.fail(`block has unbalanced braces: ${startMarker}`);
}

const statusMessages = [];
const context = {
  console,
  isTauri: false,
  directoryStartupGeneration: 0,
  directoryStartupOwner: "initial",
  DIRECTORY_STORE_NAME: "handles",
  LAST_DIRECTORY_KEY: "lastDirectory",
  t: (_group, key) => key,
  setStatus: (message, error) => statusMessages.push({ message, error }),
  sortDirectoryFiles: () => {},
  renderFileList: () => {},
  appendExternalDropResult: (_targetEntry, _targetHandle, result) => !!result,
  copyWebkitEntryToHandle: async (entry) => {
    if (entry.name === "broken") throw new Error("fixture copy failure");
    return entry.name === "skipped" ? null : { kind: "file", name: entry.name, fileHandle: {} };
  },
  invokeTauri: async () => {},
  openDirectoryDb: async () => null,
};

for (const name of [
  "beginDirectoryStartupIntent",
  "isDirectoryStartupIntentCurrent",
  "isTerminalDirectoryHandleError",
  "snapshotDataTransfer",
  "getDroppedDirectoryFiles",
  "writeFileHandleBytes",
  "copyExternalDropItemsToHandle",
  "webDirectoryEntryExists",
  "fsRenameEntry",
  "withDirectoryDb",
  "readDirectoryStore",
  "writeDirectoryStore",
]) {
  const code = extractFunction(name);
  vm.runInNewContext(`${code}\nthis[${JSON.stringify(name)}] = ${name};`, context);
}

const restoreIntent = context.beginDirectoryStartupIntent("restore");
const explicitIntent = context.beginDirectoryStartupIntent("open-file");
assert.equal(context.isDirectoryStartupIntentCurrent(restoreIntent), false, "explicit open invalidates pending restore");
assert.equal(context.isDirectoryStartupIntentCurrent(explicitIntent), true, "latest startup intent remains current");
assert.equal(context.isTerminalDirectoryHandleError({ name: "NotFoundError" }), true);
assert.equal(context.isTerminalDirectoryHandleError({ name: "NotAllowedError" }), false, "permission denial is retryable");

let fileGetterCalls = 0;
let entryGetterCalls = 0;
let handleGetterCalls = 0;
const droppedFile = { name: "note.md", size: 0 };
const droppedEntry = { isDirectory: true, name: "notes" };
const droppedHandle = { kind: "directory", name: "notes" };
const rawItem = {
  kind: "file",
  type: "text/markdown",
  getAsFile() {
    fileGetterCalls += 1;
    return droppedFile;
  },
  webkitGetAsEntry() {
    entryGetterCalls += 1;
    return droppedEntry;
  },
  getAsFileSystemHandle() {
    handleGetterCalls += 1;
    return Promise.resolve(droppedHandle);
  },
};
const transfer = context.snapshotDataTransfer({
  items: [rawItem],
  files: [droppedFile],
  types: ["Files"],
});
rawItem.getAsFile = () => { throw new Error("protected mode"); };
rawItem.webkitGetAsEntry = () => { throw new Error("protected mode"); };
rawItem.getAsFileSystemHandle = () => Promise.reject(new Error("protected mode"));
assert.equal(fileGetterCalls, 1, "File is captured before any await");
assert.equal(entryGetterCalls, 1, "webkit entry is captured before any await");
assert.equal(handleGetterCalls, 1, "FileSystemHandle promise is started before any await");
context.collectDirectoryHandleFiles = async (handle) => [{ kind: "file", name: `${handle.name}.md` }];
context.collectWebkitEntryFiles = async (entry) => [{ kind: "file", name: `${entry.name}.md` }];
const droppedDirectory = await context.getDroppedDirectoryFiles(transfer.items[0]);
assert.equal(droppedDirectory.name, "notes", "drop uses the pre-await handle snapshot");

let closed = 0;
let aborted = 0;
await context.writeFileHandleBytes({
  async createWritable() {
    return {
      async write() {},
      async close() { closed += 1; },
      async abort() { aborted += 1; },
    };
  },
}, new Uint8Array([1]));
assert.equal(closed, 1, "successful writes close exactly once");
await assert.rejects(
  context.writeFileHandleBytes({
    async createWritable() {
      return {
        async write() { throw new Error("write failure"); },
        async close() { throw new Error("close must not commit failure"); },
        async abort() { aborted += 1; },
      };
    },
  }, new Uint8Array([2])),
  /write failure/
);
assert.equal(aborted, 1, "failed writes use best-effort abort");

statusMessages.length = 0;
const copyResult = await context.copyExternalDropItemsToHandle([
  { entry: { name: "ok" } },
  { entry: { name: "broken" } },
  { entry: null },
], { requestPermission: async () => "granted" }, null);
assert.equal(copyResult.processed, 1);
assert.equal(copyResult.failed, 1);
assert.equal(copyResult.skipped, 1);
assert.equal(copyResult.permissionDenied, false);
assert.equal(statusMessages.at(-1).message, "externalDropCopyPartial", "partial drop never reports all-success text");

statusMessages.length = 0;
const emptyCopyResult = await context.copyExternalDropItemsToHandle([{ entry: null }], { requestPermission: async () => "granted" }, null);
assert.equal(emptyCopyResult.processed, 0);
assert.equal(statusMessages.at(-1).message, "externalDropCopyNone", "zero-item drop does not report copied");

let createTrueCalls = 0;
const existingParent = {
  async getFileHandle(_name, options) {
    if (options && options.create === true) createTrueCalls += 1;
    return {};
  },
  async getDirectoryHandle() {
    throw { name: "NotFoundError" };
  },
};
assert.equal(await context.webDirectoryEntryExists(existingParent, "existing.md"), true);
await assert.rejects(
  context.fsRenameEntry({
    name: "old.md",
    fileHandle: { async getFile() { return { size: 3, async arrayBuffer() { return new ArrayBuffer(3); } }; } },
    parentDirectoryHandle: existingParent,
  }, "existing.md"),
  /ALREADY_EXISTS/
);
assert.equal(createTrueCalls, 0, "rename collision is rejected before create:true");

// Tree move / copy / rename / external drop must hand the File (Blob) straight to
// the writable instead of loading the whole file with arrayBuffer() first.
function makeStreamOnlyFile(label) {
  return {
    label,
    size: 5,
    slice: (start, end) => new Blob(["bytes"]).slice(start, end),
    async arrayBuffer() { throw new Error(`whole-file arrayBuffer() used for ${label}`); },
  };
}

function makeRecordingFileHandle(name, writes, options = {}) {
  const handle = {
    name,
    async createWritable() {
      return {
        async write(data) {
          if (options.failWrite) throw new Error("fixture write failure");
          writes.push({ name, data });
        },
        async close() {},
        async abort() {},
      };
    },
    async getFile() { return writes.find(item => item.name === name)?.data ?? new Blob([]); },
    async isSameEntry(other) { return other === handle; },
  };
  return handle;
}

const copyContext = {
  console,
  isTauri: false,
  MAX_FILE_BYTES: 64 * 1024 * 1024,
  resolveUniqueWebName: async (_parent, name) => name,
  getFileFromEntry: async (entry) => entry.file,
  readEntriesBatch: async () => [],
};
for (const name of [
  "readSaveTarget", "equalFileBytes", "isSameBrowserHandle", "removeVerifiedMoveSource",
  "writeFileHandleBytes",
  "copyFileHandleToDirectory",
  "copyDirectoryContents",
  "copyWebkitEntryToHandle",
  "webDirectoryEntryExists",
  "fsRenameEntry",
]) {
  const code = extractFunction(name);
  vm.runInNewContext(`${code}\nthis[${JSON.stringify(name)}] = ${name};`, copyContext);
}

const copyWrites = [];
const copyParent = {
  async getFileHandle(name) { return makeRecordingFileHandle(name, copyWrites); },
  async removeEntry() {},
};
const copiedSource = makeStreamOnlyFile("copy");
await copyContext.copyFileHandleToDirectory({ async getFile() { return copiedSource; } }, copyParent, "copy.bin");
assert.equal(copyWrites.at(-1)?.data, copiedSource, "file copy streams the source File");

const childSource = makeStreamOnlyFile("child");
await copyContext.copyDirectoryContents({
  async *values() {
    yield { kind: "file", name: "child.bin", async getFile() { return childSource; } };
  },
}, copyParent);
assert.equal(copyWrites.at(-1)?.data, childSource, "folder copy streams each child File");

const droppedSource = makeStreamOnlyFile("drop");
await copyContext.copyWebkitEntryToHandle({ isFile: true, name: "drop.bin", file: droppedSource }, copyParent);
assert.equal(copyWrites.at(-1)?.data, droppedSource, "external drop streams the dropped File");

function makeRenameParent(options = {}) {
  const parent = { removed: [], writes: [], created: null };
  parent.getFileHandle = async (name, opts) => {
    if (opts && opts.create === true) {
      parent.created = makeRecordingFileHandle(name, parent.writes, options);
      return parent.created;
    }
    if (parent.source?.name === name) return parent.source;
    if (parent.created && parent.created.name === name) return parent.created;
    throw { name: "NotFoundError" };
  };
  parent.getDirectoryHandle = async () => { throw { name: "NotFoundError" }; };
  parent.removeEntry = async (name) => { parent.removed.push(name); };
  return parent;
}

const renameSource = makeStreamOnlyFile("rename");
const renameParent = makeRenameParent();
renameParent.source = { name: "old.bin", async getFile() { return renameSource; } };
await copyContext.fsRenameEntry({
  name: "old.bin",
  fileHandle: renameParent.source,
  parentDirectoryHandle: renameParent,
}, "new.bin");
assert.equal(renameParent.writes.at(-1)?.data, renameSource, "rename streams the source File");
assert.deepEqual(renameParent.removed, ["old.bin"], "successful rename removes only the old name");

const failedRenameParent = makeRenameParent({ failWrite: true });
await assert.rejects(
  copyContext.fsRenameEntry({
    name: "old.bin",
    fileHandle: { async getFile() { return makeStreamOnlyFile("failed-rename"); } },
    parentDirectoryHandle: failedRenameParent,
  }, "new.bin"),
  /fixture write failure/
);
assert.deepEqual(failedRenameParent.removed, ["new.bin"], "failed rename removes the empty new name and keeps the original");

let dbClosed = 0;
const fakeDb = { close() { dbClosed += 1; } };
context.openDirectoryDb = async () => fakeDb;
await assert.rejects(context.withDirectoryDb(async () => { throw new Error("transaction failure"); }), /transaction failure/);
assert.equal(dbClosed, 1, "IndexedDB connection closes after operation failure");

function makeTransaction(result) {
  const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
  const request = { result: undefined, error: null, onsuccess: null, onerror: null };
  const store = {
    get() {
      queueMicrotask(() => {
        request.result = result;
        request.onsuccess?.();
        queueMicrotask(() => tx.oncomplete?.());
      });
      return request;
    },
    put() {
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
      return request;
    },
    delete() {
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
      return request;
    },
  };
  tx.objectStore = () => store;
  return tx;
}
const readDb = { transaction: () => makeTransaction({ kind: "directory" }) };
assert.deepEqual(await context.readDirectoryStore(readDb), { kind: "directory" }, "directory read waits for request and transaction completion");
const writeDb = { transaction: () => makeTransaction(undefined) };
assert.equal(await context.writeDirectoryStore(writeDb, { kind: "directory" }), true, "directory write waits for transaction completion");

const documentManagerContext = { Map };
vm.runInNewContext(`
  ${extractFunction("createDocumentState")}
  const documentStates = new Map();
  let activeDocumentId = "document-a";
  documentStates.set("document-a", createDocumentState("document-a", { text: "A" }));
  documentStates.set("document-b", createDocumentState("document-b", { text: "B" }));
  ${extractFunction("getDocumentState")}
  ${extractFunction("beginFileLoad")}
  ${extractFunction("isFileLoadCurrent")}
  this.manager = {
    beginFileLoad,
    isFileLoadCurrent,
    switchActive(id) { activeDocumentId = id; },
    close(id) {
      const state = documentStates.get(id);
      state.closed = true;
      state.loadGeneration += 1;
      state.buffer = null;
      documentStates.delete(id);
    },
    get(id) { return documentStates.get(id); }
  };
`, documentManagerContext);
const loadA = documentManagerContext.manager.beginFileLoad("document-a");
documentManagerContext.manager.switchActive("document-b");
assert.equal(documentManagerContext.manager.isFileLoadCurrent(loadA), true, "switching documents keeps A's load scoped to A");
assert.equal(documentManagerContext.manager.get("document-b").text, "B", "switching does not replace B with A state");
documentManagerContext.manager.close("document-a");
assert.equal(documentManagerContext.manager.isFileLoadCurrent(loadA), false, "closing A invalidates A's delayed load");
assert.equal(documentManagerContext.manager.get("document-b").text, "B", "a closed document load cannot overwrite B");

const savedWrites = [];
const saveContext = {
  activeDocumentId: "document-a",
  source: { value: "A edited" },
  encodingSelect: { value: "utf-8" },
  bomCheckbox: { checked: false },
  lineEndingSelect: { value: "lf" },
  isTauri: false,
  supportsFsAccess: true,
  downloadDocument: () => assert.fail("a browser that can save directly must not download"),
  openConfirmDialog: async () => true,
  t: (_group, key) => key,
  setStatus: () => {},
  setEncodingSelectValue: () => {},
  setDirtyState: () => {},
  ensureWritableHandle: async () => ({ handle: saveHandleA, existing: true }),
  readSaveTarget: async () => new ArrayBuffer(0),
  rememberVersion: async () => {},
  rememberDocumentAsRecent: () => {},
  setAppDocumentTitle: () => {},
  renderDocumentTabs: () => {},
  editingText: key => key,
  detectEncodingLoss: () => false,
  hasUnreadableBytes: () => false,
  isSaveStateVisible: () => false,
  getSaveStateLabel: state => state.unsaved ? "still unsaved" : "saved",
  equalFileBytes: (a, b) => Buffer.from(a).equals(Buffer.from(b)),
  showSavedNotice: () => {},
  removeNotice: () => {},
  encodeFileContent: (text) => new TextEncoder().encode(text),
  writeFileHandleBytes: async (handle, bytes) => { savedWrites.push({ handle, text: new TextDecoder().decode(bytes) }); },
};
const saveHandleA = { requestPermission: async () => "granted" };
saveContext.documentStates = new Map([
  ["document-a", { id: "document-a", text: "A edited", encoding: "utf-8", bom: false, lineEnding: "lf", handle: saveHandleA, readOnly: false, closed: false, unsaved: true }],
  ["document-b", { id: "document-b", text: "B edited", handle: { requestPermission: async () => "granted" }, readOnly: false, closed: false, unsaved: true }],
]);
saveContext.getDocumentState = (id = saveContext.activeDocumentId) => saveContext.documentStates.get(id) || null;
vm.runInNewContext(`${extractFunction("createSaveError")}\nthis.createSaveError = createSaveError;`, saveContext);
for (const name of ["getSaveSnapshot", "isSaveSnapshotCurrent", "writeSaveTarget", "createLastSave", "canUndoLastSave", "saveFile"]) {
  vm.runInNewContext(`${extractFunction(name)}\nthis.${name} = ${name};`, saveContext);
}
const saveA = saveContext.saveFile();
saveContext.activeDocumentId = "document-b";
saveContext.source.value = "B edited";
await saveA;
assert.equal(savedWrites.length, 1, "one save writes one document");
assert.equal(savedWrites[0].handle, saveHandleA, "a pending save keeps A's handle after switching to B");
assert.equal(savedWrites[0].text, "A edited", "a pending save keeps A's captured text");
assert.equal(saveContext.documentStates.get("document-a").unsaved, false, "saved A becomes clean");
assert.equal(saveContext.documentStates.get("document-b").unsaved, true, "saving A does not mark B clean");

// BUG-SAVE-SYNC-CONFIRM-001: 保存の途中に残した確認は、同期 window.confirm へ戻さないこと。
// Tauri webview ではネイティブモーダルとして出て webview と IPC を止めるため、
// close guard と同じ openConfirmDialog へ統一してある（BUG-CLOSEGUARD-SYNC-CONFIRM-002 と同方針）。
{
  const saveSource = extractFunction("saveFile");
  for (const question of [
    /await openConfirmDialog\("", t\("status", "unreadableBytesWarning"\)\)/,
    /warningMessage = \(t\("status", "encodingLossWarning"\)[\s\S]*await openConfirmDialog\("", warningMessage\)/,
    /await openConfirmDialog\("", question\)/,
    /await openConfirmDialog\("", t\("status", "saveHint"\)/,
    /await openConfirmDialog\("", editingText\("historyFail"\)/,
  ]) {
    assert.match(saveSource, question, "the questions that remain use the project dialog");
  }
  assert.equal(saveSource.match(/openConfirmDialog\(/g).length, 5, "saving asks nothing else");
  assert.doesNotMatch(
    saveSource,
    /(?:window\.|[^.\w])confirm\s*\(/,
    "the questions while saving do not fall back to the synchronous native confirm"
  );
}

// An edit made while the file picker or disk writer is waiting must survive.
saveContext.source.value = "B before";
const b = saveContext.documentStates.get("document-b");
Object.assign(b, { text: "B before", encoding: "utf-8", bom: false, lineEnding: "lf" });
saveContext.ensureWritableHandle = async () => ({ existing: true, handle: b.handle });
let releaseWrite;
const waiting = new Promise(resolve => {
  saveContext.writeFileHandleBytes = () => new Promise(finish => { releaseWrite = finish; resolve(); });
});
const messages = [];
saveContext.setStatus = text => { messages.push(text); };
const pendingSave = saveContext.saveFile();
await waiting;
await assert.rejects(saveContext.saveFile(), { message: "stale", code: "SAVE_IN_PROGRESS" });
saveContext.source.value = "B newer";
releaseWrite();
await pendingSave;
assert.equal(b.text, "B newer");
assert.equal(b.baselineText, "B before");
assert.equal(b.unsaved, true);
assert.equal(messages.at(-1), "still unsaved", "the message does not claim that the newer text was saved");

// A failed recovery write must permit cancel without changing the file or baseline.
const disk = new TextEncoder().encode("B before").buffer;
b.buffer = disk;
saveContext.readSaveTarget = async () => disk;
saveContext.rememberVersion = async () => { throw Error("Quota"); };
saveContext.openConfirmDialog = async (_title, text) => !text.includes("Quota");
saveContext.writeFileHandleBytes = () => assert.fail("canceled recovery write modified file");
await saveContext.saveFile();
assert.equal(b.unsaved, true);
assert.equal(b.saveInProgress, false);
saveContext.readSaveTarget = async () => new TextEncoder().encode("changed by another editor").buffer;
await assert.rejects(saveContext.saveFile(), { message: "conflict", code: "FILE_CHANGED" });
assert.equal(b.baselineText, "B before");
// The desktop edition reports a deleted file as null: say that it is gone instead of creating it.
saveContext.readSaveTarget = async () => null;
await assert.rejects(saveContext.saveFile(), { message: "saveCauseNotFound", code: "FILE_NOT_FOUND" });
assert.equal(b.baselineText, "B before");
assert.equal(b.unsaved, true);
saveContext.readSaveTarget = async () => new TextEncoder().encode("changed by another editor").buffer;
// Refusing the browser's permission question is a failure too, not a silent return.
const grantB = b.handle.requestPermission;
b.handle.requestPermission = async () => "denied";
await assert.rejects(saveContext.saveFile(), { message: "saveCausePermission", code: "PERMISSION_DENIED" });
assert.equal(b.unsaved, true);
assert.equal(b.saveInProgress, false);
b.handle.requestPermission = grantB;

// A Save As picker can return another handle for the file already open.
const pickerClone = { requestPermission: async () => "granted" };
b.handle.isSameEntry = async candidate => candidate === pickerClone;
saveContext.window = { showSaveFilePicker: async () => pickerClone };
saveContext.getSuggestedSaveName = () => "fixture.md";
saveContext.refillPickedFile = async () => {};
vm.runInNewContext(extractFunction("ensureWritableHandle"), saveContext);
{
  const questions = [];
  saveContext.openConfirmDialog = async (_title, text) => { questions.push(text); return false; };
  await saveContext.saveFile({ forcePick: true });
  assert.deepEqual(questions, ["changedElsewhereConfirm"], "saving over a file another app changed asks first");
  assert.equal(b.baselineText, "B before", "declining keeps the document as it was");
  assert.equal(b.unsaved, true);
  assert.equal(b.saveInProgress, false);
}

// The browser's save dialog empties the chosen file before it returns the handle. Choosing the
// file that is already open must still save, and must never leave that file empty.
{
  const bytes = text => new TextEncoder().encode(text);
  const makePicker = ({ onDisk, opened = onDisk, answers = {}, isTauri = false, readOpened = true } = {}) => {
    const file = { data: bytes(onDisk), writes: [], failWrites: 0 };
    const log = [];
    const questions = [];
    const statuses = [];
    const makeHandle = (target, name, readable = true) => ({
      name,
      target,
      isSameEntry: async other => other.target === target,
      requestPermission: async () => "granted",
      getFile: async () => {
        if (!readable) throw Object.assign(new Error("not allowed"), { name: "NotAllowedError" });
        log.push("read " + name);
        const data = target.data.slice();
        return { size: data.length, arrayBuffer: async () => data.buffer };
      },
      createWritable: async () => {
        if (target.failWrites > 0) {
          target.failWrites -= 1;
          throw Object.assign(new Error("locked"), { name: "NoModificationAllowedError" });
        }
        let pending = null;
        return {
          write: async data => { pending = new Uint8Array(data).slice(); },
          close: async () => { target.data = pending; target.writes.push(new TextDecoder().decode(pending)); },
          abort: async () => {},
        };
      },
    });
    const other = { data: bytes("other file"), writes: [], failWrites: 0 };
    const picked = { target: file };
    const state = {
      id: "doc", name: "note.md", text: "my text", encoding: "utf-8", bom: false, lineEnding: "lf",
      handle: makeHandle(file, "note.md", readOpened), buffer: bytes(opened).buffer, baselineText: opened,
      readOnly: false, closed: false, unsaved: true, hasContent: true,
    };
    const context = vm.createContext({
      TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Error, Promise, isTauri,
      downloadDocument: () => assert.fail("a browser that can save directly must not download"),
      MAX_FILE_BYTES: 64 * 1024 * 1024, supportsFsAccess: true, activeDocumentId: "doc",
      source: { value: state.text }, encodingSelect: { value: "utf-8" },
      bomCheckbox: { checked: false }, lineEndingSelect: { value: "lf" },
      getDocumentState: id => (id === undefined || id === "doc") && !state.closed ? state : null,
      openConfirmDialog: async (_title, text) => {
        questions.push({ text, onDisk: new TextDecoder().decode(file.data) });
        return Object.entries(answers).find(([key]) => text.includes(key))?.[1] ?? true;
      },
      t: (_group, key) => key, editingText: key => key,
      setStatus: (text, level) => { statuses.push({ text, level }); },
      setEncodingSelectValue: () => {}, setAppDocumentTitle: () => {}, renderDocumentTabs: () => {},
      setDirtyState: dirty => { state.unsaved = dirty; },
      detectEncodingLoss: () => { log.push("check characters"); return false; },
      isSaveStateVisible: () => context.barVisible, barVisible: true, getSaveStateLabel: () => "label",
      showSavedNotice: state => { context.savedNotice = state; }, removeNotice: kind => { log.push("remove " + kind); },
      showNotice: notice => { context.notice = { kind: notice.kind, title: notice.title(), text: notice.text() }; },
      decodeMarkdownBuffer: buffer => ({ text: new TextDecoder().decode(buffer) }),
      getSaveErrorCode: err => err.code, describeSaveError: err => err.message, getSaveErrorDetails: () => "",
      getDocumentTabLabel: state => state.name, syncDirectorySelectionForDocument: () => { log.push("tree"); },
      focusSourceAfterSave: () => { log.push("focus text"); },
      rememberVersion: async (_handle, original) => { context.remembered = new TextDecoder().decode(original); },
      window: {
        showSaveFilePicker: async () => {
          log.push("dialog");
          context.statusInDialog = statuses.at(-1);
          picked.target.data = new Uint8Array(0);
          return makeHandle(picked.target, picked.target === file ? "note.md" : "other.md");
        },
      },
    });
    for (const name of ["applyLineEnding", "encodeFileContent", "equalFileBytes", "createSaveError", "readSaveTarget",
      "decodeBuffer", "hasUnreadableBytes", "writeFileHandleBytes", "writeSaveTarget", "getSuggestedSaveName", "refillPickedFile",
      "ensureWritableHandle", "createLastSave", "canUndoLastSave", "queueFileWork", "undoLastSave", "putBackLastSave",
      "getSaveSnapshot", "isSaveSnapshotCurrent", "saveFile"]) {
      vm.runInContext(extractFunction(name), context);
    }
    return { context, state, file, other, picked, log, questions, statuses,
      onDisk: () => new TextDecoder().decode(file.data) };
  };

  // Save writes to the open file without asking anything.
  const usual = makePicker({ onDisk: "opened text" });
  assert.equal(await usual.context.saveFile(), true);
  assert.deepEqual(usual.questions, [], "an ordinary save asks nothing");
  assert.equal(usual.onDisk(), "my text");
  assert.equal(usual.state.unsaved, false);
  assert.equal(Math.abs(Date.now() - usual.state.savedAt) < 60_000, true, "the time of the save is kept");

  // The file is what was opened: saved without another question.
  const same = makePicker({ onDisk: "opened text" });
  await same.context.saveFile({ forcePick: true });
  assert.equal(same.onDisk(), "my text", "Save As over the open file saves the written text");
  assert.equal(same.state.unsaved, false, "the document is clean after that save");
  assert.equal(new TextDecoder().decode(same.state.buffer), "my text");
  assert.deepEqual(same.questions, [], "the browser's dialog already asked, so the app does not ask again");
  assert.equal(same.context.remembered, "opened text", "the save history gets the content from before the dialog");
  assert.equal(same.log.indexOf("check characters") < same.log.indexOf("dialog"), true,
    "the lost-characters question comes before the dialog empties the file");

  // Another app changed the file: ask, and keep that app's content when the answer is no.
  const declined = makePicker({ onDisk: "other app", opened: "opened text", answers: { changedElsewhereConfirm: false } });
  await declined.context.saveFile({ forcePick: true });
  assert.deepEqual(declined.questions, [{ text: "changedElsewhereConfirm", onDisk: "other app" }],
    "the file is not empty even while the question is open");
  assert.equal(declined.onDisk(), "other app", "declining keeps the other app's content byte for byte");
  assert.equal(declined.state.unsaved, true, "the written text stays unsaved");
  assert.equal(declined.state.saveInProgress, false);

  const accepted = makePicker({ onDisk: "other app", opened: "opened text" });
  await accepted.context.saveFile({ forcePick: true });
  assert.equal(accepted.onDisk(), "my text", "accepting writes the text on screen");
  assert.equal(accepted.context.remembered, "other app", "the save history gets the other app's content");

  // The history cannot be written and the user stops there.
  const noHistory = makePicker({ onDisk: "opened text", answers: { historyFail: false } });
  noHistory.context.rememberVersion = async () => { throw new Error("Quota"); };
  await noHistory.context.saveFile({ forcePick: true });
  assert.equal(noHistory.questions.length, 1);
  assert.equal(noHistory.onDisk(), "opened text", "stopping at the history question does not leave the file empty");
  assert.equal(noHistory.state.unsaved, true);

  // The save itself fails after the dialog.
  const failedWrite = makePicker({ onDisk: "opened text" });
  const writeOnce = failedWrite.context.writeFileHandleBytes;
  failedWrite.context.writeFileHandleBytes = async (handle, data, expected) => {
    if (new TextDecoder().decode(data) === "my text") throw new Error("disk full");
    return writeOnce(handle, data, expected);
  };
  await assert.rejects(failedWrite.context.saveFile({ forcePick: true }), /disk full/);
  assert.equal(failedWrite.onDisk(), "opened text", "a failed save does not leave the file empty");

  // The content cannot be put back: say so, keep the document unsaved, and let the next save through.
  const locked = makePicker({ onDisk: "opened text" });
  locked.state.unsaved = false;
  locked.file.failWrites = 1;
  await assert.rejects(locked.context.saveFile({ forcePick: true }), /originalEmptied/);
  assert.equal(locked.onDisk(), "");
  assert.equal(locked.state.unsaved, true, "a document whose file was emptied counts as unsaved");
  await locked.context.saveFile();
  assert.equal(locked.onDisk(), "my text", "saving again after that message works");
  assert.equal(locked.state.unsaved, false);

  // The current content cannot be read (no permission yet): the content from opening stands in for it.
  const unreadable = makePicker({ onDisk: "opened text", readOpened: false, answers: { historyFail: false } });
  unreadable.context.rememberVersion = async () => { throw new Error("Quota"); };
  await unreadable.context.saveFile({ forcePick: true });
  assert.equal(unreadable.onDisk(), "opened text", "the opened content is put back when the file could not be read");

  // Another file: its earlier content is gone, so the app says that while the dialog is open.
  const different = makePicker({ onDisk: "opened text" });
  different.picked.target = different.other;
  await different.context.saveFile({ forcePick: true });
  assert.deepEqual(different.context.statusInDialog, { text: "pickReplacesContent", level: "loading" },
    "the note stays until the dialog closes");
  assert.equal(different.onDisk(), "opened text", "the open file is not touched");
  assert.equal(new TextDecoder().decode(different.other.data), "my text");
  assert.equal(different.state.name, "other.md", "the document now belongs to the chosen file");

  const canceled = makePicker({ onDisk: "opened text" });
  canceled.context.window.showSaveFilePicker = async () => { throw Object.assign(new Error("closed"), { name: "AbortError" }); };
  await canceled.context.saveFile({ forcePick: true });
  assert.deepEqual(canceled.statuses.at(-1), { text: "saveCanceled", level: false }, "closing the dialog replaces the note");

  // Reading a file on a slow drive can outlast the click that allows the dialog: ask for another one.
  for (const [answer, dialogs, expected] of [[true, 1, "my text"], [false, 0, "opened text"]]) {
    const slow = makePicker({ onDisk: "opened text", answers: { askPickTarget: answer } });
    slow.context.window.navigator = { userActivation: { isActive: false } };
    await slow.context.saveFile({ forcePick: true });
    assert.deepEqual(slow.questions.map(question => question.text), ["askPickTarget"]);
    assert.equal(slow.log.filter(entry => entry === "dialog").length, dialogs);
    assert.equal(slow.onDisk(), expected);
  }

  // Desktop edition: its dialog leaves the file alone, so nothing is read before it.
  const makeDesktop = ({ exists = true } = {}) => {
    const desktop = makePicker({ onDisk: "opened text", isTauri: true });
    const calls = [];
    const written = [];
    Object.assign(desktop.state.handle, { tauriPath: "C:\\notes\\note.md" });
    Object.assign(desktop.context, {
      TAURI_RAW_PATH_HEADER: "x-path",
      normalizePathForCompare: value => String(value).toLowerCase(),
      getTauriFileHandle: path => ({ name: "note.md", tauriPath: path }),
      getPathDirectoryName: () => "C:\\notes",
      encodeTauriPathHeader: value => value,
      hashFileBytes: async () => "hash",
      bytesToArrayBuffer: value => value,
      invokeTauri: async command => {
        calls.push(command);
        if (command === "desktop_save_file_dialog") return "C:\\notes\\note.md";
        if (command === "desktop_save_target_exists") return exists;
        return bytes("opened text").buffer;
      },
      invokeTauriRaw: async (command, data, headers) => {
        calls.push(command);
        written.push({ path: headers["x-path"], expected: headers["x-expected-version"], text: new TextDecoder().decode(data) });
      },
    });
    return { ...desktop, calls, written };
  };
  const desktop = makeDesktop();
  await desktop.context.saveFile({ forcePick: true });
  assert.deepEqual(desktop.calls, ["desktop_save_file_dialog", "desktop_save_target_exists", "desktop_read_file_bytes",
    "desktop_write_file_bytes"], "the desktop dialog comes before any read");
  assert.deepEqual(desktop.questions, [], "the Windows dialog already asked, so the app does not ask again");
  assert.equal(desktop.statuses.some(status => /pickReplacesContent/.test(status.text)), false,
    "the desktop edition does not show the browser's note");

  // Desktop edition, another file that has content: that content was never opened here, so ask first.
  for (const [answer, writes] of [[false, 0], [true, 1]]) {
    const another = makeDesktop();
    another.state.handle.tauriPath = "C:\\notes\\opened.md";
    another.context.t = (_group, key) => key === "saveHint" ? "overwrite {name}" : key;
    another.context.openConfirmDialog = async (title, text) => { another.questions.push({ title, text }); return answer; };
    await another.context.saveFile({ forcePick: true });
    assert.deepEqual(another.questions, [{ title: "", text: "overwrite note.md" }], "the question names the file");
    assert.equal(another.written.length, writes);
    assert.equal(another.state.unsaved, !answer);
  }

  // Desktop edition, the open file was deleted: Save stops, Save As to the same place creates it again.
  const deleted = makeDesktop({ exists: false });
  await assert.rejects(deleted.context.saveFile(), { code: "FILE_NOT_FOUND" });
  assert.deepEqual(deleted.written, [], "Save does not create the deleted file again");
  await deleted.context.saveFile({ forcePick: true });
  assert.deepEqual(deleted.written, [{ path: "C:\\notes\\note.md", expected: "new", text: "my text" }],
    "Save As to the same path creates the file again");
  assert.equal(deleted.state.unsaved, false);

  // "Undo save" puts back the file as it was before the last save, byte for byte. The text stays.
  const before = Uint8Array.of(0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xff, 0x62, 0x0a);
  const undone = makePicker({ onDisk: "" });
  undone.file.data = before.slice();
  Object.assign(undone.state, { buffer: before.slice().buffer, baselineText: "a\r\n\uFFFDb\n", encoding: "utf-8", bom: true, lineEnding: "crlf" });
  Object.assign(undone.context, { bomCheckbox: { checked: true }, lineEndingSelect: { value: "crlf" } });
  const save = async picker => { picker.state.unsaved = true; return picker.context.saveFile(); };
  assert.equal(await save(undone), true);
  assert.notDeepEqual(undone.file.data, before);
  assert.equal(undone.context.canUndoLastSave(), true);
  undone.context.source.value = undone.state.text = "typed after the save";
  await undone.context.undoLastSave();
  assert.deepEqual(undone.file.data, before, "BOM, CRLF and unreadable bytes come back exactly");
  assert.equal(undone.context.source.value, "typed after the save", "the text on screen is not touched");
  assert.deepEqual([undone.state.unsaved, undone.state.baselineText, undone.state.bom, undone.state.lineEnding, undone.state.savedAt],
    [true, "a\r\n\uFFFDb\n", true, "crlf", null]);
  assert.deepEqual(undone.statuses.at(-1), { text: "undoSaveDone", level: false });
  assert.equal(undone.log.at(-1), "focus text");
  assert.equal(undone.state.saveInProgress, false);
  assert.equal(undone.context.canUndoLastSave(), false, "only the last save can be undone");
  await undone.context.undoLastSave();
  assert.deepEqual(undone.file.data, before);
  assert.equal(await undone.context.saveFile(), true, "saving again after that is not refused");
  assert.equal(new TextDecoder().decode(undone.file.data), "typed after the save");

  // Another app wrote the file after the save: nothing is written, and the notice says why.
  const overtaken = makePicker({ onDisk: "opened text" });
  await overtaken.context.saveFile();
  overtaken.file.data = bytes("other app");
  await overtaken.context.undoLastSave();
  assert.equal(overtaken.onDisk(), "other app");
  assert.deepEqual(overtaken.context.notice, { kind: "undoFailed", title: "undoSaveNotDone", text: "undoSaveChanged" });
  assert.equal(overtaken.state.unsaved, false);
  assert.equal(overtaken.state.saveInProgress, false);
  // It does so between the check and the write, too.
  overtaken.file.data = bytes("my text");
  overtaken.context.notice = null;
  const lateWrite = overtaken.context.writeSaveTarget;
  overtaken.context.writeSaveTarget = (...args) => { overtaken.file.data = bytes("other app"); return lateWrite(...args); };
  await overtaken.context.undoLastSave();
  assert.equal(overtaken.onDisk(), "other app");
  assert.equal(overtaken.context.notice.text, "undoSaveChanged");

  assert.equal(overtaken.state.unsaved, false, "the file still has the text on screen, so nothing is unsaved");

  // While the file is being put back, the text on screen is in no file: closing must ask from the start.
  for (const typed of ["", "typed meanwhile"]) {
    const closing = makePicker({ onDisk: "opened text" });
    await closing.context.saveFile();
    const write = closing.context.writeSaveTarget;
    const during = [];
    closing.context.writeSaveTarget = async (...args) => {
      during.push(closing.state.unsaved);
      if (typed) closing.context.source.value = typed;
      if (during.length === 1) throw Object.assign(new Error("locked"), { code: "FILE_LOCKED" });
      return write(...args);
    };
    await closing.context.undoLastSave();
    assert.deepEqual(during, [true], "unsaved before the first byte is written");
    assert.equal(closing.state.unsaved, !!typed, "a failed write leaves the mark as it was, unless something was typed");
    assert.equal(closing.onDisk(), "my text");
    await closing.context.undoLastSave();
    assert.deepEqual([during, closing.state.unsaved, closing.onDisk()], [[true, true], true, "opened text"]);
  }

  // The encoding box is still a question while the app asks whether to read the file again:
  // saving keeps the encoding the document has.
  const asking = makePicker({ onDisk: "opened text" });
  asking.state.encodingChangeInProgress = true;
  Object.assign(asking.context, { source: { value: "日本" }, encodingSelect: { value: "shift_jis" },
    setEncodingSelectValue: () => assert.fail("the open question decides what the box shows") });
  assert.equal(await asking.context.saveFile(), true);
  assert.equal(asking.onDisk(), "日本", "written as UTF-8, not as the Shift_JIS that is only being considered");
  assert.deepEqual([asking.state.encoding, asking.state.unsaved], ["utf-8", false]);

  // Save As over the open file, which another app had changed: the other app's content comes back.
  const replaced = makePicker({ onDisk: "other app", opened: "opened text" });
  await replaced.context.saveFile({ forcePick: true });
  await replaced.context.undoLastSave();
  assert.equal(replaced.onDisk(), "other app");
  assert.equal(replaced.state.baselineText, "other app", "the unsaved changes are compared with that content");
  assert.equal(await replaced.context.saveFile(), true, "and it can be saved over again");

  // Nothing to go back to: an empty file, and another file the browser's dialog has just emptied.
  const empty = makePicker({ onDisk: "" });
  await empty.context.saveFile();
  assert.equal(empty.state.lastSave, null);
  const emptiedOther = makePicker({ onDisk: "opened text" });
  await emptiedOther.context.saveFile();
  assert.equal(emptiedOther.context.canUndoLastSave(), true);
  emptiedOther.picked.target = emptiedOther.other;
  await emptiedOther.context.saveFile({ forcePick: true });
  assert.equal(emptiedOther.context.canUndoLastSave(), false, "the earlier save belongs to another file");

  // Saving the same text once more does not take the undo away.
  const twice = makePicker({ onDisk: "opened text" });
  await twice.context.saveFile();
  await twice.context.saveFile({ forcePick: true });
  await twice.context.undoLastSave();
  assert.equal(twice.onDisk(), "opened text");

  // Read only, or closed and reloaded while the file is being read: nothing is written.
  for (const change of [state => { state.readOnly = true; }, state => { state.closed = true; }, state => { state.lastSave = null; }]) {
    const changed = makePicker({ onDisk: "opened text" });
    await changed.context.saveFile();
    const read = changed.context.readSaveTarget;
    changed.context.readSaveTarget = async handle => { const data = await read(handle); change(changed.state); return data; };
    await changed.context.undoLastSave();
    assert.equal(changed.onDisk(), "my text", String(change));
    assert.equal(changed.state.saveInProgress, false);
  }

  // Without the status bar on screen, the notice carries the button. A save that cannot be undone keeps the message.
  const hiddenBar = makePicker({ onDisk: "opened text" });
  hiddenBar.context.barVisible = false;
  await hiddenBar.context.saveFile();
  assert.equal(hiddenBar.context.savedNotice, hiddenBar.state);
  assert.deepEqual(hiddenBar.statuses.at(-1), { text: "", level: false });
  empty.context.barVisible = false;
  empty.file.data = new Uint8Array(0);
  empty.state.buffer = new ArrayBuffer(0);
  await empty.context.saveFile();
  assert.equal(empty.context.savedNotice, undefined);
  assert.deepEqual(empty.statuses.at(-1), { text: "saveDone", level: false });

  // Desktop edition: the same check, with the version that was saved.
  const makeDesktopFiles = async (contents, openPath, pickPath) => {
    const files = new Map(Object.entries(contents).map(([path, text]) => [path, bytes(text)]));
    const digest = data => Buffer.from(data).toString("base64");
    const desktop = makeDesktop();
    Object.assign(desktop.state, { directoryEntryPath: "opened.md", directoryEntryTauriPath: openPath, directoryRootPath: "C:\\root",
      directoryRootHandle: "C:\\root", directoryRootName: "root", name: openPath.split("\\").pop(),
      handle: { name: openPath.split("\\").pop(), tauriPath: openPath }, buffer: files.get(openPath).buffer });
    Object.assign(desktop.context, {
      getTauriFileHandle: path => ({ name: path.split("\\").pop(), tauriPath: path }),
      hashFileBytes: async data => digest(data),
      invokeTauri: async (command, args) => {
        if (command === "desktop_save_file_dialog") return pickPath;
        if (command === "desktop_save_target_exists") return files.has(args.path);
        return files.get(args.path).slice().buffer;
      },
      invokeTauriRaw: async (_command, data, headers) => {
        const path = headers["x-path"];
        assert.equal(headers["x-expected-version"], files.has(path) ? digest(files.get(path)) : "new");
        files.set(path, new Uint8Array(data).slice());
      },
    });
    return { ...desktop, read: path => new TextDecoder().decode(files.get(path)), write: (path, text) => files.set(path, bytes(text)) };
  };
  const opened = "C:\\root\\opened.md", other = "C:\\root\\other.md";
  const linked = await makeDesktopFiles({ [opened]: "opened text", [other]: "other file" }, opened, other);
  const link = { ...linked.state };
  await linked.context.saveFile({ forcePick: true });
  assert.deepEqual([linked.read(opened), linked.read(other), linked.state.name], ["opened text", "my text", "other.md"]);
  await linked.context.undoLastSave();
  assert.deepEqual([linked.read(opened), linked.read(other)], ["opened text", "other file"], "both files are as they were");
  for (const key of ["handle", "name", "directoryRootHandle", "directoryRootPath", "directoryRootName", "directoryEntryPath", "directoryEntryTauriPath", "buffer"]) {
    assert.equal(linked.state[key], link[key], "the document belongs to its earlier file again: " + key);
  }
  assert.equal(linked.log.includes("tree"), true, "the folder tree marks that file again");
  assert.equal(await linked.context.saveFile(), true);
  assert.deepEqual([linked.read(opened), linked.read(other)], ["my text", "other file"]);
  linked.write(opened, "other app");
  await linked.context.undoLastSave();
  assert.equal(linked.read(opened), "other app");
  assert.equal(linked.context.notice.text, "undoSaveChanged");
  // The first save of a new document to a new file has nothing to go back to.
  const created = await makeDesktopFiles({ [opened]: "" }, opened, "C:\\root\\new.md");
  Object.assign(created.state, { handle: null, buffer: null });
  await created.context.saveFile();
  assert.deepEqual([created.read("C:\\root\\new.md"), created.state.lastSave], ["my text", null]);
}

// Save failures are named by their cause. The desktop code, the browser's exception and the number
// Windows adds to its own message must all lead to the same text.
{
  const shown = [];
  const failure = vm.createContext({
    t: (_group, key) => key, editingText: key => key, ArrayBuffer,
    activeDocumentId: "doc", getDocumentState: id => ({ id, handle: { name: "doc.md" } }), getDocumentTabLabel: state => state.id,
    setStatus: text => assert.fail("a document in front uses the notice, not the toast: " + text), renderSaveState: () => {},
    removeNotice: () => {},
    showNotice: ({ kind, documentId, isError, title, text, details, actions }) => {
      shown.push({
        kind, documentId, isError: !!isError,
        title: title(),
        text: text ? text() : "",
        details: details || "",
        actions: Array.from(actions || [], action => action.label()),
      });
    },
  });
  const tableStart = html.indexOf("const SAVE_ERROR_NAMES = {");
  assert.notEqual(tableStart, -1, "save error table not found");
  vm.runInContext(html.slice(tableStart, html.indexOf("function createSaveError(", tableStart)), failure);
  for (const name of ["parseTauriErrorCode", "createSaveError", "getSaveErrorCode", "describeSaveError",
    "getSaveErrorDetails", "showExternalMissingNotice", "showExternalChangedConflictNotice", "reportSaveFailure"]) {
    vm.runInContext(extractFunction(name), failure);
  }
  const named = name => Object.assign(new Error("English text from the browser"), { name, code: 8 });
  const notice = (text, details) => ({
    kind: "saveFailed", documentId: "doc", isError: false, title: "saveNotDone", text, details,
    actions: ["saveAgain", "saveAs"],
  });
  const osError = number => `Der Prozess kann nicht auf die Datei zugreifen. (os error ${number})`;
  for (const [cause, text, errors] of [
    ["PERMISSION_DENIED", "saveCausePermission", [named("NotAllowedError")]],
    ["FILE_LOCKED", "saveCauseLocked", ["FILE_LOCKED: The file is in use", named("NoModificationAllowedError"), osError(5), osError(32), osError(33)]],
    ["FILE_NOT_FOUND", "saveCauseNotFound", ["FILE_NOT_FOUND: The file", named("NotFoundError"), osError(2), osError(3),
      failure.createSaveError("FILE_NOT_FOUND", "text")]],
    ["DISK_FULL", "saveCauseDiskFull", ["DISK_FULL: There is not", named("QuotaExceededError"), osError(39), osError(112)]],
    ["FILE_CHANGED", "conflict", ["FILE_CHANGED: File changed on disk.", failure.createSaveError("FILE_CHANGED", "text")]],
    ["NOT_AUTHORIZED", "saveCauseNotAuthorized", ["NOT_AUTHORIZED: Path is outside the authorized workspace folders."]],
  ]) {
    for (const error of errors) {
      assert.equal(failure.getSaveErrorCode(error), cause, `cause of ${error}`);
      assert.equal(failure.describeSaveError(error), text, `describeSaveError for ${error}`);
      failure.reportSaveFailure(error, "doc");
      // The untranslated text goes to the details; errors made by the page have none.
      const details = typeof error === "string" ? error : typeof error.code === "string" ? "" : `${error.name}: ${error.message}`;
      if (cause === "FILE_CHANGED") {
        assert.deepEqual(shown.pop(), {
          kind: "fileChanged", documentId: "doc", isError: true,
          title: "saveStoppedChangedElsewhere", text: "", details,
          actions: ["viewDiff", "useNewContent", "saveCopyAs", "overwriteWithYours"],
        }, `conflict notice for ${error}`);
      } else if (cause === "FILE_NOT_FOUND") {
        assert.deepEqual(shown.pop(), {
          kind: "fileChanged", documentId: "doc", isError: true,
          title: "fileMissingElsewhere", text: "", details,
          actions: ["saveAs"],
        }, `missing notice for ${error}`);
      } else {
        assert.deepEqual(shown.pop(), notice(text, details), `text for ${error}`);
      }
    }
  }
  // An unknown failure keeps its own text.
  for (const error of [new Error("Symbolic links are not supported."), "Symbolic links are not supported."]) {
    assert.equal(failure.getSaveErrorCode(error), "");
    failure.reportSaveFailure(error, "doc");
    assert.deepEqual(shown.pop(), notice("", "Symbolic links are not supported."));
  }
  // The file the browser emptied: what to do is on the notice itself, the browser's reason in the details.
  const emptied = Object.assign(failure.createSaveError("ORIGINAL_EMPTIED", "text"), { cause: named("NoModificationAllowedError") });
  failure.reportSaveFailure(emptied, "doc");
  assert.deepEqual(shown.pop(), notice("originalEmptied", "NoModificationAllowedError: English text from the browser"));

  // The save buttons, the shortcut, the closing tab and the notice all save through runSave,
  // so none of them can fail without the notice.
  assert.equal(html.match(/t\("status", "saveFailed"\)/g).length, 1, "save failures are shown in one place");
  assert.equal(html.match(/\bsaveFile\(/g).length, 2, "only runSave calls saveFile");
  assert.match(extractFunction("runSave"), /await saveFile\([\s\S]*catch \(err\) \{[\s\S]*reportSaveFailure\(err, documentId\);/);
  assert.match(html, /saveBtn\.addEventListener\("click", async \(\) => \{\s*const documentId = activeDocumentId;\s*if \(await runSave\(\{ documentId \}\)\) focusSourceAfterSave\(documentId\);/);
  assert.match(html, /saveAsBtn\.addEventListener\("click", \(\) => \{\s*runSave\(\{ forcePick: true \}\);/);
  assert.match(html, /runSave\(\{ forcePick: e\.shiftKey \}\);/);
  assert.match(extractFunction("requestCloseDocument"), /await runSave\(\{ documentId, showDocumentOnFailure: true \}\);/);
  assert.match(extractFunction("runSave"), /return queueFileWork\(state, save\);/);
  assert.match(extractFunction("undoLastSave"), /await queueFileWork\(state, /, "undo and save of one document take turns");
}

// A failed save stays above the text of its document until it is dismissed or a save succeeds.
{
  class FakeElement {
    constructor(tag) { Object.assign(this, { tag, children: [], parent: null, attributes: {}, listeners: {}, own: "", hidden: false }); }
    get textContent() { return this.own + this.children.map(child => typeof child === "string" ? child : child.textContent).join(""); }
    set textContent(value) { this.own = value; this.children = []; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    append(...nodes) { nodes.forEach(node => { if (typeof node !== "string") node.parent = this; this.children.push(node); }); }
    getClientRects() { return this.hidden ? [] : [{}]; }
    contains(node) { for (let item = node; item; item = item.parent) if (item === this) return true; return false; }
    remove() {
      this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
      if (this.contains(page.document.activeElement)) page.document.activeElement = page.document.body;
    }
    insertBefore(node, before) {
      node.parent = this;
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    }
    querySelectorAll(tag) {
      return this.children.filter(child => typeof child !== "string")
        .flatMap(child => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]);
    }
    focus() { page.document.activeElement = this; }
    click() { return this.listeners.click(); }
  }
  const saves = [];
  const toasts = [];
  let failWith = null;
  const docs = new Map(["a", "b"].map(id => [id, { id, notices: [], closed: false, unsaved: true }]));
  const page = vm.createContext({
    Promise, activeDocumentId: "a", appNotices: [], noticeArea: new FakeElement("div"), source: new FakeElement("textarea"),
    saveBtn: new FakeElement("button"),
    document: { createElement: tag => new FakeElement(tag), activeElement: null, body: new FakeElement("body") },
    t: (_group, key) => key, editingText: key => key,
    getDocumentState: (id = page.activeDocumentId) => docs.get(id) || null,
    getDocumentTabLabel: state => state.id + ".md", isDownloadCurrent: () => page.downloadCurrent,
    setUiTooltip: (element, text) => { element.tooltip = text; },
    setStatus: (text, level) => { toasts.push({ text, level }); },
    saveFile: async options => { saves.push({ ...options }); if (failWith) throw failWith; return true; },
    captureActiveDocumentState: () => {}, openDocumentCloseDialog: async () => "save",
    selectDocumentTab: id => { page.activeDocumentId = id; page.renderNotices(); },
    undoSaveBtn: { hidden: true }, saveStateText: { textContent: "" },
    saveStateGroup: { hidden: true, classList: { toggle: () => {} } },
    setDirtyState: dirty => { page.getDocumentState().unsaved = dirty; page.renderSaveState(); },
  });
  const tables = html.indexOf("const SAVE_ERROR_NAMES = {");
  vm.runInContext(html.slice(tables, html.indexOf("function createSaveError(", tables)), page);
  vm.runInContext(/const NOTICE_KINDS = \[.*\];/.exec(html)[0], page);
  for (const name of ["showNotice", "removeNotice", "getNoticeList", "createNoticeElement", "renderNotices",
    "formatClockTime", "getSavedAtLabel", "getSaveStateLabel", "renderSaveState", "showSavedNotice", "canUndoLastSave",
    "undoLastSave", "putBackLastSave", "readSaveTarget",
    "parseTauriErrorCode", "createSaveError", "getSaveErrorCode", "describeSaveError", "getSaveErrorDetails",
    "showExternalMissingNotice", "showExternalChangedConflictNotice",
    "reportSaveFailure", "focusSourceAfterSave", "runSave", "queueFileWork", "requestCloseDocument"]) {
    vm.runInContext(extractFunction(name), page);
  }
  const area = page.noticeArea;
  const button = (label, index = 0) => area.children[index].querySelectorAll("button")
    .find(item => item.textContent === label || item.tooltip === label);

  assert.equal(await page.runSave(), true);
  assert.deepEqual(saves.pop(), { documentId: "a", forcePick: false });
  assert.equal(area.children.length, 0, "a save that works leaves no notice");

  failWith = "FILE_LOCKED: The file is in use";
  assert.equal(await page.runSave(), false);
  assert.equal(area.children.length, 1, "a failed save leaves a notice");
  assert.equal(area.children[0].attributes.role, "alert");
  assert.deepEqual(area.children[0].querySelectorAll("button").map(item => item.textContent),
    ["saveAgain", "saveAs", "noticeDetails", "×"]);
  const [detailsText] = area.children[0].querySelectorAll("p");
  assert.equal(detailsText.hidden, true, "the untranslated text is hidden at first");
  assert.equal(detailsText.textContent, failWith);
  button("noticeDetails").click();
  assert.equal(detailsText.hidden, false, "Details shows it");
  assert.deepEqual(toasts, [], "nothing that disappears by itself is used");

  // Failing again keeps one notice, and the focus stays on the button that was pressed.
  button("saveAgain").focus();
  await button("saveAgain").click();
  assert.equal(area.children.length, 1);
  assert.equal(page.document.activeElement, button("saveAgain"));

  // Another tab does not show it. Its button still saves the document it belongs to.
  const again = button("saveAgain");
  page.selectDocumentTab("b");
  assert.equal(area.children.length, 0, "the notice belongs to its own document");
  page.selectDocumentTab("a");
  assert.equal(area.children.length, 1, "it is there again on return");
  page.selectDocumentTab("b");
  failWith = null;
  saves.length = 0;
  await again.click();
  assert.deepEqual(saves, [{ documentId: "a", forcePick: false }], "Save again saves the document that failed");
  assert.notEqual(page.document.activeElement, page.source, "another document in front keeps the focus where it is");
  page.selectDocumentTab("a");
  assert.equal(area.children.length, 0, "a save that works takes the notice away");

  failWith = new Error("unknown");
  await page.runSave();
  failWith = null;
  button("saveAs").focus();
  await button("saveAs").click();
  assert.deepEqual(saves.pop(), { documentId: "a", forcePick: true }, "Save As asks for a place");
  assert.equal(area.children.length, 0);
  assert.equal(page.document.activeElement, page.source, "typing can go on after that");

  // The Save button is disabled by the save it started. A part chosen in the meantime keeps the focus.
  // A button of a question that has just closed no longer counts.
  const search = new FakeElement("input");
  const answered = Object.assign(new FakeElement("button"), { hidden: true });
  for (const [focused, expected] of [[page.saveBtn, page.source], [page.document.body, page.source],
    [answered, page.source], [search, search]]) {
    focused.focus();
    page.focusSourceAfterSave("a");
    assert.equal(page.document.activeElement, expected);
  }
  page.saveBtn.focus();
  page.focusSourceAfterSave("b");
  assert.equal(page.document.activeElement, page.saveBtn, "a document that is not in front does not take the focus");

  // Closing a tab in the background: the document comes to the front with its notice.
  failWith = page.createSaveError("PERMISSION_DENIED", "text");
  assert.equal(await page.requestCloseDocument("b"), false);
  assert.equal(page.activeDocumentId, "b", "the document that could not be saved comes to the front");
  assert.equal(area.children[0].querySelectorAll("strong")[0].textContent, "saveNotDone");
  assert.match(area.children[0].textContent, /saveCausePermission/);
  assert.deepEqual(toasts, []);
  button("noticeClose").click();
  assert.equal(area.children.length, 0, "the notice can be dismissed");

  // Where saving is a download, the page cannot tell whether the file arrived: ask before closing.
  const closed = [];
  const questions = [];
  let answer = false;
  Object.assign(page, {
    documentStates: docs, renderDocumentTabs: () => {}, downloadCurrent: true,
    closeDocumentState: id => { closed.push(id); docs.delete(id); },
    openConfirmDialog: async (...args) => { questions.push(args); return answer; },
    saveFile: async options => { docs.get(options.documentId).download = { name: "copy.md" }; return "downloaded"; },
  });
  docs.set("c", { id: "c", notices: [], closed: false, unsaved: true });
  assert.equal(await page.requestCloseDocument("c"), false);
  assert.deepEqual(questions.splice(0), [["closeDocumentTab", "downloadCheckBeforeClose", "readingClose"]]);
  assert.deepEqual([closed.length, docs.get("c").unsaved], [0, true], "declining keeps the document open and unsaved");
  // Typed while the question was open: that part has not been downloaded, so the whole question starts again.
  answer = true;
  let closeQuestions = 0;
  page.downloadCurrent = false;
  page.openDocumentCloseDialog = async () => { closeQuestions += 1; return closeQuestions === 1 ? "save" : "cancel"; };
  assert.equal(await page.requestCloseDocument("c"), false);
  assert.deepEqual([closeQuestions, closed.length], [2, 0]);
  page.openDocumentCloseDialog = async () => "save";
  page.downloadCurrent = true;
  assert.equal(await page.requestCloseDocument("c"), true);
  assert.deepEqual(closed, ["c"]);
  assert.match(extractFunction("openDocumentCloseDialog"), /t\("ui", supportsFsAccess \? "saveAndClose" : "downloadAndClose"\)/);
  toasts.length = 0;
  page.saveFile = async options => { saves.push({ ...options }); if (failWith) throw failWith; return true; };

  // The tab was left, or closed, while the save was still running.
  await page.runSave({ documentId: "a" });
  assert.deepEqual(toasts.pop(), { text: "saveNotDone saveCausePermission", level: true });
  assert.equal(area.children.length, 0);
  docs.delete("a");
  await page.runSave({ documentId: "a" });
  assert.deepEqual(toasts.pop(), { text: "saveFailedsaveCausePermission", level: true });

  // Without the status bar on screen, one notice says when the document was saved and can undo it.
  failWith = null;
  Object.assign(page, { Date, currentLang: "en", isTauri: false, MAX_FILE_BYTES: 1024 });
  await page.runSave();
  page.downloadCurrent = false;
  Object.assign(docs.get("b"), { unsaved: false, savedAt: new Date(2026, 0, 2, 14, 5).getTime(), lastSave: {}, handle: {
    requestPermission: async () => "granted", getFile: async () => { throw Object.assign(new Error("gone"), { name: "NotFoundError" }); } } });
  page.renderSaveState();
  page.showSavedNotice(docs.get("b"));
  page.showSavedNotice(docs.get("b"));
  assert.equal(area.children.length, 1);
  assert.equal(area.children[0].attributes.role, "status");
  assert.equal(area.children[0].children[0].children[0].textContent, "✓ savedAt");
  await button("undoSave").click();
  assert.deepEqual(area.children.map(element => element.children[0].textContent),
    ["undoSaveNotDone saveCauseNotFound", "✓ savedAt "], "a failed undo says why, and the button stays");
  assert.equal(area.children[0].attributes.role, "alert");
  assert.equal(docs.get("b").saveInProgress, false);
  await page.runSave();
  assert.deepEqual(area.children.map(element => element.children[0].textContent), ["✓ savedAt "],
    "a save that works takes the failure away");

  // Typing after the save: the notice no longer says "saved". Its button stays, and so does its element.
  const savedNotice = area.children[0];
  const noticeTitles = () => area.children.map(element => element.children[0].children[0].textContent);
  page.setDirtyState(true);
  assert.deepEqual(noticeTitles(), ["● unsavedDocument"]);
  assert.equal(area.children[0], savedNotice);
  assert.equal(button("undoSave").hidden, false);
  page.setDirtyState(false);
  assert.deepEqual(noticeTitles(), ["✓ savedAt"]);

  // "Not saved" and "Saved 14:05" are never on screen together.
  page.setDirtyState(true);
  failWith = page.createSaveError("PERMISSION_DENIED", "text");
  await page.runSave();
  assert.deepEqual(noticeTitles(), ["saveNotDone", "● unsavedDocument"]);
  assert.equal(page.saveStateText.textContent, "● unsavedDocument");
  docs.get("b").unsaved = false;
  docs.get("b").savedAt = Date.now();
  await page.runSave({ forcePick: true });
  assert.deepEqual([noticeTitles(), page.saveStateText.textContent], [["saveNotDone"], ""]);
  assert.equal(page.undoSaveBtn.hidden, false);

  // The button that was pressed is only invisible afterwards: the focus goes back to the text.
  const goneButton = new FakeElement("button");
  Object.assign(goneButton, { hidden: true, getClientRects: () => [{}] });
  goneButton.focus();
  page.focusSourceAfterSave("b");
  assert.equal(page.document.activeElement, page.source);

  // Notices for the whole app come last and stay in every document.
  const plain = kind => ({ kind, title: () => kind });
  page.showNotice(plain("lastSession"));
  page.showNotice({ ...plain("fileChanged"), documentId: "b" });
  await page.runSave();
  assert.deepEqual(area.children.map(element => element.children[0].children[0].textContent),
    ["saveNotDone", "fileChanged", "lastSession"]);
  assert.deepEqual(area.children.map(element => element.attributes.role), ["alert", "status", "status"]);

  // Saves of one document take turns. What was typed while the first one was writing is saved by the second.
  const doc = { id: "slow", notices: [], closed: false, unsaved: true };
  docs.set("slow", doc);
  page.activeDocumentId = "slow";
  const running = [];
  const settle = () => new Promise(resolve => setImmediate(resolve));
  page.saveFile = options => new Promise((resolve, reject) => {
    running.push({ forcePick: options.forcePick, finish: (unsaved, result = true) => { doc.unsaved = unsaved; resolve(result); }, fail: reject });
  });
  toasts.length = 0;
  let first = page.runSave();
  let second = page.runSave();
  await settle();
  assert.equal(running.length, 1, "the second save waits for the first");
  running.shift().finish(true);
  assert.equal(await first, true);
  await settle();
  assert.equal(running.length, 1, "and then saves what was typed since");
  running.shift().finish(false);
  assert.equal(await second, true);
  assert.equal(doc.fileWork, null);
  // Nothing was typed: the file is not written twice.
  doc.unsaved = true;
  [first, second] = [page.runSave(), page.runSave()];
  running.shift().finish(false);
  assert.deepEqual([await first, await second, running.length], [true, true, 0]);
  // Stopped or failed: the same question or message does not come twice in a row.
  for (const end of [work => work.finish(true, false), work => work.fail("FILE_LOCKED: in use")]) {
    doc.unsaved = true;
    [first, second] = [page.runSave(), page.runSave()];
    end(running.shift());
    assert.deepEqual([await first, await second, running.length], [false, false, 0]);
  }
  assert.deepEqual(area.children.map(element => element.children[0].children[0].textContent), ["saveNotDone", "lastSession"]);
  assert.deepEqual(toasts, []);
  // Save As during a save opens its dialog afterwards, even if nothing is unsaved; pressing it twice opens one.
  [first, second] = [page.runSave(), page.runSave({ forcePick: true })];
  assert.equal(await page.runSave({ forcePick: true }), false);
  running.shift().finish(false);
  await first;
  await settle();
  assert.deepEqual(running.map(work => work.forcePick), [true]);
  running.shift().finish(false);
  assert.equal(await second, true);
  assert.equal(doc.pickPending, false);
  assert.equal(area.children.length, 1, "a save that works takes the failure away");

  // "Save and close" during a save waits for it, saves the rest and closes.
  doc.unsaved = true;
  closed.length = 0;
  page.setStatus = () => {};
  const asked = [];
  page.openDocumentCloseDialog = async state => { asked.push(state.id); return "save"; };
  page.documentStates = docs;
  first = page.runSave();
  let closingDone = page.requestCloseDocument("slow");
  await settle();
  running.shift().finish(true);
  await settle();
  assert.deepEqual([running.length, closed.length], [1, 0]);
  running.shift().finish(false);
  assert.equal(await closingDone, true);
  assert.deepEqual([asked.splice(0), closed.splice(0)], [["slow"], ["slow"]]);
  // The save ended while the question was open: nothing is left to save.
  docs.set("slow", doc);
  page.activeDocumentId = "slow";
  doc.unsaved = true;
  page.openDocumentCloseDialog = async () => { doc.unsaved = false; return "save"; };
  assert.equal(await page.requestCloseDocument("slow"), true);
  assert.equal(running.length, 0);
  // Something was typed while that save was writing: ask again instead of staying open without a word.
  docs.set("slow", doc);
  doc.unsaved = true;
  closed.length = 0;
  page.openDocumentCloseDialog = async state => { asked.push(state.id); return asked.length === 1 ? "save" : "cancel"; };
  closingDone = page.requestCloseDocument("slow");
  await settle();
  running.shift().finish(true);
  assert.equal(await closingDone, false);
  assert.deepEqual([asked.length, closed.length], [2, 0]);
  // A save that fails before "Save and close" gets its turn is tried once more, and the document comes to the front.
  page.openDocumentCloseDialog = async () => "save";
  docs.set("other", { id: "other", notices: [], closed: false, unsaved: false });
  page.activeDocumentId = "other";
  first = page.runSave({ documentId: "slow" });
  closingDone = page.requestCloseDocument("slow");
  await settle();
  running.shift().fail("FILE_LOCKED: in use");
  await settle();
  running.shift().fail("FILE_LOCKED: in use");
  assert.deepEqual([await closingDone, page.activeDocumentId], [false, "slow"]);
  // Undo save counts as a turn, too: closing asks because the document is unsaved by then, and saving puts the text back.
  const undo = page.queueFileWork(doc, async () => { await settle(); doc.unsaved = true; return true; });
  second = page.runSave();
  await undo;
  await settle();
  assert.equal(running.length, 1, "a save after an undo writes the text again");
  running.shift().finish(false);
  assert.equal(await second, true);
}

// Exercise a full successful legacy-encoding save with the bundled codec and
// the real loss check, including the visible dirty indicator and final status.
const sjisHandle = { requestPermission: async () => "granted" };
const sjisDoc = { id: "legacy", text: "昨日\n今日", encoding: "shift_jis", bom: false,
  lineEnding: "crlf", handle: sjisHandle, readOnly: false, closed: false, unsaved: true };
const visible = {};
const legacySave = vm.createContext({
  ...saveContext, TextEncoder, TextDecoder, Uint8Array, activeDocumentId: "legacy",
  getDocumentState: () => sjisDoc, source: { value: sjisDoc.text },
  ensureWritableHandle: async () => ({ existing: true, handle: sjisHandle }),
  readSaveTarget: async () => new ArrayBuffer(0), rememberVersion: async () => {},
  openConfirmDialog: async () => true, encodingSelect: { value: "shift_jis" },
  lineEndingSelect: { value: "crlf" }, setDirtyState: dirty => { visible.dirty = dirty; },
  setStatus: status => { visible.status = status; },
  writeFileHandleBytes: async (_handle, bytes) => { visible.bytes = bytes; },
});
vm.runInContext(fs.readFileSync(new URL("../../apps/browser/lib/encoding.min.js", import.meta.url), "utf8"), legacySave);
legacySave.Encoding = legacySave.window.Encoding;
for (const name of ["applyLineEnding", "detectEncodingLoss", "encodeFileContent", "decodeBuffer", "hasUnreadableBytes",
  "getSaveSnapshot", "isSaveSnapshotCurrent", "writeSaveTarget", "createLastSave", "canUndoLastSave", "saveFile"]) {
  vm.runInContext(extractFunction(name), legacySave);
}
await legacySave.saveFile();
assert.equal(new TextDecoder("shift_jis").decode(visible.bytes), "昨日\r\n今日");
assert.equal(visible.status, "saveDone", "without the status bar on screen, a message says that the first save worked");
assert.equal(visible.dirty, false);
assert.equal(sjisDoc.unsaved, false);
legacySave.readSaveTarget = async () => sjisDoc.buffer;
legacySave.source.value += "!";
legacySave.showSavedNotice = state => { visible.notice = state; };
await legacySave.saveFile();
assert.equal(visible.notice, sjisDoc, "a save that can be undone is shown in a notice with the button instead");
assert.equal(visible.status, "");
visible.status = null;
legacySave.isSaveStateVisible = () => true;
await legacySave.saveFile();
assert.equal(visible.status, "", "with the status bar on screen, no message covers it and an older one goes away");

// Bytes the file's encoding cannot read are shown as U+FFFD and are lost on saving, so saving asks
// first, once. Every other file, and the same file after that save, is saved without a question.
for (const [encoding, bytes, unreadable] of [
  ["utf-8", [0x61, 0xff, 0x62], true],
  ["utf-8", [0xe3, 0x81], true],
  ["utf-8", [0xef, 0xbb, 0xbf, 0xe3, 0x81, 0x82], false],
  ["utf-8", [0xef, 0xbf, 0xbd], false],
  ["shift_jis", [0x82, 0xa0, 0x82], true],
  ["shift_jis", [0x82, 0xa0], false],
  ["utf-16le", [0x42, 0x30, 0x41], true],
  ["utf-16le", [0x42, 0x30], false],
  ["auto", [0x61], false],
]) {
  for (const answer of unreadable ? [false, true] : [true]) {
    const label = `${encoding} ${bytes}`;
    const buffer = Uint8Array.from(bytes).buffer;
    const text = new TextDecoder(encoding === "auto" ? "utf-8" : encoding).decode(buffer);
    const questions = [];
    const doc = { ...sjisDoc, text, baselineText: text, encoding, lineEnding: "lf", buffer, unsaved: true };
    visible.bytes = null;
    Object.assign(legacySave, {
      getDocumentState: () => doc, source: { value: text }, encodingSelect: { value: encoding },
      lineEndingSelect: { value: "lf" }, readSaveTarget: async () => buffer,
      equalFileBytes: (a, b) => Buffer.from(a).equals(Buffer.from(b)),
      openConfirmDialog: async (_title, question) => { questions.push(question); return answer; },
    });
    assert.equal(await legacySave.saveFile(), answer ? true : undefined, label);
    assert.deepEqual(questions, unreadable ? ["unreadableBytesWarning"] : [], label);
    assert.equal(visible.bytes === null, !answer, "nothing is written when the answer is no: " + label);
    if (!answer) continue;
    // U+FFFD itself has no place in Shift_JIS, but that was the question just answered.
    legacySave.readSaveTarget = async () => doc.buffer;
    questions.length = 0;
    if (encoding !== "shift_jis") legacySave.source = { value: text + "!" };
    await legacySave.saveFile();
    assert.equal(questions.includes("unreadableBytesWarning"), false, "the saved file has no unreadable bytes: " + label);
  }
}
// A character the encoding cannot hold is still asked about, on top of the unreadable bytes.
{
  const buffer = Uint8Array.of(0x82, 0xa0, 0x82).buffer;
  const questions = [];
  const text = new TextDecoder("shift_jis").decode(buffer) + "😀";
  Object.assign(legacySave, {
    getDocumentState: () => ({ ...sjisDoc, text, baselineText: text, buffer }), source: { value: text }, encodingSelect: { value: "shift_jis" },
    readSaveTarget: async () => buffer,
    openConfirmDialog: async (_title, question) => { questions.push(question); return question === "unreadableBytesWarning"; },
  });
  await legacySave.saveFile();
  assert.deepEqual(questions, ["unreadableBytesWarning", "encodingLossWarning"]);
}
// Characters the codec can write but a browser cannot read back are lost, too: ask before the first save.
for (const [encoding, text, lost] of [
  ["euc-jp", "10時〜12時", true], ["euc-jp", "10時～12時 ｶﾀｶﾅ", false],
  ["iso-2022-jp", "café ©", true], ["iso-2022-jp", "昨日 ABC ｶﾀｶﾅ", false],
  ["shift_jis", "10時〜12時", true], ["shift_jis", "①～ｶﾀｶﾅ\\~", false],
]) {
  assert.equal(legacySave.detectEncodingLoss(text + "\n次", encoding, "crlf"), lost, `${encoding} ${text}`);
}
{
  // After "continue", later saves ask about the lost character only: the file had no unreadable part of its own.
  const doc = { ...sjisDoc, text: "10時〜", baselineText: "10時", encoding: "euc-jp", lineEnding: "lf",
    buffer: Uint8Array.of(0x31, 0x30, 0xbb, 0xfe).buffer, unsaved: true };
  const questions = [];
  Object.assign(legacySave, { getDocumentState: () => doc, source: { value: doc.text }, encodingSelect: { value: "euc-jp" },
    readSaveTarget: async () => doc.buffer, openConfirmDialog: async (_title, question) => { questions.push(question); return true; } });
  await legacySave.saveFile();
  legacySave.source.value += "!";
  await legacySave.saveFile();
  assert.deepEqual(questions, ["encodingLossWarning", "encodingLossWarning"]);
}

// Where the browser cannot write to the file, saving downloads the same bytes and the document stays unsaved.
{
  const blobs = [];
  const links = [];
  const statuses = [];
  const prompts = [];
  let answer = null;
  const doc = { ...sjisDoc, name: "memo.txt", handle: null, buffer: null, download: null, unsaved: true, text: "昨日\n今日" };
  Object.assign(legacySave, {
    supportsFsAccess: false, getDocumentState: () => doc.closed ? null : doc, activeDocumentId: "legacy",
    source: { value: doc.text, get textLength() { return this.value.length; } },
    encodingSelect: { value: "shift_jis" }, lineEndingSelect: { value: "crlf" }, bomCheckbox: { checked: false },
    openConfirmDialog: async (_title, question) => { prompts.push(question); return false; },
    openTextPrompt: async (title, name) => { prompts.push([title, name]); return answer; },
    ensureWritableHandle: () => assert.fail("no save dialog"), readSaveTarget: () => assert.fail("no file is read"),
    writeFileHandleBytes: () => assert.fail("no file is written"),
    Blob: class { constructor(parts, options) { blobs.push({ bytes: parts[0], type: options.type }); } },
    URL: { createObjectURL: () => "blob:" + blobs.length, revokeObjectURL: () => {} },
    document: { createElement: tag => { const link = { tag, click: () => links.push({ href: link.href, download: link.download }) }; return link; } },
    window: { setTimeout: () => {} }, renderSaveState: () => {}, isSaveStateVisible: () => false,
    getDownloadedAtLabel: () => "downloaded", setStatus: status => { statuses.push(status); },
    encodeFileContent: undefined,
  });
  for (const name of ["encodeFileContent", "getSuggestedSaveName", "downloadDocument", "isDownloadCurrent", "saveFile"]) {
    vm.runInContext(extractFunction(name), legacySave);
  }
  assert.equal(await legacySave.saveFile(), "downloaded");
  assert.deepEqual([...blobs[0].bytes], [0x8d, 0xf0, 0x93, 0xfa, 0x0d, 0x0a, 0x8d, 0xa1, 0x93, 0xfa], "Shift_JIS with CRLF, as in a usual save");
  assert.deepEqual(links, [{ href: "blob:1", download: "memo.txt" }]);
  assert.equal(doc.unsaved, true, "a canceled download cannot be seen, so the document stays unsaved");
  assert.equal(legacySave.isDownloadCurrent(doc), true);
  assert.equal(statuses.at(-1), "downloaded", "without the status bar on screen, a message says it");
  assert.equal(doc.saveInProgress, false);
  assert.deepEqual(prompts, [], "nothing is asked");

  // Save As asks for a name, and the next download keeps it.
  assert.equal(await legacySave.saveFile({ forcePick: true }), undefined);
  assert.deepEqual([prompts.pop(), links.length, statuses.at(-1)], [["downloadNamePrompt", "memo.txt"], 1, "saveCanceled"]);
  answer = " copy.txt ";
  await legacySave.saveFile({ forcePick: true });
  answer = " ";
  await legacySave.saveFile({ forcePick: true });
  await legacySave.saveFile();
  assert.deepEqual(links.slice(1).map(link => link.download), ["copy.txt", "copy.txt", "copy.txt"]);
  assert.equal(doc.name, "memo.txt");

  // The questions about lost characters come first here, too.
  prompts.length = 0;
  legacySave.source.value = "😀";
  assert.equal(await legacySave.saveFile(), undefined);
  assert.deepEqual([prompts, links.length], [["encodingLossWarning"], 4]);
  assert.equal(legacySave.isDownloadCurrent(doc), false);

  // The buttons: Download is ready as soon as something is unsaved, under its own name.
  const labels = {};
  const buttons = vm.createContext({
    supportsFsAccess: false, saveBtn: {}, saveAsBtn: {}, fileState: { hasContent: true, readOnly: false, unsaved: false },
    renderSaveState: () => {}, renderDocumentTabs: () => {}, setBaselineText: () => {}, source: {},
    setSaveBtnLabel: (key, dirty) => { labels.save = [key, dirty]; }, setSaveAsBtnLabel: dirty => { labels.saveAs = dirty; },
  });
  vm.runInContext(extractFunction("setDirtyState"), buttons);
  const state = dirty => { buttons.setDirtyState(dirty); return [buttons.saveBtn.disabled, buttons.saveAsBtn.disabled, ...labels.save, labels.saveAs]; };
  assert.deepEqual(state(false), [true, false, "download", false, false]);
  assert.deepEqual(state(true), [false, false, "download", true, true]);
  buttons.fileState.readOnly = true;
  assert.deepEqual(state(true), [true, true, "download", false, false]);
  Object.assign(buttons.fileState, { readOnly: false, hasContent: false });
  assert.deepEqual(state(false), [true, true, "download", false, false]);

  // The reason is on screen from the start and stays until it is dismissed.
  assert.match(html.slice(html.lastIndexOf("      if (!supportsFsAccess) {")), /showNotice\(\{ kind: "downloadOnly"/);
}

// The left end of the status bar: unsaved, or the time of the last save.
{
  const group = { hidden: false, classes: new Set() };
  group.classList = { toggle: (name, on) => { if (on) group.classes.add(name); else group.classes.delete(name); } };
  const bar = vm.createContext({
    Date, currentLang: "en", saveStateGroup: group, saveStateText: { textContent: "" },
    undoSaveBtn: { hidden: false }, activeDocumentId: "doc", removed: [],
    removeNotice: (kind, id) => { bar.removed.push(kind + " " + id); },
    fileState: { id: "doc", unsaved: false, savedAt: null, notices: [] },
    getDocumentState: () => bar.fileState,
    t: (_group, key) => ({ savedAt: "Saved {time}", downloadedAt: "Downloaded {time}", downloadedCopyAt: "Copy {time}" })[key] || key,
    source: { value: "text", get textLength() { return this.value.length; } },
    encodingSelect: { value: "auto" }, bomCheckbox: { checked: false }, lineEndingSelect: { value: "lf" },
  });
  for (const name of ["formatClockTime", "getSavedAtLabel", "getDownloadedAtLabel", "getSaveSnapshot", "isSaveSnapshotCurrent",
    "isDownloadCurrent", "canUndoLastSave", "getSaveStateLabel", "renderSaveState"]) {
    vm.runInContext(extractFunction(name), bar);
  }
  const shown = () => { bar.renderSaveState(); return [group.hidden, bar.saveStateText.textContent, group.classes.has("is-unsaved")]; };
  assert.deepEqual(shown(), [true, "", false], "a file that was only opened shows nothing");
  bar.fileState.unsaved = true;
  assert.deepEqual(shown(), [false, "● unsavedDocument", true]);
  bar.fileState.savedAt = new Date(2026, 0, 2, 14, 5).getTime();
  assert.deepEqual(shown(), [false, "● unsavedDocument", true], "typing after a save counts as unsaved");
  bar.fileState.unsaved = false;
  assert.match(shown()[1], /^✓ Saved 0?2:05\sPM$/);
  assert.equal(bar.undoSaveBtn.hidden, true, "nothing to undo yet");
  Object.assign(bar.fileState, { lastSave: {}, handle: {}, readOnly: false });
  bar.removed.length = 0;
  for (const unsaved of [false, true]) {
    bar.fileState.unsaved = unsaved;
    shown();
    assert.equal(bar.undoSaveBtn.hidden, false, "Undo save stays while typing goes on");
  }
  assert.deepEqual(bar.removed, []);
  for (const state of [{ readOnly: true }, { readOnly: false, handle: null }, { handle: {}, lastSave: null }]) {
    Object.assign(bar.fileState, state);
    shown();
    assert.equal(bar.undoSaveBtn.hidden, true, JSON.stringify(state));
    assert.equal(bar.removed.pop(), "saved doc", "the notice with the same button goes, too");
  }
  assert.match(extractFunction("setLoadedMarkdown"), /fileState\.lastSave = null;\s*fileState\.download = null;/, "another text has no save to undo");
  assert.match(extractFunction("markDocumentsDeleted"), /state\.handle = null;\s*state\.lastSave = null;/);
  // A download is shown until the text or its format changes. The original file is named only where there is one.
  Object.assign(bar.fileState, { unsaved: true, buffer: new ArrayBuffer(1),
    download: { text: "text", encoding: "utf-8", bom: false, lineEnding: "lf", at: new Date(2026, 0, 2, 14, 5).getTime() } });
  assert.match(shown()[1], /^Copy 0?2:05\sPM$/);
  assert.equal(shown()[2], false);
  bar.fileState.buffer = null;
  assert.match(shown()[1], /^Downloaded 0?2:05\sPM$/);
  for (const [part, key, changed] of [[bar.source, "value", "texts"], [bar.source, "value", "next"], [bar.bomCheckbox, "checked", true],
    [bar.lineEndingSelect, "value", "crlf"], [bar.encodingSelect, "value", "shift_jis"]]) {
    const downloadedValue = part[key];
    part[key] = changed;
    assert.deepEqual(shown(), [false, "● unsavedDocument", true], `${key} ${changed}`);
    part[key] = downloadedValue;
    assert.match(shown()[1], /^Downloaded /);
  }
  assert.match(extractFunction("setDirtyState"), /fileState\.unsaved = isDirty;\s*renderSaveState\(\);/,
    "every change of the unsaved mark, tab and language redraws it");
}

// Table parsing uses the bundled lexer. Fenced and unsupported tables stay untouched.
const editor = vm.createContext({ Blob, HISTORY_MAX_BYTES: 100 * 1024 * 1024 });
vm.runInContext(fs.readFileSync(new URL("../../apps/browser/lib/marked.min.js", import.meta.url), "utf8"), editor);
for (const name of ["parseTableLine", "findEditableTable", "formatTableCell", "pruneOldVersions", "hasPngSignature"]) {
  vm.runInContext(extractFunction(name), editor);
}
const mdTable = "| 日 | 担当 |\n| :--- | ---: |\n| a\\|b | 市 |\n|   | \u0060x\u0060 |";
const mdDoc = "# 例\n\n" + mdTable + "\n\n次の段落";
const parsedTable = editor.findEditableTable(mdDoc, mdDoc.indexOf("市"));
assert.deepEqual(Array.from(parsedTable.align), [":---", "---:"]);
assert.equal(mdDoc.slice(parsedTable.start, parsedTable.end), mdTable);
assert.equal(parsedTable.rows[1][0], "a\\|b");
assert.equal(parsedTable.rows[2][0], "");
assert.equal(editor.formatTableCell("A|B"), "A\\|B");
assert.equal(editor.formatTableCell("A\\|B"), "A\\|B");
assert.equal(editor.findEditableTable("~~~\n" + mdTable + "\n~~~", 12), null);
assert.equal(editor.findEditableTable(mdDoc, mdDoc.indexOf("次の段落")), null);
assert.equal(editor.findEditableTable(mdTable, mdTable.length)?.end, mdTable.length);
const now = 1234567890;
const versions = Array.from({length: 12}, (_, i) => ({id: "v" + i, doc: "a", when: now - i, bytes: {size: 1}}));
versions.push({id:"old",doc:"b",when:now - 8 * 86400000,bytes:{size:1}});
assert.deepEqual(new Set(Array.from(editor.pruneOldVersions(versions,now), r => r.id)),new Set(["v10","v11","old"]));
assert.deepEqual(Array.from(editor.pruneOldVersions([
  {id:"recent",doc:"a",when:now,bytes:{size:90 * 1024 * 1024}},
  {id:"older",doc:"b",when:now-1,bytes:{size:11 * 1024 * 1024}}
],now),r=>r.id),["older"]);
vm.runInContext("const pngSignature = [137,80,78,71,13,10,26,10]", editor);
assert.ok(editor.hasPngSignature(Uint8Array.of(137,80,78,71,13,10,26,10)));
assert.equal(editor.hasPngSignature(Uint8Array.of(137,80)), false);

assert.match(html, /catch \(err\) \{[\s\S]*folderExpandFailed/);
assert.match(html, /snapshotDataTransfer\(e\.dataTransfer\)\.items/);
assert.match(html, /writable\.abort\(\)/);
assert.match(html, /db\.close\(\)/);

// BUG-EXIT-PER-DOC-001: 終了確認は未保存文書を1件ずつ requestCloseDocument で確認し、
// 「戻る」または保存失敗・保存先キャンセルで false が返った時点で残りは確認せず中止する。
// すべて解決したときだけ true を返す（全文書一括の単発確認への回帰を防ぐ）。
{
  const exitDocsCancel = new Map([
    ["document-a", { id: "document-a", closed: false, unsaved: true }],
    ["document-b", { id: "document-b", closed: false, unsaved: true }],
    ["document-c", { id: "document-c", closed: false, unsaved: false }],
  ]);
  const exitCallsCancel = [];
  const exitContextCancel = {
    documentStates: exitDocsCancel,
    requestCloseDocument: async (documentId) => {
      exitCallsCancel.push(documentId);
      if (documentId === "document-a") {
        exitDocsCancel.delete("document-a");
        return true;
      }
      return false; // user chose "back" (or save failed/was canceled) for document-b
    },
  };
  vm.runInNewContext(
    `${extractFunction("confirmAllUnsavedDocumentsForExit")}\nthis.confirmAllUnsavedDocumentsForExit = confirmAllUnsavedDocumentsForExit;`,
    exitContextCancel
  );
  const canExitCancel = await exitContextCancel.confirmAllUnsavedDocumentsForExit();
  assert.equal(canExitCancel, false, "exit is aborted once a document close is canceled or fails to save");
  assert.deepEqual(exitCallsCancel, ["document-a", "document-b"], "unsaved documents are confirmed one at a time, stopping at the first unresolved document");
  assert.equal(exitDocsCancel.has("document-b"), true, "the document the user backed out on remains open");
  assert.equal(exitDocsCancel.has("document-c"), true, "documents that were never unsaved are left untouched by the exit sweep");

  const exitDocsAllResolved = new Map([
    ["document-a", { id: "document-a", closed: false, unsaved: true }],
    ["document-b", { id: "document-b", closed: false, unsaved: true }],
  ]);
  const exitCallsAllResolved = [];
  const exitContextAllResolved = {
    documentStates: exitDocsAllResolved,
    requestCloseDocument: async (documentId) => {
      exitCallsAllResolved.push(documentId);
      exitDocsAllResolved.delete(documentId);
      return true;
    },
  };
  vm.runInNewContext(
    `${extractFunction("confirmAllUnsavedDocumentsForExit")}\nthis.confirmAllUnsavedDocumentsForExit = confirmAllUnsavedDocumentsForExit;`,
    exitContextAllResolved
  );
  const canExitAllResolved = await exitContextAllResolved.confirmAllUnsavedDocumentsForExit();
  assert.equal(canExitAllResolved, true, "exit proceeds once every unsaved document is resolved");
  assert.deepEqual(exitCallsAllResolved, ["document-a", "document-b"], "every unsaved document is confirmed before exit is allowed");
  assert.equal(exitDocsAllResolved.size, 0, "all resolved documents are removed from the unsaved sweep");
}

// Tab context menu "close other tabs" / "close tabs to the right" both close a fixed id
// list one at a time via closeDocumentTabsInOrder. Cancelling (or a failed save) on one
// id must stop the sweep there, leaving every later id in the list untouched and open.
{
  const closeOrderDocs = new Map([
    ["document-a", { id: "document-a", closed: false }],
    ["document-b", { id: "document-b", closed: false }],
    ["document-c", { id: "document-c", closed: false }],
  ]);
  const closeOrderCallsCancel = [];
  const closeOrderContextCancel = {
    requestCloseDocument: async (documentId) => {
      closeOrderCallsCancel.push(documentId);
      if (documentId === "document-b") return false; // user cancels (or save fails) on document-b
      closeOrderDocs.delete(documentId);
      return true;
    },
  };
  vm.runInNewContext(
    `${extractFunction("closeDocumentTabsInOrder")}\nthis.closeDocumentTabsInOrder = closeDocumentTabsInOrder;`,
    closeOrderContextCancel
  );
  const closeOrderResultCancel = await closeOrderContextCancel.closeDocumentTabsInOrder([
    "document-a",
    "document-b",
    "document-c",
  ]);
  assert.equal(closeOrderResultCancel, false, "the sweep reports abort once a document close is canceled or fails to save");
  assert.deepEqual(closeOrderCallsCancel, ["document-a", "document-b"], "document-c is never confirmed once document-b is unresolved");
  assert.equal(closeOrderDocs.has("document-a"), false, "document-a closed before the cancellation is not reverted");
  assert.equal(closeOrderDocs.has("document-b"), true, "the document the user backed out on remains open");
  assert.equal(closeOrderDocs.has("document-c"), true, "documents after the cancellation point are left open and unconfirmed");

  const closeOrderCallsAllResolved = [];
  const closeOrderContextAllResolved = {
    requestCloseDocument: async (documentId) => {
      closeOrderCallsAllResolved.push(documentId);
      return true;
    },
  };
  vm.runInNewContext(
    `${extractFunction("closeDocumentTabsInOrder")}\nthis.closeDocumentTabsInOrder = closeDocumentTabsInOrder;`,
    closeOrderContextAllResolved
  );
  const closeOrderResultAllResolved = await closeOrderContextAllResolved.closeDocumentTabsInOrder([
    "document-a",
    "document-b",
    "document-c",
  ]);
  assert.equal(closeOrderResultAllResolved, true, "the sweep reports success once every id in the list is resolved");
  assert.deepEqual(
    closeOrderCallsAllResolved,
    ["document-a", "document-b", "document-c"],
    "every id in the captured list is confirmed in order"
  );
}

// C3: the tab context menu's "copy path" / "open in Explorer" items must not
// appear where they cannot work — an untitled tab has no path, and neither
// item can promise a path the Browser build has no folder handle for.
{
  const makeTabMenuButtons = () => ({
    closeDocumentTabMenuBtn: { hidden: false },
    closeOtherDocumentTabsMenuBtn: { hidden: false },
    closeDocumentTabsToRightMenuBtn: { hidden: false },
    tabCopyFileNameMenuBtn: { hidden: false },
    tabCopyPathMenuBtn: { hidden: false },
    tabOpenInExplorerMenuBtn: { hidden: false },
  });
  const makeTabMenuContext = (isTauriValue) => ({
    ...makeTabMenuButtons(),
    documentTabContextMenu: {},
    documentStates: new Map([
      ["untitled-doc", { id: "untitled-doc", closed: false }],
      ["desktop-doc", { id: "desktop-doc", closed: false, handle: { tauriPath: "C:\\" + "Users\\me\\notes\\todo.md" } }],
      ["browser-folder-doc", { id: "browser-folder-doc", closed: false, directoryEntryPath: "todo.md", directoryRootName: "notes" }],
    ]),
    isTauri: isTauriValue,
    hideFileContextMenu: () => {},
    positionContextMenu: () => {},
  });
  const menuSource = `${extractFunction("getDocumentPathLabel")}\n${extractFunction("showDocumentTabContextMenu")}\nthis.showDocumentTabContextMenu = showDocumentTabContextMenu;`;

  const desktopMenuContext = makeTabMenuContext(true);
  vm.runInNewContext(menuSource, desktopMenuContext);

  desktopMenuContext.showDocumentTabContextMenu("untitled-doc", 0, 0);
  assert.equal(desktopMenuContext.tabCopyFileNameMenuBtn.hidden, false, "an untitled tab still offers copy file name");
  assert.equal(desktopMenuContext.tabCopyPathMenuBtn.hidden, true, "an untitled tab has no save location to copy a path from");
  assert.equal(desktopMenuContext.tabOpenInExplorerMenuBtn.hidden, true, "an untitled tab has nowhere for Explorer to open");

  desktopMenuContext.showDocumentTabContextMenu("desktop-doc", 0, 0);
  assert.equal(desktopMenuContext.tabCopyPathMenuBtn.hidden, false, "a saved Desktop document has a path to copy");
  assert.equal(desktopMenuContext.tabOpenInExplorerMenuBtn.hidden, false, "a Desktop build with a tauriPath offers open-in-Explorer");

  desktopMenuContext.showDocumentTabContextMenu("browser-folder-doc", 0, 0);
  assert.equal(desktopMenuContext.tabCopyPathMenuBtn.hidden, false, "a folder-opened document has a relative path to copy even without a tauriPath");

  const browserMenuContext = makeTabMenuContext(false);
  vm.runInNewContext(menuSource, browserMenuContext);

  browserMenuContext.showDocumentTabContextMenu("desktop-doc", 0, 0);
  assert.equal(browserMenuContext.tabCopyPathMenuBtn.hidden, false, "the Browser build still offers copy path when a path exists");
  assert.equal(browserMenuContext.tabOpenInExplorerMenuBtn.hidden, true, "the Browser build never offers open-in-Explorer, even with a tauriPath-shaped handle");

  browserMenuContext.showDocumentTabContextMenu("untitled-doc", 0, 0);
  assert.equal(browserMenuContext.tabOpenInExplorerMenuBtn.hidden, true, "the Browser build hides open-in-Explorer for an untitled tab too");
}

// C3: "open in Explorer" must hand desktop_open_path_in_explorer the file's
// parent directory, never the file itself. The Tauri command rejects any path
// that is not a directory, so passing the file path would always fail.
{
  const openInExplorerBody = extractBracedBlock('tabOpenInExplorerMenuBtn.addEventListener("click", () => {');
  const runOpenInExplorerSource = `function runOpenInExplorer() {\n${openInExplorerBody}\n}\nthis.runOpenInExplorer = runOpenInExplorer;`;

  const backslashCalls = [];
  const backslashContext = {
    tabContextMenuDocumentId: "desktop-doc",
    hideDocumentTabContextMenu: () => {},
    documentStates: new Map([
      ["desktop-doc", { id: "desktop-doc", closed: false, handle: { tauriPath: "C:\\" + "Users\\me\\notes\\todo.md" } }],
    ]),
    isTauri: true,
    invokeTauri: (command, args) => {
      backslashCalls.push({ command, args });
      return Promise.resolve();
    },
    setStatus: () => {},
    t: (_group, key) => key,
  };
  vm.runInNewContext(runOpenInExplorerSource, backslashContext);
  backslashContext.runOpenInExplorer();
  assert.equal(backslashCalls.length, 1, "Explorer launch is requested exactly once");
  assert.equal(backslashCalls[0].command, "desktop_open_path_in_explorer");
  assert.equal(
    backslashCalls[0].args.path,
    "C:\\" + "Users\\me\\notes",
    "Explorer opens the file's parent directory, not the file itself"
  );

  const forwardSlashCalls = [];
  const forwardSlashContext = {
    tabContextMenuDocumentId: "desktop-doc",
    hideDocumentTabContextMenu: () => {},
    documentStates: new Map([
      ["desktop-doc", { id: "desktop-doc", closed: false, handle: { tauriPath: "/ho" + "me/me/notes/todo.md" } }],
    ]),
    isTauri: true,
    invokeTauri: (command, args) => {
      forwardSlashCalls.push({ command, args });
      return Promise.resolve();
    },
    setStatus: () => {},
    t: (_group, key) => key,
  };
  vm.runInNewContext(runOpenInExplorerSource, forwardSlashContext);
  forwardSlashContext.runOpenInExplorer();
  assert.equal(
    forwardSlashCalls[0].args.path,
    "/ho" + "me/me/notes",
    "the parent-directory split also works with forward-slash paths"
  );

  const browserBuildCalls = [];
  const browserBuildContext = {
    tabContextMenuDocumentId: "desktop-doc",
    hideDocumentTabContextMenu: () => {},
    documentStates: new Map([
      ["desktop-doc", { id: "desktop-doc", closed: false, handle: { tauriPath: "C:\\" + "Users\\me\\notes\\todo.md" } }],
    ]),
    isTauri: false,
    invokeTauri: (command, args) => {
      browserBuildCalls.push({ command, args });
      return Promise.resolve();
    },
    setStatus: () => {},
    t: (_group, key) => key,
  };
  vm.runInNewContext(runOpenInExplorerSource, browserBuildContext);
  browserBuildContext.runOpenInExplorer();
  assert.equal(browserBuildCalls.length, 0, "the Browser build never invokes the Explorer command, even if isTauri is bypassed at this layer");
}

// BUG-TAURI-RAW-RESPONSE-001: desktop_read_file_bytes の応答は、転送経路によって
// ArrayBuffer でも数値の素の配列でも届く。配列を弾く実装に戻すと Desktop 版で
// ファイルが 1 つも開けなくなるため、両方を受けることを検査する。
{
  const bytesContext = { console };
  vm.runInNewContext(
    `${extractFunction("bytesToArrayBuffer")}
     this.bytesToArrayBuffer = bytesToArrayBuffer;
     // instanceof は realm をまたぐと成立しないので、値は vm 側で作る。
     this.makeArrayBuffer = (values) => Uint8Array.from(values).buffer;
     this.makeView = (values, begin, end) => Uint8Array.from(values).subarray(begin, end);`,
    bytesContext
  );
  const { bytesToArrayBuffer, makeArrayBuffer, makeView } = bytesContext;
  const toBytes = (buffer) => Array.from(new Uint8Array(buffer));

  const fromPlainArray = bytesToArrayBuffer([35, 32, 111, 102]);
  assert.deepEqual(
    toBytes(fromPlainArray),
    [35, 32, 111, 102],
    "a plain byte array is accepted and keeps its bytes and order"
  );

  assert.deepEqual(
    toBytes(bytesToArrayBuffer(makeView([1, 2, 3, 4, 5], 1, 4))),
    [2, 3, 4],
    "a typed array view is sliced to its own range"
  );

  const raw = makeArrayBuffer([9, 9]);
  assert.equal(bytesToArrayBuffer(raw), raw, "an ArrayBuffer is passed through unchanged");

  assert.throws(
    () => bytesToArrayBuffer("not bytes"),
    /non-binary file response/,
    "a response that is not bytes is still rejected"
  );
}

// close-requested のリスナ本体を切り出して、終了までの手順が崩れていないかを見る。
// 行の並びそのものではなく「1件ずつの確認を通ってから強制クローズする」構造を検査する。
const closeGuardStart = html.indexOf("await appWindow.listen(closeRequestedEvent,");
const closeGuardEnd = html.indexOf("desktop_force_close_window", closeGuardStart);
assert.ok(
  closeGuardStart >= 0 && closeGuardEnd > closeGuardStart,
  "the desktop close guard listener is present"
);
const closeRequestedListener = html.slice(closeGuardStart, closeGuardEnd);
assert.match(
  closeRequestedListener,
  /await confirmAllUnsavedDocumentsForExit\(\)/,
  "the desktop close guard confirms unsaved documents one at a time before exiting"
);
assert.match(
  closeRequestedListener,
  /if \(!canExit\) return;/,
  "the desktop close guard aborts the exit when a document confirmation is cancelled"
);
assert.match(
  closeRequestedListener,
  /if \(exitConfirmInProgress\) return;/,
  "repeated close requests do not start a second confirmation loop"
);

// A folder copied in the tree can be pasted after another folder was opened, so its tree
// path says nothing about where it is on disk. Pasting it inside itself must be refused
// (the copy would keep finding its own output), and a folder of another tree that happens
// to have the same path must stay a valid target.
{
  const makeDirectory = (name, parent = null) => {
    const directory = {
      kind: "directory",
      name,
      parent,
      children: new Map(),
      async *values() { yield* directory.children.values(); },
      async getDirectoryHandle(childName, { create = false } = {}) {
        if (!directory.children.has(childName)) {
          if (!create) throw Object.assign(new Error("not found"), { name: "NotFoundError" });
          let depth = 0;
          for (let up = directory; up; up = up.parent) depth += 1;
          assert.ok(depth < 20, "a folder pasted into itself is copied without end");
          directory.children.set(childName, makeDirectory(childName, directory));
        }
        return directory.children.get(childName);
      },
      async getFileHandle() { throw Object.assign(new Error("not found"), { name: "NotFoundError" }); },
      async requestPermission() { return "granted"; },
      async removeEntry(childName) { directory.children.delete(childName); },
      // Same contract as FileSystemDirectoryHandle.resolve().
      async resolve(descendant) {
        const names = [];
        for (let node = descendant; node; node = node.parent) {
          if (node === directory) return names;
          names.unshift(node.name);
        }
        return null;
      },
    };
    return directory;
  };
  const pasteStatuses = [];
  const pasteContext = {
    console,
    isTauri: false,
    dirState: {},
    resolvePasteTargetEntry: () => pasteContext.targetEntry,
    t: (_group, key) => key,
    setStatus: (message) => pasteStatuses.push(message),
    appendDirectoryNode() {},
    sortDirectoryFiles() {},
    renderFileList() {},
  };
  for (const name of [
    "webDirectoryEntryExists",
    "resolveUniqueWebName",
    "copyDirectoryContents",
    "copyDirectoryHandleToDirectory",
    "isPathInsideDirectory",
    "pasteClipboardEntry",
  ]) {
    vm.runInNewContext(`${extractFunction(name)}\nthis[${JSON.stringify(name)}] = ${name};`, pasteContext);
  }

  const first = makeDirectory("first");
  const notes = await first.getDirectoryHandle("notes", { create: true });
  const drafts = await notes.getDirectoryHandle("drafts", { create: true });
  const clipboardEntry = { kind: "dir", name: "notes", path: "notes", directoryHandle: notes, parentDirectoryHandle: first };

  // "notes" was opened as the folder after it was copied.
  pasteContext.dirState = { handle: notes, clipboardEntry };
  pasteContext.targetEntry = null;
  await pasteContext.pasteClipboardEntry();
  assert.equal(pasteStatuses.at(-1), "pasteSelf", "pasting a folder into itself is refused");
  pasteContext.targetEntry = { path: "drafts", directoryHandle: drafts };
  await pasteContext.pasteClipboardEntry();
  assert.equal(pasteStatuses.at(-1), "pasteSelf", "pasting a folder into its own subfolder is refused");
  assert.deepEqual([...notes.children.keys()], ["drafts"]);

  const second = makeDirectory("second");
  const otherNotes = await second.getDirectoryHandle("notes", { create: true });
  pasteContext.dirState = { handle: second, clipboardEntry };
  pasteContext.targetEntry = { path: "notes", directoryHandle: otherNotes };
  await pasteContext.pasteClipboardEntry();
  assert.equal(pasteStatuses.at(-1), "pasteEntryDone", "a folder with the same path in another tree is a valid target");
  assert.ok(otherNotes.children.get("notes").children.has("drafts"));
}

// F2, Ctrl+C and Ctrl+V in the folder tree act on the row with the keyboard focus. That need not be
// the row of the open document, and the dialog and the message say which one it is.
{
  const file = (path) => ({ kind: "file", name: path.split("/").pop(), path, fileHandle: {}, parentDirectoryHandle: { requestPermission: async () => "granted" } });
  const plan = file("notes/plan.md"), openedFile = file("opened.md"), todo = file("todo $& list.txt");
  const notes = { kind: "dir", name: "notes", path: "notes", directoryHandle: { name: "notes" }, children: [plan] };
  const makeRow = (path, isDir) => {
    const row = { dataset: path ? { path } : {}, classList: { contains: (name) => name === (isDir ? "file-list-dir" : "file-list-item") } };
    row.closest = () => row;
    row.focus = (options) => { assert.equal(options.preventScroll, true, "the list does not scroll"); tree.document.activeElement = row; };
    return row;
  };
  const rows = [makeRow("notes", true), makeRow(plan.path), makeRow("opened.md"), makeRow(todo.path)];
  const favorite = makeRow("", true);
  const outside = { tagName: "BUTTON", closest: () => null };
  const isListed = (node) => rows.includes(node) || node === favorite;
  const acted = [];
  const tree = vm.createContext({
    isTauri: false, CSS: { escape: (value) => value }, document: { activeElement: null },
    dirState: { handle: {}, files: [notes, openedFile, todo], entryPath: "opened.md", clipboardEntry: null },
    fileListPanel: { contains: (node) => node === outside || isListed(node) },
    fileList: {
      contains: isListed,
      querySelector: (selector) => {
        const [, rowClass, path] = /^\.([\w-]+)\[data-path="(.*)"\]$/.exec(selector);
        return rows.find((row) => row.classList.contains(rowClass) && row.dataset.path === path) || null;
      },
    },
    t: (_group, key) => ({ renamePrompt: "rename {name}", copyEntryDone: "copied {name}" })[key] || key,
    setStatus: (text, level) => { acted.push(["status", text, level]); },
    openTextPrompt: async (title, value) => { acted.push(["prompt", title, value]); return null; },
    pasteClipboardEntry: async (entry) => { acted.push(["paste", tree.resolvePasteTargetEntry(entry)]); },
    hideFileContextMenu: () => {}, handleError: (err) => { throw err; },
  });
  for (const name of ["flattenTreeFiles", "getNodeParentPath", "findDirectoryNode", "resolveNodeByPath", "getFocusedFileListRow",
    "focusFileListRow", "resolveFocusedDirectoryEntry", "shouldHandleFileListShortcut", "resolvePasteTargetEntry",
    "resolveCreateFolderParent", "copyEntryToClipboard", "renameDirectoryEntry"]) {
    vm.runInContext(extractFunction(name), tree);
  }
  const keysStart = html.indexOf("        // --- F2: rename the focused file");
  const keysEnd = html.indexOf("\n      });\n", keysStart);
  assert.ok(keysStart !== -1 && keysEnd !== -1, "the shortcuts of the folder tree");
  vm.runInContext(`function pressInTree(e) {\n${html.slice(keysStart, keysEnd)}\n}`, tree);
  const press = async (key, focus, { ctrlKey = false } = {}) => {
    acted.length = 0;
    tree.document.activeElement = focus;
    let prevented = false;
    tree.pressInTree({ key, ctrlKey, metaKey: false, altKey: false, shiftKey: false, preventDefault: () => { prevented = true; } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return prevented;
  };

  assert.equal(await press("F2", rows[3]), true);
  assert.deepEqual(acted, [["prompt", "rename todo $& list.txt", "todo $& list.txt"]], "the focused file, by name, not the open one");
  for (const focus of [outside, favorite, null]) {
    assert.equal(await press("F2", focus), false);
    assert.deepEqual(acted, [], "F2 does nothing without a focused row");
  }
  await press("F2", rows[0]);
  assert.deepEqual(acted, [], "a browser cannot rename a folder");
  Object.assign(tree, { isTauri: true });
  notes.tauriPath = "C:/root/notes";
  await press("F2", rows[0]);
  assert.deepEqual(acted, [["prompt", "rename notes", "notes"]], "the desktop edition can");
  tree.isTauri = false;
  await press("F2", { tagName: "INPUT", closest: () => null });
  assert.deepEqual(acted, []);

  assert.equal(await press("c", rows[3], { ctrlKey: true }), true);
  assert.equal(tree.dirState.clipboardEntry, todo);
  assert.deepEqual(acted, [["status", "copied todo $& list.txt", false]]);
  assert.equal(await press("c", outside, { ctrlKey: true }), false, "without a focused row, the browser copies the selected text");
  assert.equal(tree.dirState.clipboardEntry, todo);

  // Paste goes to the focused folder, or to the folder of the focused file; null is the opened folder itself.
  for (const [focus, target] of [[rows[0], notes], [rows[1], notes], [rows[3], null]]) {
    tree.dirState.entryPath = target ? "opened.md" : plan.path;
    assert.equal(await press("v", focus, { ctrlKey: true }), true);
    assert.deepEqual(acted, [["paste", target]], "paste next to " + focus.dataset.path);
  }
  await press("v", favorite, { ctrlKey: true });
  assert.deepEqual(acted, [], "a favorite is not a place to paste to");
  // Without a target (the context menu, or a focused button of the panel) it stays next to the open document.
  await press("v", outside, { ctrlKey: true });
  assert.deepEqual(acted, [["paste", notes]]);
  assert.match(extractFunction("pasteClipboardEntry"), /const targetEntry = resolvePasteTargetEntry\(entry\);/);

  // Building the list again keeps the focus on the same row: a file is not mistaken for a folder of that path.
  assert.match(extractFunction("renderFileList"), /const focusedRow = getFocusedFileListRow\(\);\s*fileList\.innerHTML = "";[\s\S]*renderTreeNode\(entry, 0\)\);\s*if \(focusedRow\) focusFileListRow\(focusedRow\);/);
  rows.push(makeRow("opened.md", true));
  tree.document.activeElement = rows[4];
  const kept = tree.getFocusedFileListRow();
  tree.document.activeElement = null;
  tree.focusFileListRow(kept);
  assert.equal(tree.document.activeElement, rows[4]);
  tree.document.activeElement = null;
  tree.focusFileListRow({ path: "gone.md", kind: "file" });
  assert.equal(tree.document.activeElement, null, "a row that is gone gives the focus to nothing else");
  tree.document.activeElement = favorite;
  assert.equal(tree.getFocusedFileListRow(), null, "a favorite has no place in the tree to come back to");
}

// Renaming or moving a file in the folder tree must keep open documents and Undo-save links
// pointed at the new file even when the open document holds a different handle object
// (for example after a folder rescan, or when opened via Open File).
{
  const enc = text => new TextEncoder().encode(text);
  const dec = data => new TextDecoder().decode(data);

  // In-memory browser directory & file handles where separate handle wrappers can refer to the
  // same underlying entry (id) and removing an entry invalidates old handles (NotFoundError).
  const makeBrowserFs = (afterWrite, beforeRemove, beforeCreate) => {
    let nextId = 1;
    const makeDir = (name) => {
      const id = nextId++;
      const entries = new Map();
      const resolveInDir = (dirObj, targetId, prefix = []) => {
        for (const [childName, item] of dirObj.entries.entries()) {
          if (item._id === targetId) return [...prefix, childName];
          if (item.kind === "dir") {
            const nested = resolveInDir(item, targetId, [...prefix, childName]);
            if (nested) return nested;
          }
        }
        return null;
      };
      const wrapDir = () => ({
        kind: "directory",
        name,
        _id: id,
        requestPermission: async () => "granted",
        isSameEntry: async other => !!other && other._id === id,
        resolve: async other => other ? resolveInDir(dirSelf, other._id) : null,
        getFileHandle: async (childName, { create = false } = {}) => {
          if (create) beforeCreate?.(dirSelf, childName);
          const item = entries.get(childName);
          if (item) {
            if (item.kind !== "file") {
              const err = new Error("type mismatch"); err.name = "TypeMismatchError"; throw err;
            }
            return item.wrap();
          }
          if (!create) {
            const err = new Error("not found"); err.name = "NotFoundError"; throw err;
          }
          const fileObj = makeFile(childName, "");
          entries.set(childName, fileObj);
          return fileObj.wrap();
        },
        getDirectoryHandle: async (childName, { create = false } = {}) => {
          const item = entries.get(childName);
          if (item) {
            if (item.kind !== "dir") {
              const err = new Error("type mismatch"); err.name = "TypeMismatchError"; throw err;
            }
            return item.wrap();
          }
          if (!create) {
            const err = new Error("not found"); err.name = "NotFoundError"; throw err;
          }
          const dirObj = makeDir(childName);
          entries.set(childName, dirObj);
          return dirObj.wrap();
        },
        async *values() {
          for (const item of [...entries.values()]) yield item.wrap();
        },
        removeEntry: async (childName, { recursive = false } = {}) => {
          const item = entries.get(childName);
          beforeRemove?.(childName);
          if (!recursive && item?.entries?.size) throw new Error("not empty");
          if (!item) {
            const err = new Error("not found"); err.name = "NotFoundError"; throw err;
          }
          item.deleted = true;
          entries.delete(childName);
        },
      });
      const makeFile = (fileName, initial) => {
        const fid = nextId++;
        const record = { kind: "file", name: fileName, _id: fid, data: enc(initial), deleted: false };
        record.wrap = () => ({
          kind: "file",
          name: record.name,
          _id: fid,
          requestPermission: async () => "granted",
          isSameEntry: async other => !!other && other._id === fid,
          getFile: async () => {
            if (record.deleted) {
              const err = new Error("not found"); err.name = "NotFoundError"; throw err;
            }
            return {
              size: record.data.byteLength,
              slice: (start, end) => new Blob([record.data.slice(start, end)]),
              lastModified: 1,
              arrayBuffer: async () => record.data.slice().buffer,
              stream: () => ({ pipeTo: async (dest) => { await dest.write(record.data.slice()); await dest.close(); } }),
            };
          },
          createWritable: async () => {
            if (record.deleted) {
              const err = new Error("not found"); err.name = "NotFoundError"; throw err;
            }
            let next = new Uint8Array(0);
            return {
              write: async (chunk) => {
                if (chunk instanceof Uint8Array) next = chunk.slice();
                else if (chunk && typeof chunk.arrayBuffer === "function") next = new Uint8Array(await chunk.arrayBuffer());
                else if (chunk instanceof ArrayBuffer) next = new Uint8Array(chunk.slice(0));
              },
              close: async () => { record.data = next; afterWrite?.(record); },
              abort: async () => {},
            };
          },
        });
        return record;
      };
      const dirSelf = {
        kind: "dir", name, _id: id, entries,
        wrap: wrapDir,
        addFile: (fileName, text) => { const f = makeFile(fileName, text); entries.set(fileName, f); return f; },
        addDir: (dirName) => { const d = makeDir(dirName); entries.set(dirName, d); return d; },
      };
      return dirSelf;
    };
    return makeDir("root");
  };

  // Browser: rename and move with distinct handles (rescan, Open File, unaffected sibling, and lastSave.link).
  const root = makeBrowserFs();
  const rescanFile = root.addFile("rescan.md", "rescan body");
  const looseFile = root.addFile("loose.md", "loose body");
  const stayFile = root.addFile("stay.md", "stay body");
  const prevFile = root.addFile("prev.md", "prev body");
  const otherFile = root.addFile("other.md", "other body");
  const subDir = root.addDir("sub");
  const rootHandle = root.wrap();
  const subHandle = subDir.wrap();

  const docs = new Map([
    ["rescan", {
      id: "rescan", closed: false, readOnly: false, handle: rescanFile.wrap(), name: "rescan.md",
      text: "rescan edited", baselineText: "rescan body", buffer: rescanFile.data.slice().buffer,
      encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
      directoryRootHandle: rootHandle, directoryRootPath: "", directoryRootName: "root",
      directoryEntryPath: "rescan.md", directoryEntryTauriPath: "",
    }],
    ["loose", {
      id: "loose", closed: false, readOnly: false, handle: looseFile.wrap(), name: "loose.md",
      text: "loose edited", baselineText: "loose body", buffer: looseFile.data.slice().buffer,
      encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "",
      directoryEntryPath: "", directoryEntryTauriPath: "",
    }],
    ["stay", {
      id: "stay", closed: false, readOnly: false, handle: stayFile.wrap(), name: "stay.md",
      text: "stay body", baselineText: "stay body", buffer: stayFile.data.slice().buffer,
      encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: false, lastSave: null, fileWork: null,
      directoryRootHandle: rootHandle, directoryRootPath: "", directoryRootName: "root",
      directoryEntryPath: "stay.md", directoryEntryTauriPath: "",
    }],
    ["linked", {
      id: "linked", closed: false, readOnly: false, handle: prevFile.wrap(), name: "prev.md",
      text: "linked edited", baselineText: "prev body", buffer: prevFile.data.slice().buffer,
      encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
      directoryRootHandle: rootHandle, directoryRootPath: "", directoryRootName: "root",
      directoryEntryPath: "prev.md", directoryEntryTauriPath: "",
    }],
  ]);
  const makeEntry = (fileRecord) => ({
    kind: "file", name: fileRecord.name, path: fileRecord.name,
    fileHandle: fileRecord.wrap(), parentDirectoryHandle: rootHandle, modified: 0,
  });
  const rescanEntry = makeEntry(rescanFile);
  const looseEntry = makeEntry(looseFile);
  const stayEntry = makeEntry(stayFile);
  const prevEntry = makeEntry(prevFile);
  const subEntry = { kind: "dir", name: "sub", path: "sub", directoryHandle: subHandle, parentDirectoryHandle: rootHandle, children: [] };

  const titles = [];
  let tabRenders = 0;
  let promptReply = null;
  const ctx = vm.createContext({
    isTauri: false, supportsFsAccess: true, MAX_FILE_BYTES: 64 * 1024 * 1024,
    documentStates: docs, activeDocumentId: "rescan",
    get fileState() { return docs.get(ctx.activeDocumentId); },
    getDocumentState: id => docs.get(id ?? ctx.activeDocumentId) || null,
    getDocumentTabLabel: state => state.name,
    dirState: {
      handle: rootHandle, files: [rescanEntry, looseEntry, stayEntry, prevEntry, subEntry],
      entryPath: "rescan.md", entryTauriPath: "", selectedPaths: new Set(), lastSelectedPath: "",
      expandedDirs: new Set(), favoriteDirs: new Set(),
    },
    source: { get value() { return docs.get(ctx.activeDocumentId).text; }, set value(v) { docs.get(ctx.activeDocumentId).text = v; } },
    encodingSelect: { value: "utf-8" }, bomCheckbox: { checked: false }, lineEndingSelect: { value: "lf" },
    t: (_g, k) => k, editingText: k => k,
    setStatus: () => {}, setDirtyState: (v) => { docs.get(ctx.activeDocumentId).unsaved = v; },
    setEncodingSelectValue: () => {}, isSaveStateVisible: () => true,
    showSavedNotice: () => {}, removeNotice: () => {}, showNotice: () => {},
    focusSourceAfterSave: () => {}, syncDirectorySelectionForDocument: () => {},
    setCurrentFileName: () => {},
    setAppDocumentTitle: name => { titles.push(name); },
    renderDocumentTabs: () => { tabRenders += 1; },
    renderFileList: () => {}, sortDirectoryFiles: () => {}, saveFavoriteDirs: () => {},
    openTextPrompt: async () => promptReply,
    openConfirmDialog: async () => true,
    rememberVersion: async () => {},
    hasUnreadableBytes: () => false, detectEncodingLoss: () => false,
    encodeFileContent: text => enc(text),
    decodeMarkdownBuffer: buf => ({ text: dec(buf) }),
    normalizePathForCompare: p => String(p || "").replace(/\\/g, "/").toLowerCase(),
    getPathFileName: p => String(p || "").split(/[\\/]/).pop() || "",
    getPathDirectoryName: p => String(p || "").replace(/[\\/][^\\/]+$/, ""),
    getMovedDisplayPath: (target, name) => target ? `${target.path}/${name}` : name,
    getDirectoryDropTargetPath: target => target ? target.path : "",
    findTreeNode: (files, node) => files.includes(node) ? node : null,
    removeFileNode: (files, node) => { const idx = files.indexOf(node); if (idx !== -1) files.splice(idx, 1); },
    appendMovedTreeNode: (target, node) => { if (target) target.children.push(node); else ctx.dirState.files.push(node); },
    hasLoadedTargetNameCollision: () => false,
    isValidRenameTarget: () => true,
    window: { showSaveFilePicker: async () => otherFile.wrap() },
    getSuggestedSaveName: () => "other.md",
    refillPickedFile: async () => {},
    Uint8Array, ArrayBuffer, DataView, Map, Set, Promise, Date, Error,
  });
  for (const name of [
    "createSaveError", "getSaveErrorCode", "describeSaveError", "getSaveErrorDetails",
    "equalFileBytes", "writeFileHandleBytes", "readSaveTarget", "writeSaveTarget",
    "getSaveSnapshot", "isSaveSnapshotCurrent", "ensureWritableHandle", "createLastSave",
    "canUndoLastSave", "queueFileWork", "undoLastSave", "putBackLastSave", "saveFile",
    "findDocumentForIdentity", "isSameBrowserHandle", "collectMovedBrowserFileMatches",
    "applyMovedBrowserFileMatches", "collectMovedBrowserDirMatches", "applyMovedBrowserDirMatches",
    "isPathInsideDirectory", "getNodeParentPath", "getNestedFileHandle",
    "isMoveIntoInvalidTarget", "updateWebMovedNode", "updateActiveMovedEntry",
    "webDirectoryEntryExists", "resolveUniqueWebName", "copyFileHandleToDirectory",
    "copyDirectoryContents", "copyDirectoryHandleToDirectory",
    "refreshMovedBrowserDocumentHandles", "removeVerifiedMoveSource", "fsRenameEntry", "fsMoveEntry",
    "renameDirectoryEntry", "moveDirectoryEntry",
  ]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  for (const race of ["single", "child", "empty", "subdir", "failure"]) {
    const parent = makeBrowserFs(file => {
      if (file.name !== "first") return;
      const copy = target.entries.get("folder");
      if (race === "empty") copy.addFile("note", "");
      if (race === "subdir") copy.addDir("nested").addFile("extra", "external");
      if (race === "failure") copy.addFile("extra", "external");
    }, null, (dir, name) => {
      if (name !== "note") return;
      if (race === "failure") throw new Error("fixture copy failure");
      if (race === "single" || race === "child") dir.addFile(name, "external");
    });
    const target = parent.addDir("target");
    const single = race === "single";
    const folder = single ? parent : parent.addDir("folder");
    if (!single) folder.addFile("first", "keep");
    const nested = race === "subdir" ? folder.addDir("nested") : folder;
    const note = nested.addFile("note", "source");
    const entry = single
      ? { kind: "file", name: "note", fileHandle: note.wrap() }
      : { kind: "dir", name: "folder", directoryHandle: folder.wrap() };
    const expected = race === "failure" ? /fixture copy failure/
      : race === "empty" || race === "subdir" ? /moveExists/ : { code: "FILE_CHANGED" };
    await assert.rejects(ctx.fsMoveEntry({ ...entry, parentDirectoryHandle: parent.wrap() },
      { directoryHandle: target.wrap() }), expected);
    if (!single) {
      assert.equal(parent.entries.get("folder"), folder);
      assert.equal(dec(folder.entries.get("first").data), "keep");
    }
    if (race === "subdir") assert.equal(folder.entries.get("nested"), nested);
    assert.equal(dec(nested.entries.get("note").data), "source");
    const copy = single ? target : target.entries.get("folder");
    if (!single) assert.equal(dec(copy.entries.get("first").data), "keep");
    const dest = race === "subdir" ? copy.entries.get("nested") : copy;
    const kept = race === "subdir" || race === "failure" ? "extra" : "note";
    assert.equal(dec(dest.entries.get(kept).data), race === "empty" ? "" : "external");
    if (race === "subdir") assert.equal(dest.entries.has("note"), false);
  }

  for (const change of ["add", "edit", "replace", "single", "destination", "late"]) {
    const parent = makeBrowserFs(file => {
      if (file.name !== "note") return;
      if (change === "add") folder.addFile("extra", "new");
      if (change === "replace") folder.addFile("note", "old");
      if (change === "edit" || change === "single") note.data = enc("new");
      if (change === "destination") file.data = enc("new");
    }, name => {
      if (change === "late" && name === "folder") folder.addFile("extra", "new");
    });
    const target = parent.addDir("target");
    const single = change === "single";
    const folder = single ? parent : parent.addDir("folder");
    const first = folder.addFile("first", "keep");
    const note = folder.addFile("note", "old");
    const entry = single
      ? { kind: "file", name: "note", fileHandle: note.wrap() }
      : { kind: "dir", name: "folder", directoryHandle: folder.wrap() };
    await assert.rejects(ctx.fsMoveEntry({ ...entry, parentDirectoryHandle: parent.wrap() },
      { directoryHandle: target.wrap() }), change);
    const copy = single ? target : target.entries.get("folder");
    assert.equal(dec(copy.entries.get("note").data), change === "destination" ? "new" : "old");
    if (!single) assert.equal(parent.entries.get("folder"), folder);
    if (change === "add" || change === "late") assert.equal(dec(folder.entries.get("extra").data), "new");
    if (change !== "late") {
      assert.equal(folder.entries.get("first"), first);
      const edited = change === "edit" || change === "single";
      assert.equal(dec(folder.entries.get("note").data), edited ? "new" : "old");
    }
  }

  // An edit can keep both size and timestamp while the final handles are being checked.
  for (const [changed, when] of [["source", 3], ["destination", 3], ["source", 4], ["destination", 4]]) {
    const parent = makeBrowserFs();
    const target = parent.addDir("target");
    const note = parent.addFile("note", "old");
    const source = note.wrap();
    const sameEntry = source.isSameEntry;
    let checks = 0;
    source.isSameEntry = async other => {
      if (++checks === when) {
        const edited = changed === "source" ? note : target.entries.get("note");
        edited.data = enc("new");
      }
      return sameEntry(other);
    };
    await assert.rejects(ctx.fsMoveEntry({
      kind: "file", name: "note", fileHandle: source, parentDirectoryHandle: parent.wrap(),
    }, { directoryHandle: target.wrap() }), /Move interrupted/);
    assert.equal(dec(parent.entries.get("note").data), changed === "source" ? "new" : "old");
    assert.equal(dec(target.entries.get("note").data), changed === "destination" ? "new" : "old");
  }

  // A browser rename copies first. A same-length save to either name must survive.
  for (const change of ["source", "destination", "before write", "late source", "late destination"]) {
    const parent = makeBrowserFs();
    const original = parent.addFile("old.md", "old");
    const source = original.wrap();
    const sameEntry = source.isSameEntry;
    let checks = 0;
    source.isSameEntry = async other => {
      if (++checks === 4 && change.startsWith("late ")) {
        const edited = change === "late source" ? original : parent.entries.get("new.md");
        edited.data = enc("new");
      }
      return sameEntry(other);
    };
    const write = ctx.writeFileHandleBytes;
    ctx.writeFileHandleBytes = async (...args) => {
      const copy = parent.entries.get("new.md");
      if (change === "before write") copy.data = enc("new");
      await write(...args);
      if (change === "source") original.data = enc("new");
      if (change === "destination") copy.data = enc("new");
    };
    await assert.rejects(ctx.fsRenameEntry({
      name: original.name, fileHandle: source, parentDirectoryHandle: parent.wrap(),
    }, "new.md"), change === "before write" ? { code: "FILE_CHANGED" } : /Move interrupted/);
    ctx.writeFileHandleBytes = write;
    assert.equal(dec(parent.entries.get("old.md").data), change.endsWith("source") ? "new" : "old");
    assert.equal(dec(parent.entries.get("new.md").data), change.endsWith("source") ? "old" : "new");
  }

  // 1. Rename a file whose tree handle differs from the open document's handle (e.g., after rescan).
  promptReply = "rescan-renamed.md";
  await ctx.renameDirectoryEntry(rescanEntry);
  assert.equal(docs.get("rescan").name, "rescan-renamed.md");
  assert.equal(docs.get("rescan").directoryEntryPath, "rescan-renamed.md");
  assert.equal(await docs.get("rescan").handle.isSameEntry(rescanEntry.fileHandle), true, "handle switches to renamed file");
  assert.equal(titles.at(-1), "rescan-renamed.md");
  assert.equal(await ctx.saveFile({ documentId: "rescan" }), true, "Ctrl+S saves to the renamed file");
  assert.equal(dec(root.entries.get("rescan-renamed.md").data), "rescan edited");
  assert.equal(docs.get("stay").name, "stay.md");
  assert.equal(await docs.get("stay").handle.isSameEntry(stayEntry.fileHandle), true, "other open document stays unchanged");

  // 2. Rename a file that was opened via Open File (no directory metadata), while it is a background tab.
  const tabsBefore = tabRenders;
  promptReply = "loose-renamed.md";
  await ctx.renameDirectoryEntry(looseEntry);
  assert.equal(docs.get("loose").name, "loose-renamed.md");
  assert.equal(docs.get("loose").directoryEntryPath, "", "Open File document keeps empty directory path");
  assert.equal(await docs.get("loose").handle.isSameEntry(looseEntry.fileHandle), true, "Open File handle switches to renamed file");
  assert.ok(tabRenders > tabsBefore, "tabs are redrawn for background rename");
  ctx.activeDocumentId = "loose";
  assert.equal(await ctx.saveFile({ documentId: "loose" }), true, "Open File document saves after rename");
  assert.equal(dec(root.entries.get("loose-renamed.md").data), "loose edited");

  // 3. Move that Open File document into a subfolder, then save again.
  docs.get("loose").text = "loose moved";
  await ctx.moveDirectoryEntry(looseEntry, subEntry);
  assert.equal(await docs.get("loose").handle.isSameEntry(looseEntry.fileHandle), true, "moved Open File handle switches");
  assert.equal(await ctx.saveFile({ documentId: "loose" }), true, "moved Open File document saves");
  assert.equal(dec(subDir.entries.get("loose-renamed.md").data), "loose moved");

  // 4. Browser: Save As -> rename earlier file -> Undo save -> Save.
  ctx.activeDocumentId = "linked";
  assert.equal(await ctx.saveFile({ documentId: "linked", forcePick: true }), true);
  assert.ok(docs.get("linked").lastSave?.link, "Save As created lastSave.link");
  promptReply = "prev-renamed.md";
  await ctx.renameDirectoryEntry(prevEntry);
  await ctx.undoLastSave("linked");
  assert.equal(docs.get("linked").name, "prev-renamed.md", "Undo save reconnects to the renamed earlier file");
  assert.equal(await docs.get("linked").handle.isSameEntry(prevEntry.fileHandle), true);
  assert.equal(await ctx.saveFile({ documentId: "linked" }), true, "Save after Undo writes to the renamed earlier file");
  assert.equal(dec(root.entries.get("prev-renamed.md").data), "linked edited");
  assert.equal(dec(root.entries.get("other.md").data), "other body");

  // 4b. Browser: moving a directory after reopening the same root folder (new dirState.handle wrapper)
  // AND with an Open File document inside the moved directory keeps both documents savable.
  const folderSrc = root.addDir("notes");
  const reopenedDocFile = folderSrc.addFile("inside.md", "inside body");
  const openFileInside = folderSrc.addFile("picked.md", "picked body");
  const archiveDir = root.addDir("archive");
  const oldRootWrapper = root.wrap();
  const reopenedRootWrapper = root.wrap();
  ctx.dirState.handle = reopenedRootWrapper;
  const notesEntry = {
    kind: "dir", name: "notes", path: "notes",
    directoryHandle: folderSrc.wrap(), parentDirectoryHandle: reopenedRootWrapper, children: [],
  };
  const archiveEntry = {
    kind: "dir", name: "archive", path: "archive",
    directoryHandle: archiveDir.wrap(), parentDirectoryHandle: reopenedRootWrapper, children: [],
  };
  ctx.dirState.files.push(notesEntry, archiveEntry);
  docs.set("reopened", {
    id: "reopened", closed: false, readOnly: false, handle: reopenedDocFile.wrap(), name: "inside.md",
    text: "inside edited", baselineText: "inside body", buffer: reopenedDocFile.data.slice().buffer,
    encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
    directoryRootHandle: oldRootWrapper, directoryRootPath: "", directoryRootName: "root",
    directoryEntryPath: "notes/inside.md", directoryEntryTauriPath: "",
  });
  docs.set("pickedInside", {
    id: "pickedInside", closed: false, readOnly: false, handle: openFileInside.wrap(), name: "picked.md",
    text: "picked edited", baselineText: "picked body", buffer: openFileInside.data.slice().buffer,
    encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
    directoryRootHandle: null, directoryRootPath: "", directoryRootName: "",
    directoryEntryPath: "", directoryEntryTauriPath: "",
  });
  ctx.activeDocumentId = "reopened";
  await ctx.moveDirectoryEntry(notesEntry, archiveEntry);
  assert.equal(docs.get("reopened").directoryEntryPath, "archive/notes/inside.md", "reopened folder doc path updates on dir move");
  assert.equal(await ctx.saveFile({ documentId: "reopened" }), true, "reopened folder doc saves after parent dir move");
  assert.equal(dec(archiveDir.entries.get("notes").entries.get("inside.md").data), "inside edited");
  ctx.activeDocumentId = "pickedInside";
  assert.equal(docs.get("pickedInside").directoryEntryPath, "", "Open File doc keeps empty directoryEntryPath");
  assert.equal(await ctx.saveFile({ documentId: "pickedInside" }), true, "Open File doc inside moved dir saves");
  assert.equal(dec(archiveDir.entries.get("notes").entries.get("picked.md").data), "picked edited");

  // 5. Desktop: Save As -> rename earlier file -> Undo save -> Save (plus parent folder rename).
  const norm = p => String(p || "").replace(/\\/g, "/");
  const tauriFiles = new Map([
    ["C:/root/sub/first.md", enc("first body")],
    ["C:/root/other.md", enc("other body")],
  ]);
  const digest = data => Buffer.from(data).toString("base64");
  const tauriDocs = new Map([
    ["doc", {
      id: "doc", closed: false, readOnly: false,
      handle: { name: "first.md", tauriPath: "C:/root/sub/first.md" },
      name: "first.md", text: "desktop edited", baselineText: "first body",
      buffer: tauriFiles.get("C:/root/sub/first.md").slice().buffer,
      encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: true, lastSave: null, fileWork: null,
      directoryRootHandle: "C:/root", directoryRootPath: "C:/root", directoryRootName: "root",
      directoryEntryPath: "sub/first.md", directoryEntryTauriPath: "C:/root/sub/first.md",
    }],
  ]);
  const desktopCtx = vm.createContext({
    isTauri: true, supportsFsAccess: true, MAX_FILE_BYTES: 64 * 1024 * 1024,
    documentStates: tauriDocs, activeDocumentId: "doc",
    get fileState() { return tauriDocs.get("doc"); },
    getDocumentState: id => tauriDocs.get(id ?? "doc") || null,
    getDocumentTabLabel: s => s.name,
    dirState: { handle: "C:/root", entryPath: "sub/first.md", entryTauriPath: "C:/root/sub/first.md" },
    source: { get value() { return tauriDocs.get("doc").text; }, set value(v) { tauriDocs.get("doc").text = v; } },
    encodingSelect: { value: "utf-8" }, bomCheckbox: { checked: false }, lineEndingSelect: { value: "lf" },
    t: (_g, k) => k, editingText: k => k,
    setStatus: () => {}, setDirtyState: v => { tauriDocs.get("doc").unsaved = v; },
    setEncodingSelectValue: () => {}, isSaveStateVisible: () => true,
    showSavedNotice: () => {}, removeNotice: () => {}, showNotice: () => {},
    focusSourceAfterSave: () => {}, syncDirectorySelectionForDocument: () => {},
    setAppDocumentTitle: () => {}, renderDocumentTabs: () => {},
    openConfirmDialog: async () => true, rememberVersion: async () => {},
    hasUnreadableBytes: () => false, detectEncodingLoss: () => false,
    encodeFileContent: text => enc(text), decodeMarkdownBuffer: buf => ({ text: dec(buf) }),
    getPathFileName: p => norm(p).split("/").pop() || "",
    normalizePathForCompare: p => norm(p).toLowerCase(),
    getPathDirectoryName: p => norm(p).replace(/\/[^/]+$/, ""),
    getSuggestedSaveName: () => "other.md",
    TAURI_RAW_PATH_HEADER: "x-path", encodeTauriPathHeader: value => value,
    getTauriFileHandle: p => ({ name: norm(p).split("/").pop() || "", tauriPath: p }),
    hashFileBytes: async data => digest(data),
    invokeTauri: async (command, args) => {
      if (command === "desktop_save_file_dialog") return "C:/root/other.md";
      if (command === "desktop_save_target_exists") return tauriFiles.has(norm(args.path));
      const data = tauriFiles.get(norm(args.path));
      if (!data) throw new Error("not found");
      return data.slice().buffer;
    },
    invokeTauriRaw: async (_command, data, headers) => {
      const path = norm(headers["x-path"]);
      assert.equal(headers["x-expected-version"], tauriFiles.has(path) ? digest(tauriFiles.get(path)) : "new");
      tauriFiles.set(path, new Uint8Array(data).slice());
    },
    Uint8Array, ArrayBuffer, DataView, Map, Set, Promise, Date, Error,
  });
  for (const name of [
    "createSaveError", "getSaveErrorCode", "describeSaveError", "getSaveErrorDetails",
    "equalFileBytes", "bytesToArrayBuffer", "readSaveTarget", "writeSaveTarget",
    "getSaveSnapshot", "isSaveSnapshotCurrent", "ensureWritableHandle", "createLastSave",
    "canUndoLastSave", "queueFileWork", "undoLastSave", "putBackLastSave", "saveFile",
    "isPathInsideDirectory", "updateActiveMovedEntry",
  ]) {
    vm.runInContext(extractFunction(name), desktopCtx);
  }
  assert.equal(await desktopCtx.saveFile({ forcePick: true }), true);
  assert.ok(tauriDocs.get("doc").lastSave?.link, "Desktop Save As created lastSave.link");
  // Rename the earlier file and its parent folder.
  tauriFiles.set("C:/root/sub/first-renamed.md", tauriFiles.get("C:/root/sub/first.md"));
  tauriFiles.delete("C:/root/sub/first.md");
  desktopCtx.updateActiveMovedEntry("sub/first.md", "sub/first-renamed.md", "C:/root/sub/first.md", "C:/root/sub/first-renamed.md", null, null, "file");
  tauriFiles.set("C:/root/sub2/first-renamed.md", tauriFiles.get("C:/root/sub/first-renamed.md"));
  tauriFiles.delete("C:/root/sub/first-renamed.md");
  desktopCtx.updateActiveMovedEntry("sub", "sub2", "C:/root/sub", "C:/root/sub2", null, null, "dir");
  const linkAfter = tauriDocs.get("doc").lastSave.link;
  assert.deepEqual(
    [linkAfter.handle.tauriPath, linkAfter.name, linkAfter.directoryEntryPath, linkAfter.directoryEntryTauriPath],
    ["C:/root/sub2/first-renamed.md", "first-renamed.md", "sub2/first-renamed.md", "C:/root/sub2/first-renamed.md"]
  );
  await desktopCtx.undoLastSave("doc");
  assert.equal(tauriDocs.get("doc").handle.tauriPath, "C:/root/sub2/first-renamed.md");
  assert.equal(tauriDocs.get("doc").name, "first-renamed.md");
  assert.equal(await desktopCtx.saveFile(), true, "Desktop Save after Undo writes to the renamed/moved earlier file");
  assert.equal(dec(tauriFiles.get("C:/root/sub2/first-renamed.md")), "desktop edited");
  assert.equal(dec(tauriFiles.get("C:/root/other.md")), "other body");

  // 6. Desktop: renaming a file in folderB does not touch folderA/README.md, mixed-case Windows paths match,
  // and Open File active document renames update name, title, and tabs.
  let desktopTabRenders = 0;
  const desktopTitles = [];
  desktopCtx.renderDocumentTabs = () => { desktopTabRenders += 1; };
  desktopCtx.setAppDocumentTitle = name => { desktopTitles.push(name); };
  tauriDocs.set("folderA", {
    id: "folderA", closed: false, readOnly: false,
    handle: { name: "README.md", tauriPath: "C:\\work\\folderA\\README.md" },
    name: "README.md", text: "a", baselineText: "a", buffer: enc("a").buffer,
    encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: false, lastSave: {
      bytes: enc("prev").buffer, buffer: enc("prev").buffer, baselineText: "prev",
      link: {
        handle: { name: "README.md", tauriPath: "C:\\work\\folderA\\README.md" },
        name: "README.md", directoryRootHandle: "C:\\work\\folderA", directoryRootPath: "C:\\work\\folderA",
        directoryRootName: "folderA", directoryEntryPath: "README.md", directoryEntryTauriPath: "C:\\work\\folderA\\README.md",
      },
    },
    fileWork: null,
    directoryRootHandle: "C:\\work\\folderA", directoryRootPath: "C:\\work\\folderA", directoryRootName: "folderA",
    directoryEntryPath: "README.md", directoryEntryTauriPath: "C:\\work\\folderA\\README.md",
  });
  tauriDocs.set("mixedCase", {
    id: "mixedCase", closed: false, readOnly: false,
    handle: { name: "a.md", tauriPath: "c:\\Work\\Docs\\a.md" },
    name: "a.md", text: "m", baselineText: "m", buffer: enc("m").buffer,
    encoding: "utf-8", bom: false, lineEnding: "lf", unsaved: false, lastSave: null, fileWork: null,
    directoryRootHandle: null, directoryRootPath: "", directoryRootName: "",
    directoryEntryPath: "", directoryEntryTauriPath: "",
  });
  desktopCtx.dirState.handle = "C:\\work\\folderB";
  desktopCtx.updateActiveMovedEntry("README.md", "CHANGELOG.md", "C:\\work\\folderB\\README.md", "C:\\work\\folderB\\CHANGELOG.md", null, null, "file");
  assert.equal(tauriDocs.get("folderA").name, "README.md", "different folder's README.md is untouched");
  assert.equal(tauriDocs.get("folderA").directoryEntryPath, "README.md");
  assert.equal(tauriDocs.get("folderA").lastSave.link.name, "README.md");

  desktopCtx.activeDocumentId = "mixedCase";
  const rendersBefore = desktopTabRenders;
  desktopCtx.updateActiveMovedEntry("a.md", "b.md", "C:\\work\\docs\\a.md", "C:\\work\\docs\\b.md", null, null, "file");
  assert.equal(tauriDocs.get("mixedCase").handle.tauriPath, "C:/work/docs/b.md", "Windows mixed-case path matches");
  assert.equal(tauriDocs.get("mixedCase").name, "b.md", "Open File active doc updates name on Tauri rename");
  assert.equal(desktopTitles.at(-1), "b.md", "active doc title updates on Tauri rename");
  assert.ok(desktopTabRenders > rendersBefore, "active doc rename redraws tabs");
  assert.doesNotMatch(extractFunction("renameDirectoryEntry"), /if \(dirState\.entryPath === entry\.path\)\s*\{\s*setAppDocumentTitle\(entry\.name\);/, "folder rename must not overwrite open document title");

  // 7. Save As pickPending token: a queued second Save As keeps blocking a third while its picker is open.
  let pickStarts = 0;
  let releaseWrite1, releasePick2;
  const pickDoc = { id: "p", closed: false, unsaved: true, fileWork: null, pickPending: false };
  const pickCtx = vm.createContext({
    activeDocumentId: "p",
    getDocumentState: () => pickDoc,
    removeNotice: () => {},
    selectDocumentTab: () => {},
    reportSaveFailure: () => {},
    saveFile: async ({ forcePick }) => {
      pickStarts += 1;
      if (pickStarts === 1) {
        if (forcePick) pickDoc.pickPending = false;
        await new Promise(resolve => { releaseWrite1 = resolve; });
        return true;
      }
      await new Promise(resolve => { releasePick2 = resolve; });
      if (forcePick) pickDoc.pickPending = false;
      return true;
    },
    Symbol, Promise,
  });
  vm.runInContext(extractFunction("queueFileWork") + "\n" + extractFunction("runSave"), pickCtx);
  const saveAs1 = pickCtx.runSave({ forcePick: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  const saveAs2 = pickCtx.runSave({ forcePick: true });
  releaseWrite1();
  await saveAs1;
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(pickDoc.pickPending, "second Save As keeps its own pickPending token after first finishes");
  assert.equal(await pickCtx.runSave({ forcePick: true }), false, "third Save As is ignored while second picker is open");
  assert.equal(pickStarts, 2);
  releasePick2();
  await saveAs2;
  assert.equal(pickDoc.pickPending, false);
}

// External file change detection: stamp comparison, settle delay, blocking guards, dismiss memory, and desktop IPC.
{
  const enc = text => new TextEncoder().encode(text);
  const makeExternalHarness = ({ isTauri = false, initial = "hello", modified = 1_000_000 } = {}) => {
    let diskBytes = enc(initial);
    let diskModified = modified;
    let diskExists = true;
    let perm = "granted";
    let readErrors = 0;
    let now = modified + 10_000;
    let nextTimerId = 1;
    const timers = new Map();
    const notices = [];
    const removed = [];
    let blockingOpen = false;
    let queryPermCalls = 0;
    let requestPermCalls = 0;
    let getFileCalls = 0;
    let stampCalls = 0;

    const handle = isTauri
      ? { name: "note.md", tauriPath: "C:/root/note.md" }
      : {
          kind: "file",
          name: "note.md",
          isSameEntry: async other => other === handle,
          queryPermission: async () => { queryPermCalls += 1; return perm; },
          requestPermission: async () => { requestPermCalls += 1; return "granted"; },
          getFile: async () => {
            getFileCalls += 1;
            if (!diskExists) {
              const err = new Error("not found"); err.name = "NotFoundError"; throw err;
            }
            if (readErrors > 0) {
              readErrors -= 1;
              throw new Error("busy");
            }
            return {
              size: diskBytes.byteLength,
              lastModified: diskModified,
              arrayBuffer: async () => diskBytes.slice().buffer,
            };
          },
          createWritable: async () => {
            let next = new Uint8Array(0);
            return {
              write: async chunk => { next = new Uint8Array(chunk).slice(); },
              close: async () => { diskBytes = next; diskModified += 5000; diskExists = true; },
              abort: async () => {},
            };
          },
        };
    const state = {
      id: "doc", closed: false, readOnly: false, handle, name: "note.md",
      text: initial, baselineText: initial, buffer: diskBytes.slice().buffer,
      encoding: "utf-8", encodingChosen: false, bom: false, lineEnding: "lf", unsaved: false,
      lastSave: null, savedAt: null, download: null, fileWork: null,
      emptiedByPicker: false, saveInProgress: false, encodingChangeInProgress: false,
      diskStamp: { modified: diskModified, size: diskBytes.byteLength },
      dismissedDiskBytes: null, dismissedOversizeStamp: null, dismissedMissing: false,
      previousContent: null, externalUpdatedAt: null, externalConflict: null, externalMissing: null,
      lastSaveOtherTargetError: false,
      externalPendingBytes: null, externalPendingMissing: false,
      externalPendingSince: 0, externalCheckTextAtStart: null,
      externalReadRetries: 0, externalCheckTimer: null, externalCheckRunning: false, externalCheckQueued: false,
      undoStack: [], redoStack: [], sourceScrollTop: 0, selectionStart: 0, selectionEnd: 0,
      viewMode: "markdown",
      notices: [],
    };
    const docs = new Map([["doc", state]]);
    let sourceScrollTop = 0;
    let selectionStart = 0;
    let selectionEnd = 0;
    const diffCalls = [];
    const applySourceCalls = [];
    const findRefreshes = [];
    const confirmCalls = [];
    const pickerCalls = [];
    const statusCalls = [];
    const rememberVersionCalls = [];
    const extraFiles = new Map();
    let confirmAnswer = true;
    let clockLabel = "14:05";
    let tauriWriteConflictOnce = false;
    let saveAsTargetName = null;
    let outlineRenders = 0;
    let contentRenders = 0;
    const makeExtraHandle = name => {
      let bytes = new Uint8Array(0);
      const entry = {
        name,
        isSameEntry: async other => other === entry,
        queryPermission: async () => "granted",
        requestPermission: async () => "granted",
        getFile: async () => ({ size: bytes.byteLength, lastModified: now, arrayBuffer: async () => bytes.slice().buffer }),
        createWritable: async () => {
          let next = new Uint8Array(0);
          return {
            write: async chunk => { next = new Uint8Array(chunk).slice(); },
            close: async () => { bytes = next; },
            abort: async () => {},
          };
        },
        readText: () => new TextDecoder().decode(bytes),
      };
      extraFiles.set(name, entry);
      return entry;
    };
    const ctx = vm.createContext({
      isTauri, supportsFsAccess: true, MAX_FILE_BYTES: 64 * 1024 * 1024,
      EXTERNAL_CHECK_RETRY_MS: 1000, EXTERNAL_WRITE_SETTLE_MS: 1000, EXTERNAL_READ_MAX_RETRIES: 5,
      activeDocumentId: "doc", documentStates: docs,
      get fileState() { return docs.get(ctx.activeDocumentId); },
      getDocumentState: id => docs.get(id ?? ctx.activeDocumentId) || null,
      getDocumentTabLabel: s => s.name,
      source: {
        get value() { return state.text; },
        set value(v) { state.text = v; },
        get scrollTop() { return sourceScrollTop; },
        set scrollTop(v) { sourceScrollTop = v; },
        get selectionStart() { return selectionStart; },
        get selectionEnd() { return selectionEnd; },
        clientHeight: 400,
        setSelectionRange(a, b) { selectionStart = a; selectionEnd = b; },
        getBoundingClientRect: () => ({ top: 100 }),
      },
      preview: {
        scrollTop: 0, scrollHeight: 1000, clientHeight: 400, children: [],
        getBoundingClientRect: () => ({ top: 100 }),
      },
      cardVisibility: { source: true, preview: true, fileList: true },
      editorPanel: { classList: { contains: () => false } },
      encodingSelect: { value: "utf-8" }, bomCheckbox: { checked: false }, lineEndingSelect: { value: "lf" },
      sourceIsComposing: false, sourceProgrammaticChange: false, outlineVisible: true,
      lineRanges: [], lineHeights: [],
      document: { querySelector: () => (blockingOpen ? {} : null) },
      window: {
        showSaveFilePicker: async opts => {
          pickerCalls.push(opts);
          const chosenName = saveAsTargetName || opts.suggestedName;
          if (chosenName === state.name && !diskExists) {
            return handle;
          }
          return makeExtraHandle(chosenName);
        },
      },
      getComputedStyle: () => ({ paddingTop: "0" }),
      getSourceLineHeightPx: () => 20,
      getLineTop: idx => idx * 20,
      t: (_g, key) => key + ({ fileReloadedAt: " {time}", overwriteExternalConfirm: " {name}" }[key] || ""), editingText: key => key,
      formatClockTime: () => clockLabel,
      setStatus: (msg, isErr) => { statusCalls.push({ msg, isErr: !!isErr }); }, setDirtyState: v => { state.unsaved = v; },
      renderSaveState: () => {},
      setEncodingSelectValue: v => { ctx.encodingSelect.value = v; },
      updateEncodingControls: () => {},
      updateEditorMetrics: () => {
        const lines = state.text.split("\n");
        ctx.lineRanges = lines.map((l, i) => ({ start: i, end: i + l.length, text: l }));
        ctx.lineHeights = lines.map(() => 20);
      },
      updateSourceScrollChrome: () => {}, updateEofMarker: () => {},
      updateScrollSyncAnchors: () => {}, syncScroll: () => {},
      renderContent: () => { contentRenders += 1; },
      isFindBarOpen: () => true,
      refreshFindMatches: (pos, keep) => { findRefreshes.push([pos, keep]); },
      renderOutline: () => { outlineRenders += 1; },
      openDiffView: opts => { diffCalls.push(opts); },
      applySourceTextChange: (next, a, b) => {
        applySourceCalls.push(next);
        state.text = next;
        selectionStart = a;
        selectionEnd = b;
        state.unsaved = true;
      },
      setAppDocumentTitle: () => {}, renderDocumentTabs: () => {}, isSaveStateVisible: () => true,
      showSavedNotice: () => {}, focusSourceAfterSave: () => {}, syncDirectorySelectionForDocument: () => {},
      getPathDirectoryName: p => p.slice(0, p.lastIndexOf("\\")),
      normalizePathForCompare: p => String(p || "").toLowerCase(),
      getTauriFileHandle: p => (p === handle.tauriPath ? handle : { name: p.split("\\").pop(), tauriPath: p }),
      openConfirmDialog: async (title, msg, label) => { confirmCalls.push({ title, msg, label }); return confirmAnswer; },
      rememberVersion: async (dest, orig, origBuf, origEnc) => { rememberVersionCalls.push({ dest, orig, origBuf, origEnc }); },
      detectEncodingLoss: () => false,
      detectLineEnding: text => text.includes("\r\n") ? "crlf" : "lf",
      encodeFileContent: text => enc(text),
      decodeBuffer: (buf, encoding, opts) => new TextDecoder(encoding, opts).decode(buf),
      decodeMarkdownBuffer: buf => ({ text: new TextDecoder("utf-8").decode(buf), encoding: "utf-8", hasBom: false }),
      refillPickedFile: async () => {},
      showNotice: notice => { notices.push(notice); },
      removeNotice: (kind, id) => { removed.push([kind, id]); },
      setTimeout: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
      clearTimeout: id => { timers.delete(id); },
      Date: { now: () => now },
      TAURI_RAW_PATH_HEADER: "x-path", encodeTauriPathHeader: v => v,
      hashFileBytes: async buf => Buffer.from(buf).toString("base64"),
      invokeTauri: async (cmd, args) => {
        if (cmd === "desktop_file_stamp") {
          stampCalls += 1;
          if (!diskExists) return { exists: false, modified: 0, size: 0 };
          return { exists: true, modified: diskModified, size: diskBytes.byteLength };
        }
        if (cmd === "desktop_save_target_exists") return diskExists;
        if (cmd === "desktop_read_file_bytes") {
          if (readErrors > 0) { readErrors -= 1; throw new Error("busy"); }
          return diskBytes.slice().buffer;
        }
        if (cmd === "desktop_save_file_dialog") {
          pickerCalls.push(args);
          return `C:/root/${saveAsTargetName || args.suggestedName}`;
        }
        throw new Error("unexpected command: " + cmd);
      },
      invokeTauriRaw: async (_cmd, data, headers) => {
        if (tauriWriteConflictOnce) {
          tauriWriteConflictOnce = false;
          throw "FILE_CHANGED: File changed on disk.";
        }
        const expected = headers["x-expected-version"];
        const actual = diskExists ? Buffer.from(diskBytes).toString("base64") : "new";
        if (expected && expected !== actual) {
          throw "FILE_CHANGED: File changed on disk.";
        }
        diskBytes = new Uint8Array(data).slice();
        diskModified += 5000;
        diskExists = true;
      },
      Uint8Array, ArrayBuffer, DataView, Number, String, Math, Infinity, Array, Map, Set, Promise, Error, Symbol,
    });
    const tableStart = html.indexOf("const SAVE_ERROR_NAMES = {");
    vm.runInContext(html.slice(tableStart, html.indexOf("function createSaveError(", tableStart)), ctx);
    for (const name of [
      "parseTauriErrorCode", "createSaveError", "getSaveErrorCode", "describeSaveError", "getSaveErrorDetails",
      "looksLikeUtf16WithoutBom", "isBinaryBuffer", "isBinaryBufferForState", "hasUnreadableBytes",
      "getSuggestedSaveName", "buildCopySuggestedName",
      "equalFileBytes", "bytesToArrayBuffer", "writeFileHandleBytes", "readSaveTarget", "writeSaveTarget",
      "getSaveSnapshot", "isSaveSnapshotCurrent", "ensureWritableHandle", "createLastSave",
      "canUndoLastSave", "queueFileWork", "undoLastSave", "putBackLastSave", "saveFile",
      "reportSaveFailure", "runSave",
      "pushDocumentUndoSnapshot",
      "sameDiskStamp", "clearExternalCheckTimer", "readFileStamp", "refreshDocumentDiskStamp",
      "isAnyBlockingDialogOpen", "shouldDeferExternalCheck", "scheduleExternalFileCheck",
      "detectBomForBytes", "decodeDiskBytesForState", "findTopVisibleSourceLine", "mapLineAndOffsetAcrossEdit",
      "isSourcePanelHidden", "getPreviewBlockKey", "mapBlockIndexAcrossDiff",
      "capturePreviewReadingAnchor", "restorePreviewReadingAnchor",
      "trackAsyncPreviewAnchor", "reapplyActivePreviewAnchor", "notifyPreviewScrolled",
      "showExternalUpdatedNotice", "showExternalMissingNotice", "showExternalChangedConflictNotice",
      "applyDiskContent", "handleExternalFileChange", "checkActiveDocumentExternalChange",
    ]) {
      vm.runInContext(extractFunction(name), ctx);
    }
    vm.runInContext("let previewAnchorGeneration = 0, pendingExternalPreviewAnchor = null, activePreviewReadingAnchor = null;", ctx);
    const flushTimers = async () => {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, entry] of pending) await entry.fn();
      for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    };
    return {
      ctx, state, notices, removed, timers, flushTimers, diffCalls, applySourceCalls, findRefreshes,
      confirmCalls, pickerCalls, statusCalls, rememberVersionCalls, extraFiles,
      counts: () => ({ contentRenders, outlineRenders }),
      getDiskText: () => new TextDecoder().decode(diskBytes),
      setDisk: (text, mod) => { diskBytes = enc(text); diskModified = mod; diskExists = true; },
      setDiskRaw: (rawBytes, mod) => { diskBytes = new Uint8Array(rawBytes); diskModified = mod; diskExists = true; },
      setMissing: () => { diskExists = false; },
      setNow: value => { now = value; },
      setClockLabel: value => { clockLabel = value; },
      setPerm: value => { perm = value; },
      setReadErrors: count => { readErrors = count; },
      setBlocking: value => { blockingOpen = value; },
      setConfirmAnswer: value => { confirmAnswer = value; },
      setSaveAsTargetName: value => { saveAsTargetName = value; },
      setTauriWriteConflictOnce: value => { tauriWriteConflictOnce = value; },
      stats: () => ({ queryPermCalls, requestPermCalls, getFileCalls, stampCalls }),
    };
  };

  // 1. Timestamp changes with identical bytes -> updates diskStamp, no notice.
  const sameContent = makeExternalHarness({ initial: "hello", modified: 1_000_000 });
  sameContent.setDisk("hello", 1_005_000);
  sameContent.setNow(1_010_000);
  await sameContent.ctx.checkActiveDocumentExternalChange();
  assert.equal(sameContent.notices.length, 0, "timestamp-only change shows no notice");
  assert.equal(sameContent.state.diskStamp.modified, 1_005_000, "diskStamp refreshes silently");

  // 2. Own save and own Undo save update diskStamp so returning focus shows no notice.
  const ownOps = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  ownOps.state.text = "v2";
  ownOps.state.unsaved = true;
  await ownOps.ctx.saveFile();
  ownOps.setNow(1_020_000);
  await ownOps.ctx.checkActiveDocumentExternalChange();
  assert.equal(ownOps.notices.length, 0, "own save does not trigger external-change notice");
  await ownOps.ctx.undoLastSave();
  ownOps.setNow(1_030_000);
  await ownOps.ctx.checkActiveDocumentExternalChange();
  assert.equal(ownOps.notices.length, 0, "own Undo save does not trigger external-change notice");

  // 3. Unsaved external change shows conflict notice; dismissing with × suppresses repeat for identical bytes, but new bytes notify again.
  const external = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  external.state.unsaved = true;
  external.state.text = "my unsaved edit";
  external.setDisk("from AI", 1_005_000);
  external.setNow(1_010_000);
  await external.ctx.checkActiveDocumentExternalChange();
  assert.equal(external.notices.length, 1);
  assert.equal(external.notices[0].kind, "fileChanged");
  assert.equal(external.notices[0].title(), "fileChangedElsewhere");
  assert.equal(external.state.text, "my unsaved edit", "unsaved text is not replaced automatically");
  external.notices[0].onClose();
  // Touched again with same content -> stays suppressed.
  external.setDisk("from AI", 1_008_000);
  external.setNow(1_015_000);
  await external.ctx.checkActiveDocumentExternalChange();
  assert.equal(external.notices.length, 1, "dismissed external content is not shown again");
  // Further modified with different content -> notifies again.
  external.setDisk("from AI v2", 1_012_000);
  external.setNow(1_020_000);
  await external.ctx.checkActiveDocumentExternalChange();
  assert.equal(external.notices.length, 2, "newer different content notifies again");

  // 4. Blocking conditions (IME composing and open modal/dialog) defer check and retry after 1s.
  for (const toggle of [
    h => { h.ctx.sourceIsComposing = true; return () => { h.ctx.sourceIsComposing = false; }; },
    h => { h.setBlocking(true); return () => { h.setBlocking(false); }; },
    h => { h.state.encodingChangeInProgress = true; return () => { h.state.encodingChangeInProgress = false; }; },
  ]) {
    const blocked = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
    blocked.setDisk("changed", 1_005_000);
    blocked.setNow(1_010_000);
    const release = toggle(blocked);
    await blocked.ctx.checkActiveDocumentExternalChange();
    assert.equal(blocked.notices.length, 0, "deferred while busy/dialog open");
    assert.equal(blocked.timers.size, 1, "schedules 1s retry");
    release();
    await blocked.flushTimers();
    assert.equal(blocked.notices.length, 1, "notifies once unblocked");
    assert.equal(blocked.state.text, "changed", "clean document auto-reloads once unblocked");
  }

  // 5. Unstable writes (<1s old) wait 1s and require 2 consecutive identical reads; typing 1 char in between cancels auto-reload.
  const settling = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  settling.setDisk("partial", 1_005_000);
  settling.setNow(1_005_200); // 200ms old -> unstable
  await settling.ctx.checkActiveDocumentExternalChange();
  assert.equal(settling.notices.length, 0, "recent write waits before notifying");
  assert.equal(settling.timers.size, 1);
  settling.setDisk("final text", 1_005_800); // still changing on 2nd read
  settling.setNow(1_006_200);
  await settling.flushTimers();
  assert.equal(settling.notices.length, 0, "changing bytes wait another second");
  settling.setNow(1_007_200);
  await settling.flushTimers();
  assert.equal(settling.notices.length, 1, "reloads after two consecutive identical reads");
  assert.equal(settling.state.text, "final text");

  const typedDuringSettle = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  typedDuringSettle.setDisk("from disk", 1_005_000);
  typedDuringSettle.setNow(1_005_200);
  await typedDuringSettle.ctx.checkActiveDocumentExternalChange();
  typedDuringSettle.state.text = "v1x";
  typedDuringSettle.setNow(1_006_500);
  await typedDuringSettle.flushTimers();
  assert.equal(typedDuringSettle.state.text, "v1x", "typing 1 char during 1s settle keeps typed text");
  assert.equal(typedDuringSettle.notices[0].title(), "fileChangedElsewhere", "shows conflict notice instead of replacing");

  // 6. Auto-reload preserves reading line when 3 lines are inserted above, refreshes find/outline, and restores previous content without touching disk.
  const lines10 = Array.from({ length: 10 }, (_, i) => `L${i + 1}`).join("\n");
  const lines13 = ["NEW1", "NEW2", "NEW3", ...Array.from({ length: 10 }, (_, i) => `L${i + 1}`)].join("\n");
  const reloadEdit = makeExternalHarness({ initial: lines10, modified: 1_000_000 });
  reloadEdit.ctx.updateEditorMetrics();
  reloadEdit.ctx.source.scrollTop = 5 * 20; // viewing L6
  reloadEdit.state.savedAt = 999_000;
  reloadEdit.state.lastSave = { bytes: new ArrayBuffer(1), buffer: new ArrayBuffer(1), baselineText: lines10, link: null };
  reloadEdit.state.download = { text: lines10 };
  reloadEdit.setDisk(lines13, 1_005_000);
  reloadEdit.setNow(1_010_000);
  await reloadEdit.ctx.checkActiveDocumentExternalChange();
  assert.equal(reloadEdit.state.text, lines13);
  assert.equal(reloadEdit.ctx.source.scrollTop, 8 * 20, "3 lines added above shifts scrollTop by 3 lines so L6 stays in place");
  assert.deepEqual([reloadEdit.state.savedAt, reloadEdit.state.lastSave, reloadEdit.state.download], [null, null, null]);
  assert.equal(reloadEdit.findRefreshes.length, 1, "open find bar refreshes matches");
  assert.equal(reloadEdit.counts().outlineRenders, 1, "open outline redraws");
  assert.equal(reloadEdit.notices[0].title(), "fileReloadedAt 14:05");
  assert.equal(reloadEdit.notices[0].actions[0].label(), "restorePreviousContent");
  reloadEdit.notices[0].actions[0].run();
  assert.equal(reloadEdit.state.text, lines10, "Restore previous content puts back previous text on screen");
  assert.equal(reloadEdit.state.unsaved, true, "document becomes unsaved while file stays at new disk content");
  assert.equal(new TextDecoder().decode(reloadEdit.state.buffer), lines13, "disk buffer stays at the new content");

  // 7. Read-only document stays read-only and offers View previous content (diff), never a text-mutating button.
  const reloadRO = makeExternalHarness({ initial: "old ro", modified: 1_000_000 });
  reloadRO.state.readOnly = true;
  reloadRO.setDisk("new ro", 1_005_000);
  reloadRO.setNow(1_010_000);
  await reloadRO.ctx.checkActiveDocumentExternalChange();
  assert.equal(reloadRO.state.readOnly, true, "read-only stays read-only");
  assert.equal(reloadRO.state.text, "new ro");
  assert.equal(reloadRO.notices[0].actions[0].label(), "viewPreviousContent");
  reloadRO.notices[0].actions[0].run();
  assert.equal(reloadRO.diffCalls.length, 1, "opens diff view for previous vs current");
  assert.equal(reloadRO.diffCalls[0].leftText, "old ro");
  assert.equal(reloadRO.diffCalls[0].rightText, "new ro");
  assert.equal(reloadRO.state.text, "new ro", "read-only view button does not change text");

  // 8. Non-empty file truncated to 0 bytes keeps screen text and asks before clearing; binary & >64 MiB show notice only.
  const emptied = makeExternalHarness({ initial: "keep me", modified: 1_000_000 });
  emptied.setDisk("", 1_005_000);
  emptied.setNow(1_010_000);
  await emptied.ctx.checkActiveDocumentExternalChange(); // 1st read (0 bytes -> unstable)
  emptied.setNow(1_011_500);
  await emptied.flushTimers(); // 2nd consecutive 0-byte read
  assert.equal(emptied.state.text, "keep me", "0-byte file never auto-erases non-empty text");
  assert.equal(emptied.notices[0].title(), "fileEmptiedElsewhere");
  assert.equal(emptied.notices[0].actions[0].label(), "useNewContent");
  emptied.notices[0].actions[0].run();
  assert.equal(emptied.state.text, "", "clicking Use new content applies the empty file");

  // 9. Manual encoding (ISO-2022-JP and BOM-less UTF-16LE) and auto-detected encoding decode without garbling.
  const isoBytes = new Uint8Array([0x1B, 0x24, 0x42, 0x46, 0x7C, 0x4B, 0x5C, 0x1B, 0x28, 0x42]); // "日本" in ISO-2022-JP
  const isoHarness = makeExternalHarness({ initial: "init", modified: 1_000_000 });
  isoHarness.state.encoding = "iso-2022-jp";
  isoHarness.state.encodingChosen = true;
  isoHarness.setDiskRaw(isoBytes, 1_005_000);
  isoHarness.setNow(1_010_000);
  await isoHarness.ctx.checkActiveDocumentExternalChange();
  assert.equal(isoHarness.state.text, "日本", "ISO-2022-JP manual encoding reloads without garbling");
  assert.equal(isoHarness.state.encoding, "iso-2022-jp");

  const utf16LeBytes = new Uint8Array([0x41, 0x00, 0x42, 0x00, 0x43, 0x00]); // "ABC" in UTF-16LE without BOM
  const utf16Harness = makeExternalHarness({ initial: "init", modified: 1_000_000 });
  utf16Harness.state.encoding = "utf-16le";
  utf16Harness.state.encodingChosen = true;
  utf16Harness.setDiskRaw(utf16LeBytes, 1_005_000);
  utf16Harness.setNow(1_010_000);
  await utf16Harness.ctx.checkActiveDocumentExternalChange();
  assert.equal(utf16Harness.state.text, "ABC", "BOM-less UTF-16LE manual encoding reloads without garbling");
  assert.equal(utf16Harness.state.bom, false, "BOM-less UTF-16LE sets bom=false from new bytes");

  // 10. Preview-only block anchor preserves visual position when 3 blocks are added above and after async math/image growth,
  // but stops re-anchoring if the user scrolls manually.
  {
    const makeBlock = (tag, text, y) => ({
      tagName: tag, textContent: text, _y: y,
      getBoundingClientRect() { return { top: 100 + this._y - previewEl.scrollTop, bottom: 100 + this._y + 40 - previewEl.scrollTop }; },
    });
    const previewEl = {
      scrollTop: 120, scrollHeight: 1000, clientHeight: 300,
      children: [makeBlock("P", "B0", 0), makeBlock("P", "B1", 40), makeBlock("P", "B2", 80), makeBlock("P", "Target", 140), makeBlock("P", "B4", 180)],
      getBoundingClientRect: () => ({ top: 100 }),
    };
    const pCtx = vm.createContext({
      preview: previewEl, source: { clientHeight: 0 }, activeDocumentId: "doc",
      syncingScroll: false, scrollSyncEchoTop: { source: null, preview: null },
      updateSourceScrollChrome: () => {}, updateEofMarker: () => {},
      Array, Math, Infinity,
    });
    vm.runInContext("let previewAnchorGeneration = 1, activePreviewReadingAnchor = null;", pCtx);
    for (const name of [
      "scrollSyncEchoKey", "assignSyncedScrollTop", "getPreviewBlockKey", "mapBlockIndexAcrossDiff",
      "capturePreviewReadingAnchor", "restorePreviewReadingAnchor",
      "trackAsyncPreviewAnchor", "reapplyActivePreviewAnchor", "notifyPreviewScrolled",
    ]) {
      vm.runInContext(extractFunction(name), pCtx);
    }
    const anchor = pCtx.capturePreviewReadingAnchor(previewEl);
    assert.equal(anchor.index, 3, "captures first block visible below preview top (Target at y=140, scrollTop=120)");
    assert.equal(anchor.offset, 20);
    // Insert 3 blocks above Target -> Target is now at index 6, y=260.
    previewEl.children = [
      makeBlock("P", "Added1", 0), makeBlock("P", "Added2", 40), makeBlock("P", "Added3", 80),
      makeBlock("P", "B0", 120), makeBlock("P", "B1", 160), makeBlock("P", "B2", 200),
      makeBlock("P", "Target", 260), makeBlock("P", "B4", 300),
    ];
    const applied = pCtx.restorePreviewReadingAnchor(anchor, previewEl, 30); // +30px notice shift
    pCtx.trackAsyncPreviewAnchor(applied);
    assert.equal(previewEl.scrollTop, 270, "scrolls Target to same screen position accounting for 30px notice");
    // Simulate an image or MathJax formula expanding above Target by +150px (Target moves to y=410).
    previewEl.children[6]._y = 410;
    pCtx.reapplyActivePreviewAnchor();
    assert.equal(previewEl.scrollTop, 420, "re-anchors Target after async image/math growth above");
    // Simulate manual user scroll -> further async events must not override the user.
    previewEl.scrollTop = 50;
    pCtx.notifyPreviewScrolled();
    previewEl.children[6]._y = 500;
    pCtx.reapplyActivePreviewAnchor();
    assert.equal(previewEl.scrollTop, 50, "manual user scroll cancels async re-anchoring");
  }

  // 11. Browser permission prompt is never triggered, emptiedByPicker is ignored, and Desktop IPC path works.
  const noPerm = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  noPerm.setPerm("prompt");
  noPerm.setDisk("changed", 1_005_000);
  await noPerm.ctx.checkActiveDocumentExternalChange();
  assert.deepEqual([noPerm.notices.length, noPerm.stats().requestPermCalls, noPerm.stats().getFileCalls], [0, 0, 0]);

  const pickerEmpty = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  pickerEmpty.state.emptiedByPicker = true;
  pickerEmpty.setDisk("", 1_005_000);
  await pickerEmpty.ctx.checkActiveDocumentExternalChange();
  assert.equal(pickerEmpty.notices.length, 0, "picker-emptied 0-byte state is not treated as external change");

  const desktopExt = makeExternalHarness({ isTauri: true, initial: "v1", modified: 1_000_000 });
  desktopExt.setDisk("desktop changed", 1_005_000);
  desktopExt.setNow(1_010_000);
  await desktopExt.ctx.checkActiveDocumentExternalChange();
  assert.equal(desktopExt.notices.length, 1, "desktop detects external change via desktop_file_stamp");
  assert.equal(desktopExt.state.text, "desktop changed", "desktop auto-reloads clean document");
  assert.equal(desktopExt.stats().stampCalls, 1);
  assert.match(extractFunction("showNotice"), /if \(typeof onClose === "function"\) onClose\(\);/, "showNotice supports onClose");

  // 12. Conflict notice for unsaved edits: View differences (left=disk, right=yours) and Use new content (recoverable via Undo / Restore).
  const conflict = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  conflict.state.unsaved = true;
  conflict.state.text = "my draft";
  conflict.setDisk("external v2", 1_005_000);
  conflict.setNow(1_010_000);
  await conflict.ctx.checkActiveDocumentExternalChange();
  const conflictNotice = conflict.notices.at(-1);
  assert.equal(conflictNotice.isError, false);
  assert.deepEqual(Array.from(conflictNotice.actions, a => a.label()), ["viewDiff", "useNewContent", "saveCopyAs"]);
  await conflictNotice.actions[0].run();
  assert.equal(conflict.diffCalls.length, 1);
  assert.equal(conflict.diffCalls[0].leftText, "external v2");
  assert.equal(conflict.diffCalls[0].rightText, "my draft");
  assert.equal(conflict.diffCalls[0].leftLabel(), "diffDiskContent");
  assert.equal(conflict.diffCalls[0].rightLabel(), "diffYourContent");
  await conflictNotice.actions[1].run(); // Use new content
  assert.equal(conflict.state.text, "external v2");
  assert.equal(conflict.state.unsaved, false);
  assert.equal(conflict.state.undoStack.at(-1).text, "my draft", "previous user draft is on undo stack for Ctrl+Z");
  const reloadedNotice = conflict.notices.at(-1);
  assert.equal(reloadedNotice.actions[0].label(), "restorePreviousContent");
  reloadedNotice.actions[0].run();
  assert.equal(conflict.state.text, "my draft", "Restore previous content brings user draft back");
  assert.equal(conflict.state.unsaved, true);
  assert.equal(conflict.getDiskText(), "external v2", "disk file stays unchanged");

  // 13. Save yours as a copy suggests "note (2).md" (and increments "(2)" -> "(3)") and leaves original file untouched.
  const copySave = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  assert.equal(copySave.ctx.buildCopySuggestedName("note.md"), "note (2).md");
  assert.equal(copySave.ctx.buildCopySuggestedName("note (2).md"), "note (3).md");
  assert.equal(copySave.ctx.buildCopySuggestedName("README"), "README (2)");
  copySave.state.unsaved = true;
  copySave.state.text = "my copy text";
  copySave.setDisk("other app v2", 1_005_000);
  copySave.setNow(1_010_000);
  await copySave.ctx.checkActiveDocumentExternalChange();
  await copySave.notices.at(-1).actions[2].run(); // Save yours as a copy
  assert.equal(copySave.pickerCalls[0].suggestedName, "note (2).md");
  assert.equal(copySave.extraFiles.get("note (2).md").readText(), "my copy text");
  assert.equal(copySave.getDiskText(), "other app v2", "original file keeps the other app's content");
  assert.equal(copySave.state.name, "note (2).md");
  assert.equal(copySave.state.unsaved, false);

  // 14. Dismissing conflict notice with × still stops a subsequent Ctrl+S and shows the save-stopped conflict notice with Overwrite.
  const dismissThenSave = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  dismissThenSave.state.unsaved = true;
  dismissThenSave.state.text = "my edits";
  dismissThenSave.setDisk("other v2", 1_005_000);
  dismissThenSave.setNow(1_010_000);
  await dismissThenSave.ctx.checkActiveDocumentExternalChange();
  dismissThenSave.notices.at(-1).onClose(); // dismiss with ×
  assert.equal(await dismissThenSave.ctx.runSave(), false, "save stops even after dismissing the notice");
  assert.equal(dismissThenSave.getDiskText(), "other v2", "disk was not overwritten");
  const saveConflictNotice = dismissThenSave.notices.at(-1);
  assert.equal(saveConflictNotice.kind, "fileChanged");
  assert.equal(saveConflictNotice.isError, true);
  assert.equal(saveConflictNotice.title(), "saveStoppedChangedElsewhere");
  assert.deepEqual(Array.from(saveConflictNotice.actions, a => a.label()),
    ["viewDiff", "useNewContent", "saveCopyAs", "overwriteWithYours"]);

  // 15. Overwrite with yours stops again without writing if disk changed AGAIN after the notice was shown.
  const raceOverwrite = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  raceOverwrite.state.unsaved = true;
  raceOverwrite.state.text = "my edits";
  raceOverwrite.setDisk("other v2", 1_005_000);
  assert.equal(await raceOverwrite.ctx.runSave(), false);
  const overwriteBtn = raceOverwrite.notices.at(-1).actions[3];
  // Another app modifies the file AGAIN to "other v3" before the user confirms overwrite.
  raceOverwrite.setDisk("other v3", 1_008_000);
  await overwriteBtn.run();
  assert.equal(raceOverwrite.confirmCalls.length, 1, "asks confirmation before overwriting");
  assert.equal(raceOverwrite.getDiskText(), "other v3", "does NOT overwrite newer disk content v3");
  assert.equal(new TextDecoder().decode(raceOverwrite.state.buffer), "v1", "buffer reverts to original baseline after blocked overwrite");
  assert.equal(raceOverwrite.notices.at(-1).title(), "saveStoppedChangedElsewhere", "shows new conflict notice for v3");
  await raceOverwrite.notices.at(-1).actions[0].run();
  assert.equal(raceOverwrite.diffCalls.at(-1).leftText, "other v3", "new notice diff shows v3");

  // 16. Overwrite with yours succeeds when disk is still v2, and Undo save restores the other app's content (v2).
  const okOverwrite = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  okOverwrite.state.unsaved = true;
  okOverwrite.state.text = "my final text";
  okOverwrite.setDisk("other v2", 1_005_000);
  assert.equal(await okOverwrite.ctx.runSave(), false);
  await okOverwrite.notices.at(-1).actions[3].run(); // Overwrite with yours
  assert.equal(okOverwrite.confirmCalls.length, 1);
  assert.equal(okOverwrite.getDiskText(), "my final text", "writes user text over v2");
  assert.equal(okOverwrite.state.unsaved, false);
  await okOverwrite.ctx.undoLastSave();
  assert.equal(okOverwrite.getDiskText(), "other v2", "Undo save restores the other app's content v2");
  assert.equal(okOverwrite.state.text, "my final text", "user text remains on screen as unsaved");
  assert.equal(okOverwrite.state.unsaved, true);

  // 17. Desktop FILE_CHANGED marker from desktop_write_file_bytes produces the same conflict notice and supports overwrite + Undo save.
  const desktopConflict = makeExternalHarness({ isTauri: true, initial: "v1", modified: 1_000_000 });
  desktopConflict.state.unsaved = true;
  desktopConflict.state.text = "desktop mine";
  // Simulate disk changing right before desktop_write_file_bytes throws "FILE_CHANGED: File changed on disk."
  const origInvokeRaw = desktopConflict.ctx.invokeTauriRaw;
  desktopConflict.ctx.invokeTauriRaw = async (cmd, data, headers) => {
    desktopConflict.setDisk("desktop v2", 1_005_000);
    desktopConflict.ctx.invokeTauriRaw = origInvokeRaw;
    throw "FILE_CHANGED: File changed on disk.";
  };
  assert.equal(await desktopConflict.ctx.runSave(), false);
  const desktopNotice = desktopConflict.notices.at(-1);
  assert.equal(desktopNotice.kind, "fileChanged");
  assert.equal(desktopNotice.isError, true);
  assert.equal(desktopNotice.title(), "saveStoppedChangedElsewhere");
  assert.equal(desktopNotice.details, "FILE_CHANGED: File changed on disk.");
  assert.deepEqual(Array.from(desktopNotice.actions, a => a.label()),
    ["viewDiff", "useNewContent", "saveCopyAs", "overwriteWithYours"]);
  await desktopNotice.actions[3].run(); // Overwrite with yours
  assert.equal(desktopConflict.getDiskText(), "desktop mine");
  await desktopConflict.ctx.undoLastSave();
  assert.equal(desktopConflict.getDiskText(), "desktop v2", "Desktop Undo save restores other app's content");

  // 18. Read-only unsaved document shows conflict notice with View differences only; switching to Edit adds mutating actions.
  const roUnsaved = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  roUnsaved.state.unsaved = true;
  roUnsaved.state.readOnly = true;
  roUnsaved.state.text = "unsaved while ro";
  roUnsaved.setDisk("disk v2", 1_005_000);
  roUnsaved.setNow(1_010_000);
  await roUnsaved.ctx.checkActiveDocumentExternalChange();
  assert.deepEqual(Array.from(roUnsaved.notices.at(-1).actions, a => a.label()), ["viewDiff"], "read-only unsaved hides text-changing buttons");
  roUnsaved.state.readOnly = false;
  roUnsaved.ctx.showExternalChangedConflictNotice(
    roUnsaved.state,
    roUnsaved.state.externalConflict.diskBytes,
    roUnsaved.state.externalConflict.stamp,
    { fromSave: false }
  );
  assert.deepEqual(Array.from(roUnsaved.notices.at(-1).actions, a => a.label()), ["viewDiff", "useNewContent", "saveCopyAs"]);

  // 19. Missing file waits 1s for a second check, shows missing notice with Save As, and recreating same name works on Desktop.
  const missingDoc = makeExternalHarness({ isTauri: true, initial: "keep text", modified: 1_000_000 });
  missingDoc.state.text = "keep edited text";
  missingDoc.state.unsaved = true;
  missingDoc.setMissing();
  missingDoc.setNow(1_010_000);
  await missingDoc.ctx.checkActiveDocumentExternalChange(); // 1st check
  assert.equal(missingDoc.notices.length, 0, "first missing check waits 1s before notifying");
  assert.equal(missingDoc.timers.size, 1);
  missingDoc.setNow(1_011_500);
  await missingDoc.flushTimers(); // 2nd consecutive missing check
  assert.equal(missingDoc.state.text, "keep edited text", "screen text stays intact");
  assert.equal(missingDoc.notices.at(-1).title(), "fileMissingElsewhere");
  assert.equal(missingDoc.notices.at(-1).isError, false);
  assert.deepEqual(Array.from(missingDoc.notices.at(-1).actions, a => a.label()), ["saveAs"]);
  // Pressing Ctrl+S directly on a deleted file also routes FILE_NOT_FOUND to the missing notice with isError=true.
  assert.equal(await missingDoc.ctx.runSave(), false);
  assert.equal(missingDoc.notices.at(-1).title(), "fileMissingElsewhere");
  assert.equal(missingDoc.notices.at(-1).isError, true);
  // Clicking Save As and choosing the same file name recreates the deleted file.
  missingDoc.setSaveAsTargetName("note.md");
  await missingDoc.notices.at(-1).actions[0].run();
  assert.equal(missingDoc.getDiskText(), "keep edited text", "Save As recreates deleted file with same name");
  assert.equal(missingDoc.state.unsaved, false);

  // 20. Save As to a different file that changes mid-write falls back to saveFailed (not original-file conflict).
  const otherTarget = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  otherTarget.state.text = "mine";
  otherTarget.state.unsaved = true;
  otherTarget.ctx.window.showSaveFilePicker = async () => {
    const other = {
      name: "other.md",
      isSameEntry: async () => false,
      requestPermission: async () => "granted",
      getFile: async () => ({ size: 0, lastModified: 1_000_000, arrayBuffer: async () => new ArrayBuffer(0) }),
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
        abort: async () => {},
      }),
    };
    let reads = 0;
    other.getFile = async () => {
      reads += 1;
      const buf = reads === 1 ? new ArrayBuffer(0) : enc("raced other").buffer;
      return { size: buf.byteLength, lastModified: 1_000_000, arrayBuffer: async () => buf };
    };
    return other;
  };
  assert.equal(await otherTarget.ctx.runSave({ forcePick: true }), false);
  assert.equal(otherTarget.notices.at(-1).kind, "saveFailed", "conflict on a different Save As target does not masquerade as current file conflict");

  // 21. Concurrent double-fired focus/visibility events never bypass the 1s settle or 1s missing-file wait.
  const doubleFire = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  doubleFire.setDisk("PARTIAL", 1_005_000);
  doubleFire.setNow(1_005_100); // 100ms old -> unstable
  await Promise.all([
    doubleFire.ctx.checkActiveDocumentExternalChange(),
    doubleFire.ctx.checkActiveDocumentExternalChange(),
  ]);
  assert.equal(doubleFire.state.text, "v1", "double event at 0ms must not auto-reload unstable write");
  assert.equal(doubleFire.notices.length, 0);
  assert.equal(doubleFire.timers.size, 1);
  // Calling again at +200ms still waits until full 1000ms has elapsed.
  doubleFire.setNow(1_005_300);
  await doubleFire.ctx.checkActiveDocumentExternalChange();
  assert.equal(doubleFire.state.text, "v1", "re-check before 1s elapsed does not settle early");
  doubleFire.setNow(1_006_200);
  await doubleFire.flushTimers();
  assert.equal(doubleFire.state.text, "PARTIAL", "settles after full 1s elapsed");

  const doubleMissing = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  doubleMissing.setMissing();
  doubleMissing.setNow(1_010_000);
  await Promise.all([
    doubleMissing.ctx.checkActiveDocumentExternalChange(),
    doubleMissing.ctx.checkActiveDocumentExternalChange(),
  ]);
  assert.equal(doubleMissing.notices.length, 0, "double event at 0ms must not bypass 1s missing-file wait");
  doubleMissing.setNow(1_011_100);
  await doubleMissing.flushTimers();
  assert.equal(doubleMissing.notices.length, 1, "missing notice appears after 1s");

  // 22. Aborted unstable write does not poison externalCheckTextAtStart for future clean reloads.
  const noPoison = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
  noPoison.setDisk("temp", 1_005_000);
  noPoison.setNow(1_005_100);
  await noPoison.ctx.checkActiveDocumentExternalChange(); // records pending textAtStart="v1"
  noPoison.setDisk("v1", 1_006_000);
  noPoison.setNow(1_006_500);
  await noPoison.flushTimers(); // reverted to v1
  noPoison.state.text = "v2";
  noPoison.state.unsaved = true;
  assert.equal(await noPoison.ctx.runSave(), true); // clean v2
  noPoison.setDisk("v3", 1_020_000);
  noPoison.setNow(1_025_000);
  await noPoison.ctx.checkActiveDocumentExternalChange();
  assert.equal(noPoison.state.text, "v3", "clean doc auto-reloads v3 instead of seeing stale v1 textAtStart");

  // 23. getPreviewBlockKey is invariant before and after MathJax replaces .markdown-math text with <mjx-container>.
  {
    const makeTextNode = value => ({ nodeType: 3, nodeValue: value, firstChild: null, nextSibling: null });
    const makeElem = (tag, { classes = [], tex, children = [] } = {}) => {
      const node = {
        nodeType: 1, tagName: tag,
        classList: { contains: c => classes.includes(c) },
        dataset: tex !== undefined ? { tex } : {},
        querySelector: sel => {
          if (sel !== ".markdown-math[data-tex]") return null;
          const find = list => {
            for (const c of list) {
              if (c.nodeType === 1 && c.classList.contains("markdown-math") && c.dataset.tex !== undefined) return c;
              const nested = c._children ? find(c._children) : null;
              if (nested) return nested;
            }
            return null;
          };
          return find(children);
        },
        _children: children,
        get firstChild() { return children[0] || null; },
        get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join(""); },
      };
      children.forEach((c, i) => { c.nextSibling = children[i + 1] || null; });
      return node;
    };
    const keyCtx = makeExternalHarness().ctx;
    const inlineBefore = makeElem("P", {
      children: [makeTextNode("Intro "), makeElem("SPAN", { classes: ["markdown-math"], tex: "x_{15}^2", children: [makeTextNode("$x_{15}^2$")] }), makeTextNode(" end.")],
    });
    const inlineAfter = makeElem("P", {
      children: [makeTextNode("Intro "), makeElem("SPAN", { classes: ["markdown-math"], tex: "x_{15}^2", children: [makeElem("MJX-CONTAINER", { children: [makeTextNode("x152")] })] }), makeTextNode(" end.")],
    });
    assert.equal(keyCtx.getPreviewBlockKey(inlineBefore), keyCtx.getPreviewBlockKey(inlineAfter), "inline math block key stays identical across MathJax");
    const displayBefore = makeElem("DIV", { classes: ["markdown-math", "markdown-math-display"], tex: "\\sum_{i=1}^n i", children: [makeTextNode("$$\\sum_{i=1}^n i$$")] });
    const displayAfter = makeElem("DIV", { classes: ["markdown-math", "markdown-math-display"], tex: "\\sum_{i=1}^n i", children: [makeElem("MJX-CONTAINER", { children: [makeTextNode("∑i=1ni")] })] });
    assert.equal(keyCtx.getPreviewBlockKey(displayBefore), keyCtx.getPreviewBlockKey(displayAfter), "display math block key stays identical across MathJax");
  }

  // 24. Overwrite with yours keeps hasUnreadableBytes and rememberVersion tied to the document's true buffer, not disk bytes.
  {
    const badUtf8 = new Uint8Array([0x61, 0xff, 0x62]);
    const bypass = makeExternalHarness({ initial: "ok", modified: 1_000_000 });
    bypass.state.buffer = badUtf8.slice().buffer;
    bypass.state.baselineText = new TextDecoder("utf-8").decode(badUtf8);
    bypass.state.text = bypass.state.baselineText + " edit";
    bypass.state.unsaved = true;
    bypass.setDisk("clean ascii from other app", 1_005_000);
    assert.equal(await bypass.ctx.runSave(), false);
    bypass.confirmCalls.length = 0;
    await bypass.notices.at(-1).actions[3].run(); // Overwrite with yours
    assert.ok(bypass.confirmCalls.some(c => c.msg === "unreadableBytesWarning"), "unreadableBytesWarning is NOT bypassed when other app wrote clean ASCII");
    assert.equal(bypass.rememberVersionCalls.at(-1).origBuf.byteLength, 3, "rememberVersion receives the document's true original buffer");

    const falsePos = makeExternalHarness({ initial: "clean", modified: 1_000_000 });
    falsePos.state.text = "clean edit";
    falsePos.state.unsaved = true;
    falsePos.setDiskRaw(badUtf8, 1_005_000);
    assert.equal(await falsePos.ctx.runSave(), false);
    falsePos.confirmCalls.length = 0;
    await falsePos.notices.at(-1).actions[3].run(); // Overwrite with yours
    assert.equal(falsePos.confirmCalls.some(c => c.msg === "unreadableBytesWarning"), false, "unreadableBytesWarning does NOT false-positive on other app's invalid UTF-8");
  }

  // 25. Manually chosen BOM-less UTF-16LE Japanese file is not misclassified as binary by real isBinaryBuffer.
  {
    const toUtf16Le = str => {
      const out = new Uint8Array(str.length * 2);
      for (let i = 0; i < str.length; i += 1) {
        const code = str.charCodeAt(i);
        out[i * 2] = code & 0xff;
        out[i * 2 + 1] = code >> 8;
      }
      return out;
    };
    const jaUtf16 = "# 日本語の見出し\n本文のテスト";
    const jaBytes = toUtf16Le(jaUtf16);
    const jaClean = makeExternalHarness({ initial: "init", modified: 1_000_000 });
    jaClean.state.encoding = "utf-16le";
    jaClean.state.encodingChosen = true;
    jaClean.setDiskRaw(jaBytes, 1_005_000);
    jaClean.setNow(1_010_000);
    await jaClean.ctx.checkActiveDocumentExternalChange();
    assert.equal(jaClean.state.text, jaUtf16, "BOM-less UTF-16LE Japanese reloads instead of binary rejection");

    const jaConflict = makeExternalHarness({ initial: "init", modified: 1_000_000 });
    jaConflict.state.encoding = "utf-16le";
    jaConflict.state.encodingChosen = true;
    jaConflict.state.unsaved = true;
    jaConflict.state.text = "自分の編集";
    jaConflict.setDiskRaw(jaBytes, 1_005_000);
    jaConflict.setNow(1_010_000);
    await jaConflict.ctx.checkActiveDocumentExternalChange();
    assert.deepEqual(Array.from(jaConflict.notices.at(-1).actions, a => a.label()), ["viewDiff", "useNewContent", "saveCopyAs"]);
  }

  // 26. Missing-file notice clears when file is restored with identical stamp, and focus check does not downgrade save alert.
  {
    const restored = makeExternalHarness({ isTauri: true, initial: "hello", modified: 1_000_000 });
    restored.state.text = "hello edit";
    restored.state.unsaved = true;
    restored.setMissing();
    assert.equal(await restored.ctx.runSave(), false);
    assert.equal(restored.notices.at(-1).isError, true);
    // Focus return while still missing does NOT downgrade fromSave alert.
    restored.setNow(1_010_000);
    await restored.ctx.checkActiveDocumentExternalChange();
    restored.setNow(1_011_500);
    await restored.flushTimers();
    assert.equal(restored.notices.at(-1).isError, true, "fromSave missing alert is not downgraded on focus return");
    // Restored from recycle bin with the EXACT SAME timestamp/size -> missing notice is removed.
    restored.removed.length = 0;
    restored.setDisk("hello", 1_000_000);
    restored.setNow(1_020_000);
    await restored.ctx.checkActiveDocumentExternalChange();
    assert.ok(restored.removed.some(([k]) => k === "fileChanged"), "restoring file with same stamp removes missing notice");
  }

  // 27. externalUpdatedAt is cleared on 0-byte/binary/>64MiB notices, and mtime-only touch preserves fileReloadedAt notice.
  {
    const mtimeTouch = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
    mtimeTouch.setDisk("v2", 1_005_000);
    mtimeTouch.setNow(1_010_000);
    await mtimeTouch.ctx.checkActiveDocumentExternalChange();
    assert.ok(mtimeTouch.state.externalUpdatedAt, "updated notice active");
    mtimeTouch.removed.length = 0;
    mtimeTouch.setDisk("v2", 1_012_000); // same bytes, newer mtime
    mtimeTouch.setNow(1_015_000);
    await mtimeTouch.ctx.checkActiveDocumentExternalChange();
    assert.equal(mtimeTouch.removed.some(([k]) => k === "fileChanged"), false, "mtime-only touch keeps fileReloadedAt notice");
    // Truncating to 0 bytes clears externalUpdatedAt so tab-switch cannot resurrect stale fileReloadedAt.
    mtimeTouch.setDisk("", 1_018_000);
    mtimeTouch.setNow(1_020_000);
    await mtimeTouch.ctx.checkActiveDocumentExternalChange();
    mtimeTouch.setNow(1_021_500);
    await mtimeTouch.flushTimers();
    assert.equal(mtimeTouch.state.externalUpdatedAt, null, "0-byte notice clears stale externalUpdatedAt");
  }

  // 28. Desktop FILE_CHANGED read error clears stale v2, resolveDiskBytes lock error reports status, and null-diskBytes overwrite works on 1st click.
  {
    const staleClear = makeExternalHarness({ isTauri: true, initial: "v1", modified: 1_000_000 });
    staleClear.state.unsaved = true;
    staleClear.state.text = "mine";
    staleClear.setDisk("v2", 1_005_000);
    staleClear.setNow(1_010_000);
    await staleClear.ctx.checkActiveDocumentExternalChange(); // externalConflict has v2
    assert.equal(new TextDecoder().decode(staleClear.state.externalConflict.diskBytes), "v2");
    staleClear.setDisk("v3", 1_012_000);
    // Simulate saveFile reading v1? No, force writeSaveTarget to throw FILE_CHANGED while post-catch read fails once.
    const origInvokeRaw2 = staleClear.ctx.invokeTauriRaw;
    staleClear.state.buffer = enc("v3").slice().buffer; // so readSaveTarget matches, then writeSaveTarget fails
    staleClear.ctx.invokeTauriRaw = async () => {
      staleClear.setDisk("v4", 1_015_000);
      staleClear.setReadErrors(1); // catch readSaveTarget fails
      staleClear.ctx.invokeTauriRaw = origInvokeRaw2;
      throw "FILE_CHANGED: File changed on disk.";
    };
    assert.equal(await staleClear.ctx.runSave(), false);
    assert.equal(staleClear.state.externalConflict.diskBytes, null, "failed re-read clears stale v2 instead of keeping it");
    // Lock error during View differences reports status instead of failing silently.
    staleClear.setReadErrors(1);
    await staleClear.notices.at(-1).actions[0].run();
    assert.ok(staleClear.statusCalls.some(s => s.isErr), "resolveDiskBytes error surfaces to user status");
    // Clicking Overwrite when diskBytes was null reads v4 and proceeds to confirm + overwrite on first click.
    staleClear.confirmCalls.length = 0;
    await staleClear.notices.at(-1).actions[3].run();
    assert.equal(staleClear.confirmCalls.length, 1, "first click fetches v4 and asks confirm immediately");
    assert.equal(staleClear.getDiskText(), "mine");
  }

  // 29. Save As to a different file whose readSaveTarget throws NotFoundError falls back to saveFailed (not original-file missing).
  {
    const otherNotFound = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
    otherNotFound.state.text = "mine";
    otherNotFound.state.unsaved = true;
    otherNotFound.ctx.window.showSaveFilePicker = async () => ({
      name: "gone-other.md",
      isSameEntry: async () => false,
      requestPermission: async () => "granted",
      getFile: async () => { const e = new Error("gone"); e.name = "NotFoundError"; throw e; },
    });
    assert.equal(await otherNotFound.ctx.runSave({ forcePick: true }), false);
    assert.equal(otherNotFound.notices.at(-1).kind, "saveFailed", "NotFoundError on another Save As target does not claim original file is missing");
  }

  // 30. 0-byte notice guards fileWork/saveInProgress, updated notice refreshes clock locale, and plain-text mode skips preview anchor.
  {
    const misc = makeExternalHarness({ initial: "keep", modified: 1_000_000 });
    misc.setDisk("", 1_005_000);
    misc.setNow(1_010_000);
    await misc.ctx.checkActiveDocumentExternalChange();
    misc.setNow(1_011_500);
    await misc.flushTimers();
    misc.state.saveInProgress = true;
    misc.notices.at(-1).actions[0].run();
    assert.equal(misc.state.text, "keep", "0-byte Use new content is blocked while saveInProgress");
    misc.state.saveInProgress = false;

    const localeNotice = makeExternalHarness({ initial: "v1", modified: 1_000_000 });
    localeNotice.setClockLabel("02:05 PM");
    localeNotice.setDisk("v2", 1_005_000);
    localeNotice.setNow(1_010_000);
    await localeNotice.ctx.checkActiveDocumentExternalChange();
    assert.equal(localeNotice.notices.at(-1).title(), "fileReloadedAt 02:05 PM");
    localeNotice.setClockLabel("14:05");
    assert.equal(localeNotice.notices.at(-1).title(), "fileReloadedAt 14:05", "timestamp updates dynamically on language change");

    const plainDoc = makeExternalHarness({ initial: "plain1", modified: 1_000_000 });
    plainDoc.state.viewMode = "plain";
    plainDoc.ctx.cardVisibility.source = false;
    plainDoc.setDisk("plain2", 1_005_000);
    plainDoc.setNow(1_010_000);
    await plainDoc.ctx.checkActiveDocumentExternalChange();
    assert.equal(vm.runInContext("pendingExternalPreviewAnchor", plainDoc.ctx), null, "plain-text view does not leave unconsumed pendingExternalPreviewAnchor");
  }
}

// Recent files in IndexedDB (offline-md-editor-recovery): recording, dedup/cap, legacy migration,
// cross-folder handle fidelity, rename/move updates, and inline row error actions.
{
  const makeRecentHarness = ({ isTauri = false, legacyJson = null } = {}) => {
    const stores = new Map();
    const ls = new Map();
    if (legacyJson !== null) ls.set("offline_md_editor_viewer_recent_files", legacyJson);
    let now = 1_000_000;
    let uuidSeq = 1;
    const openedCalls = [];
    let pickerClicks = 0;
    const makeEl = (tag = "div") => ({
      tag, className: "", hidden: false, textContent: "", children: [], listeners: {},
      appendChild(child) { this.children.push(child); return child; },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      querySelector(sel) {
        const cls = sel.startsWith(".") ? sel.slice(1) : "";
        const walk = list => {
          for (const c of list) {
            if (c.className === cls) return c;
            const nested = walk(c.children || []);
            if (nested) return nested;
          }
          return null;
        };
        return walk(this.children);
      },
      click() { return this.listeners.click?.(); },
    });
    const recentOverlay = makeEl("div");
    recentOverlay.hidden = true;
    const recentList = makeEl("div");
    const recentTitle = makeEl("h2");
    const recentClearBtn = makeEl("button");
    const dirState = { handle: isTauri ? "C:/work" : null, name: "work", files: [] };
    const documentStates = new Map();
    const fakeIdb = {
      open(_name, _version) {
        const req = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: name => stores.has(name) },
            createObjectStore: name => { stores.set(name, new Map()); },
            transaction(storeNames) {
              const list = Array.isArray(storeNames) ? storeNames : [storeNames];
              const tx = {
                objectStore(storeName) {
                  assert.ok(list.includes(storeName));
                  const map = stores.get(storeName);
                  return {
                    getAll() { const r = {}; queueMicrotask(() => { r.result = [...map.values()]; r.onsuccess?.(); }); return r; },
                    get(key) { const r = {}; queueMicrotask(() => { r.result = map.get(key); r.onsuccess?.(); }); return r; },
                    put(val) { map.set(val.id, val); },
                    delete(key) { map.delete(key); },
                    clear() { map.clear(); },
                  };
                },
              };
              queueMicrotask(() => tx.oncomplete?.());
              return tx;
            },
            close() {},
          };
          req.result = db;
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    };
    const ctx = vm.createContext({
      indexedDB: fakeIdb,
      isTauri, dirState, documentStates, activeDocumentId: "",
      RECENT_FILES_MAX: 15,
      STORAGE_RECENT_FILES_KEY: "offline_md_editor_viewer_recent_files",
      safeLocalStorageGet: key => ls.has(key) ? ls.get(key) : null,
      safeLocalStorageRemove: key => { ls.delete(key); },
      normalizePathForCompare: p => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
      isPathInsideDirectory: (path, dir) => {
        const p = String(path || "").replace(/\\/g, "/");
        const d = String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "");
        return !!d && (p === d || p.startsWith(d + "/"));
      },
      getPathFileName: p => String(p || "").split(/[\\/]/).pop() || "",
      getTauriFileHandle: p => ({ name: String(p).split(/[\\/]/).pop(), tauriPath: p }),
      readTauriMarkdownFile: async p => ({ text: "tauri:" + p, encoding: "utf-8", hasBom: false, buffer: new ArrayBuffer(0) }),
      readMarkdownFile: async f => ({ text: f.text || "", encoding: "utf-8", hasBom: false, buffer: new ArrayBuffer(0) }),
      openDocumentTab: async opts => {
        if (typeof opts.load === "function") await opts.load();
        openedCalls.push(opts);
        return { id: "opened-" + openedCalls.length, name: opts.fileName, handle: opts.fileHandle };
      },
      selectDocumentTab: () => {},
      closeCommandPalette: () => {}, closeDiffView: () => {},
      document: { createElement: tag => makeEl(tag) },
      recentOverlay, recentList, recentTitle, recentClearBtn,
      openBtn: { click: () => { pickerClicks += 1; } },
      t: (_g, key) => key,
      crypto: { randomUUID: () => "uuid-" + (uuidSeq++) },
      Date: class extends Date {
        static now() { return now; }
        toLocaleString() { return "2026-12-25"; }
      },
      Promise, Error, Array, Map, Set, Object, Number, String, JSON,
    });
    const tableStart = html.indexOf("const SAVE_ERROR_NAMES = {");
    vm.runInContext(html.slice(tableStart, html.indexOf("function createSaveError(", tableStart)), ctx);
    for (const name of [
      "parseTauriErrorCode", "createSaveError", "getSaveErrorCode",
      "isWorkspaceNotAuthorizedError", "isSameBrowserHandle", "getNestedFileHandle",
      "findDocumentForIdentity",
      "idbResult", "recoveryDb", "recoveryTransaction", "buildStoredDocumentRecord",
      "recoveryStoreReadAll", "recoveryStoreGet", "recoveryStorePut", "recoveryStoreDelete", "clearRecoveryStores",
      "openStoredDocument",
      "queueRecentStoreWork", "isSameStoredDocument", "sortRecentRecords", "migrateLegacyRecentFiles",
      "listRecentDocuments", "rememberDocumentAsRecent", "removeRecentDocument", "clearRecentDocuments",
      "collectStoredRecentMoveMatches", "applyStoredRecentMoveMatches",
      "renderRecentFileRowError", "openRecentFiles", "closeRecentFiles", "openRecentFileEntry",
    ]) {
      vm.runInContext(extractFunction(name), ctx);
    }
    vm.runInContext(`
      const RECOVERY_DB_NAME = "offline-md-editor-recovery";
      const RECOVERY_DB_VERSION = 1;
      const RECOVERY_SCHEMA_VERSION = 1;
      const RECOVERY_STORES = ["recent", "drafts", "sessions"];
      let recoveryDatabase;
      let recentClearGeneration = 0;
      let legacyRecentMigrated = false;
      let recentStoreQueue = Promise.resolve();
      let recentListGeneration = 0;
      let recentEntryOpening = false;
      let keepWorkTransitionGen = 0;
      let keepWorkConfirmOpen = false;
    `, ctx);
    return {
      ctx, stores, ls, dirState, documentStates, openedCalls, recentOverlay, recentList,
      advanceNow: (ms = 1000) => { now += ms; },
      getPickerClicks: () => pickerClicks,
    };
  };

  // 1. Recording works for open, re-select, and save; untitled (no handle) is ignored; cap=15 drops oldest; duplicates collapse to top.
  {
    const h = makeRecentHarness({ isTauri: false });
    const makeHandle = (id, name) => {
      const fh = { kind: "file", name, _id: id, isSameEntry: async o => !!o && o._id === id,
        queryPermission: async () => "granted", getFile: async () => ({ name, text: "body-" + id }) };
      return fh;
    };
    assert.equal(await h.ctx.rememberDocumentAsRecent({ id: "u", closed: false, handle: null, name: "untitled.md" }), false);
    for (let i = 1; i <= 16; i += 1) {
      h.advanceNow();
      await h.ctx.rememberDocumentAsRecent({
        id: "d" + i, closed: false, handle: makeHandle("h" + i, `file-${i}.md`), name: `file-${i}.md`,
        directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
      });
    }
    let list = await h.ctx.listRecentDocuments();
    assert.equal(list.length, 15, "caps recent list at 15 entries");
    assert.equal(list[0].fileName, "file-16.md", "newest entry is first");
    assert.equal(list.some(r => r.fileName === "file-1.md"), false, "oldest 1st entry dropped when 16th arrives");
    // Re-opening file-5 via a distinct handle instance matching isSameEntry moves it to top without duplicating.
    h.advanceNow();
    await h.ctx.rememberDocumentAsRecent({
      id: "d5-reopen", closed: false, handle: makeHandle("h5", "file-5.md"), name: "file-5.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    list = await h.ctx.listRecentDocuments();
    assert.equal(list.length, 15, "deduplicates same browser handle");
    assert.equal(list[0].fileName, "file-5.md", "re-selected entry moves to top");
    // Verify call sites in openDocumentTab (existing + new) and saveFile.
    assert.equal((extractFunction("openDocumentTab").match(/rememberDocumentAsRecent\(/g) || []).length, 2, "openDocumentTab records on both re-select and new open");
    assert.equal((extractFunction("saveFile").match(/rememberDocumentAsRecent\(/g) || []).length, 1, "saveFile records on successful save");
    assert.equal(html.includes("rememberCurrentAsRecent"), false, "old rememberCurrentAsRecent calls are removed");
  }

  // 2. Opening a recent file from Folder A opens Folder A's handle even when Folder B has a file at the same relative path.
  {
    const h = makeRecentHarness({ isTauri: false });
    const folderA = { kind: "directory", name: "FolderA", isSameEntry: async o => o === folderA };
    const folderB = { kind: "directory", name: "FolderB", isSameEntry: async o => o === folderB };
    const fileInA = {
      kind: "file", name: "todo.md", _tag: "A",
      isSameEntry: async o => o === fileInA,
      queryPermission: async () => "granted",
      getFile: async () => ({ name: "todo.md", text: "from Folder A" }),
    };
    const fileInB = { kind: "file", name: "todo.md", _tag: "B", isSameEntry: async o => o === fileInB };
    h.dirState.handle = folderB;
    h.dirState.files = [{ kind: "file", name: "todo.md", path: "notes/todo.md", fileHandle: fileInB }];
    await h.ctx.rememberDocumentAsRecent({
      id: "a", closed: false, handle: fileInA, name: "todo.md",
      directoryRootHandle: folderA, directoryRootPath: "", directoryRootName: "FolderA", directoryEntryPath: "notes/todo.md",
    });
    const [item] = await h.ctx.listRecentDocuments();
    await h.ctx.openRecentFileEntry(item);
    assert.equal(h.openedCalls.length, 1);
    assert.strictEqual(h.openedCalls[0].fileHandle, fileInA, "reopens exact handle from Folder A, not Folder B's same-path file");
  }

  // 3. Legacy localStorage recent_files migrates full-path entries once and drops browser entries without tauriPath.
  {
    const legacy = JSON.stringify([
      { name: "desktop.md", path: "sub/desktop.md", tauriPath: "C:\\work\\sub\\desktop.md", openedAt: 5000 },
      { name: "web-only.md", path: "web-only.md", tauriPath: "", openedAt: 6000 },
    ]);
    const h = makeRecentHarness({ isTauri: true, legacyJson: legacy });
    const first = await h.ctx.listRecentDocuments();
    assert.deepEqual(first.map(r => r.tauriPath), ["C:\\work\\sub\\desktop.md"], "migrates only entries with full tauriPath");
    assert.equal(h.ls.has("offline_md_editor_viewer_recent_files"), false, "removes legacy localStorage key after migration");
    // Second call does not re-migrate even if cleared.
    await h.ctx.clearRecentDocuments();
    assert.deepEqual(await h.ctx.listRecentDocuments(), [], "migration happens once");
  }

  // 4. Rename & move update stored recent records in BOTH Desktop and Browser (including Browser folder move).
  {
    // Desktop file rename + folder rename
    const dt = makeRecentHarness({ isTauri: true });
    await dt.ctx.rememberDocumentAsRecent({
      id: "t1", closed: false,
      handle: { name: "old.md", tauriPath: "C:/work/dir/old.md" }, name: "old.md",
      directoryRootHandle: "C:/work", directoryRootPath: "C:/work", directoryRootName: "C:/work", directoryEntryPath: "dir/old.md",
    });
    await dt.ctx.applyStoredRecentMoveMatches(
      { isTauri: true, kind: "file", oldTauriPath: "C:/work/dir/old.md", oldDisplayPath: "dir/old.md" },
      { newTauriPath: "C:/work/dir/new.md", newDisplayPath: "dir/new.md", newName: "new.md" }
    );
    let [rec] = await dt.ctx.listRecentDocuments();
    assert.deepEqual([rec.fileName, rec.tauriPath, rec.entryPath], ["new.md", "C:/work/dir/new.md", "dir/new.md"]);
    await dt.ctx.applyStoredRecentMoveMatches(
      { isTauri: true, kind: "dir", oldTauriPath: "C:/work/dir", oldDisplayPath: "dir" },
      { newTauriPath: "C:/work/renamed-dir", newDisplayPath: "renamed-dir", newName: "renamed-dir" }
    );
    [rec] = await dt.ctx.listRecentDocuments();
    assert.deepEqual([rec.tauriPath, rec.entryPath], ["C:/work/renamed-dir/new.md", "renamed-dir/new.md"]);

    // Browser file rename + folder move
    const wb = makeRecentHarness({ isTauri: false });
    const rootDir = { kind: "directory", name: "proj", isSameEntry: async o => o === rootDir };
    const oldFile = { kind: "file", name: "a.md", isSameEntry: async o => o === oldFile };
    const renamedFile = { kind: "file", name: "b.md", isSameEntry: async o => o === renamedFile };
    const movedFile = { kind: "file", name: "b.md", isSameEntry: async o => o === movedFile };
    const oldSubDir = { kind: "directory", name: "sub", isSameEntry: async o => o === oldSubDir, resolve: async h => h === renamedFile ? ["b.md"] : null };
    const newSubDir = { kind: "directory", name: "sub", isSameEntry: async o => o === newSubDir, getFileHandle: async n => n === "b.md" ? movedFile : null };
    wb.dirState.handle = rootDir;
    await wb.ctx.rememberDocumentAsRecent({
      id: "w1", closed: false, handle: oldFile, name: "a.md",
      directoryRootHandle: rootDir, directoryRootPath: "", directoryRootName: "proj", directoryEntryPath: "sub/a.md",
    });
    const fileMatch = await wb.ctx.collectStoredRecentMoveMatches({ kind: "file", oldHandle: oldFile, oldDisplayPath: "sub/a.md" });
    await wb.ctx.applyStoredRecentMoveMatches(fileMatch, { newHandle: renamedFile, newDisplayPath: "sub/b.md", newName: "b.md" });
    let [wrec] = await wb.ctx.listRecentDocuments();
    assert.strictEqual(wrec.fileHandle, renamedFile);
    assert.deepEqual([wrec.fileName, wrec.entryPath], ["b.md", "sub/b.md"]);
    const dirMatch = await wb.ctx.collectStoredRecentMoveMatches({ kind: "dir", oldDirHandle: oldSubDir, oldDisplayPath: "sub" });
    await wb.ctx.applyStoredRecentMoveMatches(dirMatch, { newDirHandle: newSubDir, newDisplayPath: "archive/sub", newName: "sub" });
    [wrec] = await wb.ctx.listRecentDocuments();
    assert.strictEqual(wrec.fileHandle, movedFile);
    assert.equal(wrec.entryPath, "archive/sub/b.md");
  }

  // 5. Missing file and Desktop NOT_AUTHORIZED keep overlay open, never auto-open picker, and render inline actions.
  {
    const h = makeRecentHarness({ isTauri: false });
    const missingFile = {
      kind: "file", name: "gone.md", isSameEntry: async o => o === missingFile,
      queryPermission: async () => "granted",
      getFile: async () => { const e = new Error("missing"); e.name = "NotFoundError"; throw e; },
    };
    await h.ctx.rememberDocumentAsRecent({
      id: "m1", closed: false, handle: missingFile, name: "gone.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await h.ctx.openRecentFiles();
    assert.equal(h.recentOverlay.hidden, false);
    const row = h.recentList.children[0];
    row.children[0].click();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(h.recentOverlay.hidden, false, "recent dialog stays open when file is missing");
    assert.equal(h.getPickerClicks(), 0, "does not auto-open file picker on missing file");
    const errBox = row.querySelector(".recent-row-error");
    assert.equal(errBox.hidden, false);
    assert.equal(errBox.children[0].textContent, "recentNotFound");
    assert.deepEqual(errBox.children.slice(1).map(b => b.textContent), ["recentRemoveItem", "recentPickAgain"]);
    await errBox.children[1].click(); // Remove from list
    assert.deepEqual(await h.ctx.listRecentDocuments(), [], "Remove from list deletes entry from IndexedDB");

    const dt = makeRecentHarness({ isTauri: true });
    dt.ctx.readTauriMarkdownFile = async () => { throw new Error("NOT_AUTHORIZED: Path is outside the authorized workspace folders."); };
    await dt.ctx.rememberDocumentAsRecent({
      id: "na1", closed: false, handle: { name: "ext.md", tauriPath: "D:/other/ext.md" }, name: "ext.md",
      directoryRootHandle: "", directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await dt.ctx.openRecentFiles();
    const dtRow = dt.recentList.children[0];
    dtRow.children[0].click();
    await new Promise(r => setTimeout(r, 10));
    const dtErr = dtRow.querySelector(".recent-row-error");
    assert.equal(dtErr.hidden, false);
    assert.equal(dtErr.children[0].textContent, "recentReopenNeeded");
    assert.deepEqual(dtErr.children.slice(1).map(b => b.textContent), ["recentPickAgain"], "Desktop NOT_AUTHORIZED offers Choose again without removing");
    dtErr.children[1].click();
    assert.equal(dt.recentOverlay.hidden, true, "Choose again closes overlay");
    assert.equal(dt.getPickerClicks(), 1, "Choose again opens file picker");
  }

  // 6. Keep-work toggle, Clear now, Reset settings preserving OFF, and 4-way README promise/30-day sync.
  {
    const h = makeRecentHarness({ isTauri: false });
    const historyRows = new Map([["h1", { id: "h1", text: "version 1" }]]);
    const bookmarkRows = new Map([["bm1", { id: "bm1", heading: "Intro" }]]);
    let lastDirStored = "saved-folder-handle";
    let menuClosed = 0;
    const confirms = [];
    let confirmResult = true;
    const removedNotices = [];
    const statuses = [];
    Object.assign(h.ctx, {
      STORAGE_KEY_PREFIX: "offline_md_editor_viewer_",
      STORAGE_KEEP_WORK_KEY: "offline_md_editor_viewer_keep_work",
      LEGACY_STORAGE_LAST_DIRECTORY_TAURI_KEY: "legacy_dir",
      localStorage: {
        get length() { return h.ls.size; },
        key: idx => [...h.ls.keys()][idx] ?? null,
      },
      safeLocalStorageSet: (k, v) => { h.ls.set(k, v); },
      keepWorkToggle: { checked: true },
      closeAppMenu: () => { menuClosed += 1; },
      openConfirmDialog: async (title, msg) => { confirms.push({ title, msg }); return confirmResult; },
      storeLastDirectoryHandle: async val => { lastDirStored = val; },
      removeNotice: kind => { removedNotices.push(kind); },
      setStatus: (msg, isErr) => { statuses.push({ msg, isErr: !!isErr }); },
    });
    vm.runInContext("let keepWorkEnabled = true; function isKeepWorkEnabled() { return keepWorkEnabled; }", h.ctx);
    for (const name of ["resetPersistedSettings", "applyKeepWorkEnabled", "clearSavedWorkNow"]) {
      vm.runInContext(extractFunction(name), h.ctx);
    }

    const fh1 = { kind: "file", name: "a.md", isSameEntry: async o => o === fh1 };
    await h.ctx.rememberDocumentAsRecent({
      id: "doc1", closed: false, handle: fh1, name: "a.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await h.ctx.recoveryStorePut("drafts", { id: "draft1", fileName: "a.md", text: "unsaved" });
    await h.ctx.recoveryStorePut("sessions", { id: "sess1", items: [] });

    // Turning OFF with existing drafts asks confirmation; Cancel keeps toggle ON and drafts intact.
    confirmResult = false;
    assert.equal(await h.ctx.applyKeepWorkEnabled(false), false);
    assert.equal(confirms.length, 1);
    assert.equal(h.ctx.isKeepWorkEnabled(), true);
    assert.equal(h.ctx.keepWorkToggle.checked, true);
    assert.equal((await h.ctx.recoveryStoreReadAll("drafts")).length, 1);

    // Turning OFF and confirming clears all 3 recovery stores and blocks subsequent recording.
    confirmResult = true;
    assert.equal(await h.ctx.applyKeepWorkEnabled(false), true);
    assert.equal(h.ctx.isKeepWorkEnabled(), false);
    assert.equal(h.ls.get("offline_md_editor_viewer_keep_work"), "false");
    assert.equal((await h.ctx.recoveryStoreReadAll("recent")).length, 0);
    assert.equal((await h.ctx.recoveryStoreReadAll("drafts")).length, 0);
    assert.equal((await h.ctx.recoveryStoreReadAll("sessions")).length, 0);
    assert.equal(await h.ctx.rememberDocumentAsRecent({
      id: "doc2", closed: false, handle: fh1, name: "a.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    }), false, "does not record recent files when keepWork is OFF");

    // Reset settings keeps keepWork OFF while clearing other localStorage keys.
    h.ls.set("offline_md_editor_viewer_theme", "light");
    await h.ctx.resetPersistedSettings();
    assert.equal(h.ls.has("offline_md_editor_viewer_theme"), false);
    assert.equal(h.ls.get("offline_md_editor_viewer_keep_work"), "false", "Reset settings preserves keepWork=false");

    // Re-enable, populate stores, then click Clear now -> closes menu, clears 3 stores + last folder, preserves history & bookmarks.
    assert.equal(await h.ctx.applyKeepWorkEnabled(true), true);
    await h.ctx.recoveryStorePut("recent", { id: "r2", fileName: "b.md" });
    await h.ctx.recoveryStorePut("drafts", { id: "d2", fileName: "b.md" });
    await h.ctx.recoveryStorePut("sessions", { id: "s2", items: [] });
    lastDirStored = "folder-handle";
    menuClosed = 0;
    assert.equal(await h.ctx.clearSavedWorkNow(), true);
    assert.equal(menuClosed, 1, "Clear now closes app menu before confirmation");
    assert.equal(lastDirStored, null, "Clear now clears last folder handle");
    assert.equal((await h.ctx.recoveryStoreReadAll("recent")).length, 0);
    assert.equal((await h.ctx.recoveryStoreReadAll("drafts")).length, 0);
    assert.equal((await h.ctx.recoveryStoreReadAll("sessions")).length, 0);
    assert.equal(historyRows.size, 1, "save history stays untouched");
    assert.equal(bookmarkRows.size, 1, "bookmarks stay untouched");
    assert.ok(removedNotices.includes("recovery") && removedNotices.includes("lastSession"));

    // README EN/JA and embedded HTML README_EN/README_JA keep promise and 30-day storage notes in sync.
    const readmeEn = fs.readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    const readmeJa = fs.readFileSync(new URL("../../README.ja.md", import.meta.url), "utf8");
    const enPromise = "Backup copies of unsaved text and the list of documents you had open stay on this computer only; you can turn this off in Settings.";
    const jaPromise = "書きかけの控えと、開いていた文書の記録は、このパソコンの中だけに残ります（設定で切れます）。";
    assert.ok(readmeEn.includes(enPromise) && html.includes(enPromise), "EN promise matches in README.md and HTML");
    assert.ok(readmeJa.includes(jaPromise) && html.includes(jaPromise), "JA promise matches in README.ja.md and HTML");
    assert.ok(readmeEn.includes("30 days") && html.includes("30 days"), "EN 30-day rule in README.md and HTML");
    assert.ok(readmeJa.includes("30 日") && html.includes("30 日"), "JA 30-day rule in README.ja.md and HTML");
  }

  // 7. Batch 3 regression tests: in-flight write vs OFF/Clear, legacy migration while OFF, rapid OFF->ON & storage cancel,
  // recoveryDb sync-throw & onclose recovery, openStoredDocument existing-tab sync & relinking, double-click guard,
  // Desktop nested root/case move, SecurityError classification, and storage event key===null.
  {
    // B3-01: In-flight rememberDocumentAsRecent must not write after applyKeepWorkEnabled(false) or clearSavedWorkNow().
    const h = makeRecentHarness({ isTauri: false });
    Object.assign(h.ctx, {
      STORAGE_KEY_PREFIX: "offline_md_editor_viewer_",
      STORAGE_KEEP_WORK_KEY: "offline_md_editor_viewer_keep_work",
      safeLocalStorageSet: (k, v) => { h.ls.set(k, v); },
      keepWorkToggle: { checked: true },
      closeAppMenu: () => {},
      openConfirmDialog: async () => true,
      storeLastDirectoryHandle: async () => {},
      removeNotice: () => {},
      setStatus: () => {},
    });
    vm.runInContext("let keepWorkEnabled = true; function isKeepWorkEnabled() { return keepWorkEnabled; }", h.ctx);
    for (const name of ["applyKeepWorkEnabled", "clearSavedWorkNow"]) {
      vm.runInContext(extractFunction(name), h.ctx);
    }
    let releaseSame;
    const pausedSame = new Promise(r => { releaseSame = r; });
    const seedHandle = { kind: "file", name: "seed.md", isSameEntry: async () => pausedSame };
    await h.ctx.recoveryStorePut("recent", {
      id: "seed", fileName: "seed.md", fileHandle: seedHandle, tauriPath: "",
      rootHandle: null, rootPath: "", rootName: "", entryPath: "", openedAt: 1000,
    });
    const secretHandle = { kind: "file", name: "secret.md", isSameEntry: async () => false };
    const inFlight = h.ctx.rememberDocumentAsRecent({
      id: "sec", closed: false, handle: secretHandle, name: "secret.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await new Promise(r => setTimeout(r, 10));
    const turningOff = h.ctx.applyKeepWorkEnabled(false);
    releaseSame(false);
    await Promise.all([inFlight, turningOff]);
    assert.equal(h.stores.get("recent").size, 0, "in-flight rememberDocumentAsRecent does not leak after Keep-work OFF");

    // Same check against clearSavedWorkNow() while keepWork is ON.
    await h.ctx.applyKeepWorkEnabled(true);
    let releaseSame2;
    const pausedSame2 = new Promise(r => { releaseSame2 = r; });
    await h.ctx.recoveryStorePut("recent", {
      id: "seed2", fileName: "seed2.md", fileHandle: { kind: "file", name: "seed2.md", isSameEntry: async () => pausedSame2 },
      tauriPath: "", rootHandle: null, rootPath: "", rootName: "", entryPath: "", openedAt: 1000,
    });
    const inFlight2 = h.ctx.rememberDocumentAsRecent({
      id: "sec2", closed: false, handle: { kind: "file", name: "leaked.md", isSameEntry: async () => false }, name: "leaked.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await new Promise(r => setTimeout(r, 10));
    const clearing = h.ctx.clearSavedWorkNow();
    await new Promise(r => setTimeout(r, 10));
    releaseSame2(false);
    await Promise.all([inFlight2, clearing]);
    assert.equal(h.stores.get("recent").size, 0, "in-flight rememberDocumentAsRecent does not leak after Clear now");

    // B3-02: Legacy migration does not write to IndexedDB when Keep-work is OFF at startup.
    const offLegacy = makeRecentHarness({
      isTauri: true,
      legacyJson: JSON.stringify([{ name: "private.md", path: "private.md", tauriPath: "C:\\secret\\private.md", openedAt: 5000 }]),
    });
    vm.runInContext("let keepWorkEnabled = false; function isKeepWorkEnabled() { return keepWorkEnabled; }", offLegacy.ctx);
    assert.deepEqual(Array.from(await offLegacy.ctx.listRecentDocuments()), [], "Keep-work OFF returns empty recent list");
    assert.equal(offLegacy.ls.has("offline_md_editor_viewer_recent_files"), false, "removes legacy key without migrating");
    assert.equal((offLegacy.stores.get("recent")?.size || 0), 0, "no legacy record written to IndexedDB while Keep-work OFF");

    // B3-03: Rapid OFF -> ON does not let earlier slow OFF overwrite ON; Cancel restores actual keepWorkEnabled.
    const raceToggle = makeRecentHarness({ isTauri: false });
    let releaseDraftRead;
    const origReadAll = raceToggle.ctx.recoveryStoreReadAll;
    raceToggle.ctx.recoveryStoreReadAll = store => store === "drafts"
      ? new Promise(r => { releaseDraftRead = () => r([]); })
      : origReadAll(store);
    Object.assign(raceToggle.ctx, {
      STORAGE_KEEP_WORK_KEY: "offline_md_editor_viewer_keep_work",
      safeLocalStorageSet: (k, v) => { raceToggle.ls.set(k, v); },
      keepWorkToggle: { checked: true },
      closeAppMenu: () => {},
      openConfirmDialog: async () => false,
      removeNotice: () => {},
    });
    vm.runInContext("let keepWorkEnabled = true; function isKeepWorkEnabled() { return keepWorkEnabled; }", raceToggle.ctx);
    vm.runInContext(extractFunction("applyKeepWorkEnabled"), raceToggle.ctx);
    const slowOff = raceToggle.ctx.applyKeepWorkEnabled(false);
    const fastOn = raceToggle.ctx.applyKeepWorkEnabled(true);
    releaseDraftRead();
    await Promise.all([slowOff, fastOn]);
    assert.equal(raceToggle.ctx.isKeepWorkEnabled(), true, "later ON wins over earlier slow OFF");
    assert.equal(raceToggle.ctx.keepWorkToggle.checked, true);

    // B3-04: recoveryDb() recovers after a synchronous SecurityError throw and after unexpected db.onclose.
    let openAttempts = 0;
    let fakeDbObj = null;
    const resilientCtx = vm.createContext({
      Promise, Error, Array,
      indexedDB: {
        open() {
          openAttempts += 1;
          if (openAttempts === 1) throw new Error("SecurityError: sync blocked");
          const req = {};
          queueMicrotask(() => {
            fakeDbObj = {
              objectStoreNames: { contains: () => true },
              createObjectStore: () => {},
              transaction: () => {
                const tx = { objectStore: () => ({ getAll: () => { const r = {}; queueMicrotask(() => { r.result = []; r.onsuccess?.(); }); return r; } }) };
                queueMicrotask(() => tx.oncomplete?.());
                return tx;
              },
              close() {},
            };
            req.result = fakeDbObj;
            req.onsuccess?.();
          });
          return req;
        },
      },
    });
    vm.runInContext(`const RECOVERY_DB_NAME = "offline-md-editor-recovery"; const RECOVERY_DB_VERSION = 1; const RECOVERY_SCHEMA_VERSION = 1; const RECOVERY_STORES = ["recent", "drafts", "sessions"]; let recoveryDatabase; let recentClearGeneration = 0;`, resilientCtx);
    for (const name of ["idbResult", "recoveryDb", "recoveryTransaction", "recoveryStoreReadAll"]) {
      vm.runInContext(extractFunction(name), resilientCtx);
    }
    await assert.rejects(resilientCtx.recoveryStoreReadAll("recent"), /SecurityError/);
    assert.deepEqual(Array.from(await resilientCtx.recoveryStoreReadAll("recent")), [], "recovers after sync open() throw");
    assert.equal(openAttempts, 2);
    fakeDbObj.onclose(); // simulate unexpected browser eviction
    assert.deepEqual(Array.from(await resilientCtx.recoveryStoreReadAll("recent")), [], "reopens after db.onclose");
    assert.equal(openAttempts, 3);

    // B3-05: openStoredDocument syncs active tab highlight, bumps recent/status on existing, and relinks Desktop & Browser parent folders.
    const relink = makeRecentHarness({ isTauri: false });
    const synced = [];
    const statuses = [];
    relink.ctx.syncDirectorySelectionForDocument = s => { synced.push(s.id); };
    relink.ctx.setStatus = msg => { statuses.push(msg); };
    const parentDir = {
      kind: "directory", name: "proj",
      isSameEntry: async o => o === parentDir,
      resolve: async fh => fh === subFile ? ["docs", "guide.md"] : null,
    };
    const oldSubRoot = { kind: "directory", name: "docs", isSameEntry: async () => false };
    const subFile = { kind: "file", name: "guide.md", isSameEntry: async o => o === subFile, queryPermission: async () => "granted", getFile: async () => ({ name: "guide.md", text: "hi" }) };
    relink.dirState.handle = parentDir;
    relink.dirState.name = "proj";
    const activeDoc = {
      id: "doc-active", closed: false, name: "guide.md", handle: subFile,
      directoryRootHandle: oldSubRoot, directoryRootPath: "", directoryRootName: "docs", directoryEntryPath: "guide.md",
    };
    relink.documentStates.set("doc-active", activeDoc);
    relink.ctx.activeDocumentId = "doc-active";
    await relink.ctx.openStoredDocument({
      fileName: "guide.md", fileHandle: subFile, tauriPath: "",
      rootHandle: oldSubRoot, rootPath: "", rootName: "docs", entryPath: "guide.md",
    }, { statusMessage: "recentOpened" });
    assert.strictEqual(activeDoc.directoryRootHandle, parentDir, "Browser parent-folder resolve relinks active tab");
    assert.equal(activeDoc.directoryEntryPath, "docs/guide.md");
    assert.deepEqual(synced, ["doc-active"], "syncDirectorySelectionForDocument runs for already-active tab");
    assert.equal(statuses.at(-1), "recentOpened", "existing tab sets statusMessage");
    assert.equal((await relink.ctx.listRecentDocuments())[0].fileName, "guide.md", "existing tab bumps recent list");

    const dtRelink = makeRecentHarness({ isTauri: true });
    dtRelink.dirState.handle = "C:\\work";
    dtRelink.dirState.name = "C:\\work";
    await dtRelink.ctx.openStoredDocument({
      fileName: "migrated.md", fileHandle: null, tauriPath: "C:\\work\\sub\\migrated.md",
      rootHandle: null, rootPath: "", rootName: "", entryPath: "",
    });
    assert.equal(dtRelink.openedCalls[0].metadata.directoryRootPath, "C:\\work", "Desktop links legacy/rootless record inside open folder");
    assert.equal(dtRelink.openedCalls[0].metadata.directoryEntryPath, "sub/migrated.md");

    // B3-06 & B3-08: Rapid double-click on a recent row invokes requestPermission only once; SecurityError shows permissionDenied.
    const dbl = makeRecentHarness({ isTauri: false });
    let permRequests = 0;
    let releasePerm;
    const slowFile = {
      kind: "file", name: "slow.md",
      isSameEntry: async o => o === slowFile,
      queryPermission: async () => "prompt",
      requestPermission: async () => { permRequests += 1; return await new Promise(r => { releasePerm = r; }); },
      getFile: async () => ({ name: "slow.md", text: "ok" }),
    };
    await dbl.ctx.rememberDocumentAsRecent({
      id: "s1", closed: false, handle: slowFile, name: "slow.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await dbl.ctx.openRecentFiles();
    const rowBtn = dbl.recentList.children[0].children[0];
    rowBtn.click();
    rowBtn.click(); // rapid 2nd click while awaiting requestPermission
    await new Promise(r => setTimeout(r, 10));
    assert.equal(permRequests, 1, "rapid double-click does not trigger duplicate permission prompt");
    releasePerm("granted");
    await new Promise(r => setTimeout(r, 15));
    assert.equal(dbl.openedCalls.length, 1, "rapid double-click opens only one tab");

    const secFile = {
      kind: "file", name: "sec.md",
      isSameEntry: async o => o === secFile,
      queryPermission: async () => "prompt",
      requestPermission: async () => { const e = new Error("User activation required"); e.name = "SecurityError"; throw e; },
    };
    await dbl.ctx.clearRecentDocuments();
    await dbl.ctx.rememberDocumentAsRecent({
      id: "sec1", closed: false, handle: secFile, name: "sec.md",
      directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
    });
    await dbl.ctx.openRecentFiles();
    const secRow = dbl.recentList.children[0];
    secRow.children[0].click();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(secRow.querySelector(".recent-row-error").children[0].textContent, "recentPermissionDenied", "SecurityError classifies as permissionDenied, not notFound");

    // B3-07: Desktop folder move updates nested rootPath + rootHandle and case/backslash entryPath.
    const dtMove = makeRecentHarness({ isTauri: true });
    dtMove.dirState.handle = "C:\\work";
    await dtMove.ctx.recoveryStorePut("recent", {
      id: "m-root", fileName: "a.md", fileHandle: null, tauriPath: "C:\\work\\dir\\sub\\a.md",
      rootHandle: "C:\\work\\dir\\sub", rootPath: "C:\\work\\dir\\sub", rootName: "sub", entryPath: "a.md", openedAt: 2000,
    });
    await dtMove.ctx.recoveryStorePut("recent", {
      id: "m-case", fileName: "d.md", fileHandle: null, tauriPath: "C:\\work\\DIR\\d.md",
      rootHandle: "C:\\work", rootPath: "C:\\work", rootName: "work", entryPath: "DIR\\d.md", openedAt: 3000,
    });
    await dtMove.ctx.applyStoredRecentMoveMatches(
      { isTauri: true, kind: "dir", oldTauriPath: "C:\\work\\dir", oldDisplayPath: "dir" },
      { newTauriPath: "C:\\work\\renamed-dir", newDisplayPath: "renamed-dir", newName: "renamed-dir" }
    );
    const movedRows = new Map((await dtMove.ctx.listRecentDocuments()).map(r => [r.id, r]));
    assert.equal(movedRows.get("m-root").rootPath, "C:/work/renamed-dir/sub");
    assert.equal(movedRows.get("m-root").rootHandle, "C:/work/renamed-dir/sub");
    assert.equal(movedRows.get("m-case").entryPath, "renamed-dir/d.md");

    // Storage event listener handles localStorage.clear() (event.key === null).
    assert.match(html, /event\.key === STORAGE_KEEP_WORK_KEY \|\| event\.key === null/, "storage listener handles localStorage.clear() key===null");
  }
}

// Local draft backups: per-document timers, clean-save deletion, continued edits during save,
// download/close preservation, quota pruning protecting active windows, rename/move sync,
// Undo save draft scheduling, and Keep-work confirmation.
{
  const makeDraftHarness = ({ isTauri = false, supportsFsAccess = true, activeLockWindowIds = null, failPut = false, maxTotalBytes = 100 * 1024 * 1024, maxDocBytes = 64 * 1024 * 1024 } = {}) => {
    const stores = new Map([["recent", new Map()], ["drafts", new Map()], ["sessions", new Map()]]);
    const notices = [];
    const removedNotices = [];
    const timers = new Map();
    let nextTimerId = 1;
    let fakeNow = 1766664000000;
    const ls = new Map();
    const confirmAnswers = [];
    const closeDialogAnswers = [];
    const fakeDb = {
      objectStoreNames: { contains: name => stores.has(name) },
      createObjectStore: name => { if (!stores.has(name)) stores.set(name, new Map()); },
      transaction(names) {
        const tx = {
          objectStore(storeName) {
            const map = stores.get(storeName);
            return {
              getAll() {
                const req = {};
                queueMicrotask(() => { req.result = Array.from(map.values()); req.onsuccess?.(); });
                return req;
              },
              get(id) {
                const req = {};
                queueMicrotask(() => { req.result = map.get(id); req.onsuccess?.(); });
                return req;
              },
              put(val) {
                if (failPut) {
                  queueMicrotask(() => { tx.error = new Error("QuotaExceededError"); tx.onerror?.(); });
                  return;
                }
                map.set(val.id, val);
              },
              delete(id) { map.delete(id); },
              clear() { map.clear(); },
            };
          },
        };
        queueMicrotask(() => { if (!failPut) tx.oncomplete?.(); });
        return tx;
      },
      close() {},
    };
    const fakeIndexedDB = {
      open() {
        const req = {};
        queueMicrotask(() => { req.result = fakeDb; req.onsuccess?.(); });
        return req;
      },
    };
    const fakeLocks = activeLockWindowIds === false ? undefined : {
      held: [],
      request(name, cb) {
        this.held.push({ name });
        cb();
        return new Promise(() => {});
      },
      async query() {
        const extra = (activeLockWindowIds || []).map(id => ({ name: `offline-md-editor-window:${id}` }));
        return { held: [...this.held, ...extra] };
      },
    };
    const documentStates = new Map();
    const dirState = { handle: null, name: "" };
    const ctx = vm.createContext({
      Promise, Error, Array, Map, Set, Object, Number, String, Math, Uint8Array, ArrayBuffer, Blob,
      TextEncoder, TextDecoder, URL: { createObjectURL: () => "blob:test", revokeObjectURL: () => {} },
      Date: class FakeDate extends Date {
        constructor(...args) { super(...(args.length ? args : [fakeNow])); }
        static now() { return fakeNow; }
      },
      crypto: {
        getRandomValues: arr => { for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 1) & 0xff; return arr; },
        subtle: {
          digest: async (_alg, buf) => {
            const u8 = new Uint8Array(buf);
            const out = new Uint8Array(32);
            for (let i = 0; i < u8.length; i += 1) out[i % 32] = (out[i % 32] + u8[i] + 1) & 0xff;
            return out.buffer;
          },
        },
      },
      navigator: fakeLocks ? { locks: fakeLocks } : {},
      indexedDB: fakeIndexedDB,
      setTimeout: (fn, delay) => {
        const id = nextTimerId++;
        timers.set(id, { fn, at: fakeNow + delay });
        return id;
      },
      clearTimeout: id => { timers.delete(id); },
      window: { setTimeout: () => 0, clearTimeout: () => {} },
      document: { createElement: () => ({ click() {} }) },
      isTauri,
      supportsFsAccess,
      MAX_FILE_BYTES: 64 * 1024 * 1024,
      STORAGE_KEEP_WORK_KEY: "offline_md_editor_viewer_keep_work",
      STORAGE_RECENT_FILES_KEY: "offline_md_editor_viewer_recent_files",
      safeLocalStorageGet: k => (ls.has(k) ? ls.get(k) : null),
      safeLocalStorageSet: (k, v) => { ls.set(k, String(v)); },
      safeLocalStorageRemove: k => { ls.delete(k); },
      documentStates,
      dirState,
      activeDocumentId: "doc-1",
      source: { value: "", selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, textLength: 0, focus() {} },
      preview: { scrollTop: 0 },
      encodingSelect: { value: "utf-8" },
      bomCheckbox: { checked: false },
      lineEndingSelect: { value: "lf" },
      saveBtn: { disabled: false, querySelector: () => null, textContent: "" },
      saveAsBtn: { disabled: false },
      keepWorkToggle: { checked: true },
      sourceIsComposing: false,
      t: (_g, k) => k,
      tDirty: k => k,
      editingText: k => k,
      setUiTooltip: () => {},
      setSaveBtnLabel: () => {},
      setSaveAsBtnLabel: () => {},
      renderSaveState: () => {},
      renderDocumentTabs: () => {},
      setBaselineText: () => {},
      setAppDocumentTitle: () => {},
      setEncodingSelectValue: () => {},
      isSaveStateVisible: () => true,
      getSaveStateLabel: s => (s.unsaved ? "unsaved" : "saved"),
      getDownloadedAtLabel: () => "downloaded",
      getSuggestedSaveName: s => s.name || "untitled.md",
      getDocumentTabLabel: s => s.name || "Untitled",
      syncDirectorySelectionForDocument: () => {},
      focusSourceAfterSave: () => {},
      setStatus: () => {},
      closeAppMenu: () => {},
      showSavedNotice: () => {},
      showNotice: n => { notices.push(n); },
      removeNotice: k => { removedNotices.push(k); },
      openConfirmDialog: async () => (confirmAnswers.length ? confirmAnswers.shift() : true),
      openDocumentCloseDialog: async () => (closeDialogAnswers.length ? closeDialogAnswers.shift() : "cancel"),
      openTextPrompt: async (_t, def) => def,
      reportSaveFailure: () => {},
      selectDocumentTab: () => {},
      rememberVersion: async () => {},
      rememberDocumentAsRecent: async () => {},
      refreshDocumentDiskStamp: async () => {},
      detectEncodingLoss: () => false,
      hasUnreadableBytes: () => false,
      encodeFileContent: text => new TextEncoder().encode(text),
      equalFileBytes: (a, b) => !!a && !!b && Buffer.from(a).equals(Buffer.from(b)),
      decodeMarkdownBuffer: buf => ({ text: new TextDecoder().decode(buf) }),
      captureActiveDocumentState: () => {
        const s = documentStates.get(ctx.activeDocumentId);
        if (s) s.text = ctx.source.value;
      },
      getDocumentState: (id = ctx.activeDocumentId) => documentStates.get(id) || null,
      addDocumentState: (overrides = {}) => {
        const s = {
          id: "doc-fresh", name: "", handle: null, encoding: "utf-8", encodingChosen: false,
          bom: false, lineEnding: "lf", buffer: null, unsaved: false, readOnly: false,
          hasContent: false, closed: false, text: "", selectionStart: 0, selectionEnd: 0,
          sourceScrollTop: 0, sourceScrollLeft: 0, previewScrollTop: 0,
          draftIdleTimer: null, draftMaxTimer: null, draftLastSavedSnapshot: null,
          draftLastBuffer: null, draftBaseDigest: "", draftHasRecord: false, draftGeneration: 0,
          ...overrides,
        };
        documentStates.set(s.id, s);
        return s;
      },
      activateDocumentState: id => {
        ctx.activeDocumentId = id;
        ctx.source.value = documentStates.get(id).text;
        return true;
      },
      closeDocumentState: id => {
        const s = documentStates.get(id);
        if (!s) return;
        ctx.clearDocumentDraftTimers(s);
        s.closed = true;
        documentStates.delete(id);
      },
      ensureWritableHandle: async ({ documentId }) => {
        const s = documentStates.get(documentId);
        return { handle: s.handle, existing: true };
      },
      readSaveTarget: async handle => handle._disk ?? new ArrayBuffer(0),
      writeSaveTarget: async (handle, bytes) => {
        if (handle._failWrite) throw new Error("Write failed");
        handle._disk = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
      getPathDirectoryName: p => String(p || "").replace(/[\\/][^\\/]+$/, ""),
      isPathInsideDirectory: (p, d) => p === d || p.startsWith(`${d}/`),
      isSameBrowserHandle: async (a, b) => (a && b ? (typeof a.isSameEntry === "function" ? a.isSameEntry(b) : a === b) : false),
      getNestedFileHandle: async (dir, rel) => dir._nested?.get(rel) || null,
      normalizePathForCompare: p => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
      queueRecentStoreWork: fn => fn(),
    });
    vm.runInContext(`
      const RECOVERY_DB_NAME = "offline-md-editor-recovery";
      const RECOVERY_DB_VERSION = 1;
      const RECOVERY_SCHEMA_VERSION = 1;
      const RECOVERY_STORES = ["recent", "drafts", "sessions"];
      let recoveryDatabase;
      let recentClearGeneration = 0;
      let keepWorkEnabled = true;
      let keepWorkTransitionGen = 0;
      let keepWorkConfirmOpen = false;
      function isKeepWorkEnabled() { return keepWorkEnabled; }
      const fileState = new Proxy({}, {
        get(_t, p) { const s = documentStates.get(activeDocumentId); return s ? s[p] : undefined; },
        set(_t, p, v) { const s = documentStates.get(activeDocumentId); if (!s) return false; s[p] = v; return true; },
      });
    `, ctx);
    vm.runInContext(`
      const DRAFT_IDLE_DELAY_MS = 2000;
      const DRAFT_MAX_INTERVAL_MS = 10000;
      const DRAFT_MAX_DOC_BYTES = ${maxDocBytes};
      const DRAFT_MAX_TOTAL_BYTES = ${maxTotalBytes};
      const DRAFT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
      const DRAFT_LOCK_PREFIX = "offline-md-editor-window:";
      let draftClearGeneration = 0;
      let pendingRecoveryDrafts = { items: [], locksSupported: true };
      let draftStoreQueue = Promise.resolve();
      let draftWriteFailureNoticed = false;
      const pendingDraftDeletePromises = new Set();
    `, ctx);
    for (const name of [
      "idbResult", "recoveryDb", "recoveryTransaction", "recoveryStoreReadAll",
      "recoveryStoreGet", "recoveryStorePut", "recoveryStoreDelete", "clearRecoveryStores",
      "createWindowInstanceId", "acquireWindowRecoveryLock", "listActiveRecoveryWindowIds",
      "queueDraftStoreWork", "trackDraftDeletePromise", "waitForPendingDraftDeletes",
      "getDraftRecordId", "extractDraftFirstLine", "clearDocumentDraftTimers",
      "resetAllOpenDraftTracking", "syncDraftWriteFailureNotice", "notifyDraftWriteFailure", "resolveDraftBaseDigest",
      "captureDraftSnapshot", "sameDraftSnapshot", "scheduleDocumentDraftSave",
      "flushDocumentDraft", "flushAllDirtyDrafts", "deleteDocumentDraft",
      "collectStoredDraftMoveMatches", "applyStoredDraftMoveMatches",
      "createSaveError", "getSaveErrorCode", "describeSaveError", "getSaveErrorDetails",
      "getSaveSnapshot", "isSaveSnapshotCurrent", "createLastSave", "canUndoLastSave",
      "queueFileWork", "runSave", "hashFileBytes", "saveFile", "downloadDocument",
      "isDownloadCurrent", "putBackLastSave", "undoLastSave",
      "setDirtyState", "requestCloseDocument", "applyKeepWorkEnabled",
    ]) {
      vm.runInContext(extractFunction(name), ctx);
    }
    vm.runInContext("const windowInstanceId = createWindowInstanceId(); let windowLockHeld = false; acquireWindowRecoveryLock();", ctx);

    const advanceMs = async (ms) => {
      fakeNow += ms;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.at <= fakeNow) {
          timers.delete(id);
          entry.fn();
        }
      }
      await new Promise(r => setTimeout(r, 15));
      await ctx.queueDraftStoreWork(async () => {});
    };
    const makeDoc = (id, overrides = {}) => {
      const s = {
        id, name: `${id}.md`, handle: { name: `${id}.md`, requestPermission: async () => "granted", _disk: new TextEncoder().encode("orig").buffer },
        directoryRootHandle: null, directoryRootPath: "", directoryRootName: "", directoryEntryPath: "",
        encoding: "utf-8", encodingChangeInProgress: false, encodingChosen: false, bom: false, lineEnding: "lf",
        buffer: new TextEncoder().encode("orig").buffer, baseDigest: "",
        unsaved: false, readOnly: false, hasContent: true, closed: false,
        text: "orig", baselineText: "orig", selectionStart: 0, selectionEnd: 0,
        sourceScrollTop: 0, sourceScrollLeft: 0, previewScrollTop: 0,
        fileWork: null, saveInProgress: false, lastSave: null, download: null,
        draftIdleTimer: null, draftMaxTimer: null, draftLastSavedSnapshot: null,
        draftLastBuffer: null, draftBaseDigest: "", draftHasRecord: false, draftGeneration: 0,
        ...overrides,
      };
      documentStates.set(id, s);
      return s;
    };
    return { ctx, stores, notices, removedNotices, documentStates, dirState, confirmAnswers, closeDialogAnswers, advanceMs, makeDoc, ls };
  };

  // 1. Typing writes 1 draft after 2 seconds; clean save deletes it.
  {
    const h = makeDraftHarness();
    const d1 = h.makeDoc("doc-1");
    h.ctx.source.value = "hello draft";
    h.ctx.setDirtyState(true);
    assert.equal(h.stores.get("drafts").size, 0, "no draft written synchronously on keystroke");
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1, "1 draft written after 2s idle");
    const rec = Array.from(h.stores.get("drafts").values())[0];
    assert.equal(await rec.body.text(), "hello draft", "draft body Blob holds typed text");
    assert.ok(rec.baseDigest && rec.baseDigest !== "unknown", "draft stores SHA-256 baseDigest");
    await h.ctx.runSave({ documentId: "doc-1" });
    await h.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h.stores.get("drafts").size, 0, "clean save deletes the draft");
    assert.equal(d1.draftLastSavedSnapshot, null, "deleting draft clears cached snapshot");
  }

  // 2. Typing and switching tabs after 1s still writes the previous document's draft.
  {
    const h = makeDraftHarness();
    const d1 = h.makeDoc("doc-1");
    h.makeDoc("doc-2");
    h.ctx.source.value = "doc1 edited";
    h.ctx.setDirtyState(true);
    await h.advanceMs(1000);
    assert.equal(h.stores.get("drafts").size, 0, "not yet written at 1s");
    // Switch to doc-2 (capture doc-1 text into d1.text first)
    d1.text = h.ctx.source.value;
    h.ctx.activeDocumentId = "doc-2";
    h.ctx.source.value = "doc2 clean";
    await h.advanceMs(1000);
    assert.equal(h.stores.get("drafts").size, 1, "doc-1 draft still writes after switching to doc-2 at 1s");
    const rec = Array.from(h.stores.get("drafts").values())[0];
    assert.equal(rec.documentId, "doc-1");
    assert.equal(await rec.body.text(), "doc1 edited");
  }

  // 3. Continued typing while save is in flight keeps the draft.
  {
    const h = makeDraftHarness();
    const d1 = h.makeDoc("doc-1");
    let releaseWrite;
    h.ctx.writeSaveTarget = async () => new Promise(r => { releaseWrite = r; });
    h.ctx.source.value = "v1";
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1);
    const saving = h.ctx.runSave({ documentId: "doc-1" });
    await new Promise(r => setTimeout(r, 10));
    h.ctx.source.value = "v1 + more";
    h.ctx.setDirtyState(true);
    releaseWrite();
    await saving;
    assert.equal(d1.unsaved, true, "doc remains unsaved when typed during save");
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1, "draft stays after save if user typed during save");
    assert.equal(await Array.from(h.stores.get("drafts").values())[0].body.text(), "v1 + more");
  }

  // 4. Download, Download-and-close, and failed save keep the draft; Discard-and-close deletes it.
  {
    const h = makeDraftHarness({ supportsFsAccess: false });
    const d1 = h.makeDoc("doc-1");
    h.ctx.source.value = "download text";
    h.ctx.source.textLength = "download text".length;
    h.ctx.setDirtyState(true);
    const res = await h.ctx.runSave({ documentId: "doc-1" });
    assert.equal(res, "downloaded");
    await h.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h.stores.get("drafts").size, 1, "downloading keeps the draft");

    // Download and close keeps the draft even after closing the tab.
    h.closeDialogAnswers.push("save");
    h.confirmAnswers.push(true);
    const closed = await h.ctx.requestCloseDocument("doc-1");
    assert.equal(closed, true);
    await h.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h.stores.get("drafts").size, 1, "Download and close keeps the draft");
    assert.equal(d1.closed, true);

    // Failed save keeps the draft; Discard and close deletes it.
    const h2 = makeDraftHarness({ supportsFsAccess: true });
    const d2 = h2.makeDoc("doc-1");
    d2.handle._failWrite = true;
    h2.ctx.source.value = "fail save text";
    h2.ctx.setDirtyState(true);
    await h2.advanceMs(2000);
    assert.equal(h2.stores.get("drafts").size, 1);
    assert.equal(await h2.ctx.runSave({ documentId: "doc-1" }), false, "failed save returns false");
    await h2.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h2.stores.get("drafts").size, 1, "failed save keeps the draft");
    h2.closeDialogAnswers.push("discard");
    assert.equal(await h2.ctx.requestCloseDocument("doc-1"), true);
    await h2.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h2.stores.get("drafts").size, 0, "Discard and close deletes the draft");
  }

  // 5. Quota (> 100 MiB simulated with small cap) evicts inactive windows oldest-first and protects active windows.
  {
    const h = makeDraftHarness({ activeLockWindowIds: ["other-active"], maxTotalBytes: 25, maxDocBytes: 25 });
    await h.ctx.recoveryStorePut("drafts", {
      id: "dead-old:doc-a", windowId: "dead-old", documentId: "doc-a", updatedAt: 1000,
      size: 12, body: new Blob(["123456789012"]),
    });
    await h.ctx.recoveryStorePut("drafts", {
      id: "other-active:doc-b", windowId: "other-active", documentId: "doc-b", updatedAt: 500,
      size: 12, body: new Blob(["abcdefghijkl"]),
    });
    h.makeDoc("doc-1");
    h.ctx.source.value = "1234567890"; // 10 bytes: total 34 > 25 -> evicts dead-old (12) -> total 22 <= 25
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").has("dead-old:doc-a"), false, "inactive window's old draft is evicted");
    assert.equal(h.stores.get("drafts").has("other-active:doc-b"), true, "active window's draft is never evicted");
    assert.equal(h.stores.get("drafts").size, 2);

    // If active windows alone exceed cap, write fails with draftFailed notice without deleting active draft.
    h.ctx.source.value = "12345678901234567890"; // 20 bytes + 12 active = 32 > 25
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").has("other-active:doc-b"), true, "active window draft still protected when over cap");
    assert.ok(h.notices.some(n => n.kind === "draftFailed" && n.isError === true), "shows red draftFailed notice once");
  }

  // 6. Rename/move updates stored drafts in both Desktop and Browser even when body text is unchanged.
  {
    const dt = makeDraftHarness({ isTauri: true });
    dt.dirState.handle = "C:\\work";
    dt.makeDoc("doc-1", {
      name: "old.md",
      handle: { name: "old.md", tauriPath: "C:\\work\\old.md" },
      directoryRootPath: "C:\\work", directoryRootHandle: "C:\\work", directoryRootName: "work", directoryEntryPath: "old.md",
    });
    dt.ctx.source.value = "unchanged draft text";
    dt.ctx.setDirtyState(true);
    await dt.advanceMs(2000);
    await dt.ctx.applyStoredDraftMoveMatches(
      { isTauri: true, kind: "file", oldTauriPath: "C:\\work\\old.md", oldDisplayPath: "old.md" },
      { newTauriPath: "C:\\work\\renamed.md", newDisplayPath: "renamed.md", newName: "renamed.md" }
    );
    const dtDraft = Array.from(dt.stores.get("drafts").values())[0];
    assert.equal(dtDraft.fileName, "renamed.md", "Desktop rename updates stored draft fileName");
    assert.equal(dtDraft.tauriPath, "C:\\work\\renamed.md", "Desktop rename updates stored draft tauriPath");
    assert.equal(dtDraft.entryPath, "renamed.md", "Desktop rename updates stored draft entryPath");

    const br = makeDraftHarness({ isTauri: false });
    const rootH = { kind: "directory", name: "work", isSameEntry: async o => o === rootH };
    const oldH = { kind: "file", name: "old.md", isSameEntry: async o => o === oldH, requestPermission: async () => "granted" };
    const newH = { kind: "file", name: "renamed.md", isSameEntry: async o => o === newH, requestPermission: async () => "granted" };
    br.dirState.handle = rootH;
    br.makeDoc("doc-1", {
      name: "old.md", handle: oldH, directoryRootHandle: rootH, directoryRootName: "work", directoryEntryPath: "old.md",
    });
    br.ctx.source.value = "unchanged browser draft";
    br.ctx.setDirtyState(true);
    await br.advanceMs(2000);
    const matches = await br.ctx.collectStoredDraftMoveMatches({ kind: "file", oldHandle: oldH, oldDisplayPath: "old.md" });
    await br.ctx.applyStoredDraftMoveMatches(matches, { newHandle: newH, newDisplayPath: "renamed.md", newName: "renamed.md" });
    const brDraft = Array.from(br.stores.get("drafts").values())[0];
    assert.strictEqual(brDraft.fileHandle, newH, "Browser rename updates stored draft fileHandle");
    assert.equal(brDraft.fileName, "renamed.md", "Browser rename updates stored draft fileName");
    assert.equal(brDraft.entryPath, "renamed.md", "Browser rename updates stored draft entryPath");
  }

  // 7. Turning Keep-work OFF with 1 draft asks confirmation; Cancel keeps draft and switch ON; OK clears and stops writes.
  {
    const h = makeDraftHarness();
    h.makeDoc("doc-1");
    h.ctx.source.value = "draft to confirm";
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1);

    h.confirmAnswers.push(false);
    const canceled = await h.ctx.applyKeepWorkEnabled(false);
    assert.equal(canceled, false);
    assert.equal(h.ctx.isKeepWorkEnabled(), true, "Keep-work remains ON after Cancel");
    assert.equal(h.ctx.keepWorkToggle.checked, true);
    assert.equal(h.stores.get("drafts").size, 1, "draft remains after Cancel");

    h.confirmAnswers.push(true);
    const turnedOff = await h.ctx.applyKeepWorkEnabled(false);
    assert.equal(turnedOff, true);
    assert.equal(h.ctx.isKeepWorkEnabled(), false);
    assert.equal(h.stores.get("drafts").size, 0, "draft cleared after confirming Keep-work OFF");

    h.ctx.source.value = "typed while off";
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 0, "no draft written while Keep-work is OFF");
  }

  // 8. Undo save after saving re-writes 1 draft with the same text, and Undo save while switching tabs still writes 1 draft.
  {
    const h = makeDraftHarness();
    const d1 = h.makeDoc("doc-1");
    h.ctx.source.value = "edited once";
    h.ctx.setDirtyState(true);
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1);
    await h.ctx.runSave({ documentId: "doc-1" });
    await h.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h.stores.get("drafts").size, 0, "draft deleted after save");

    // Undo save on active tab: same text as before save must still produce 1 draft!
    await h.ctx.undoLastSave("doc-1");
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1, "Undo save after saving writes 1 draft even with same text");
    assert.equal(await Array.from(h.stores.get("drafts").values())[0].body.text(), "edited once");

    // Save again, then start Undo save and switch to doc-2 mid-write!
    await h.ctx.runSave({ documentId: "doc-1" });
    await h.ctx.queueDraftStoreWork(async () => {});
    assert.equal(h.stores.get("drafts").size, 0);
    h.makeDoc("doc-2");
    let releaseUndoWrite;
    const origWrite = h.ctx.writeSaveTarget;
    h.ctx.writeSaveTarget = async (handle, bytes) => {
      await new Promise(r => { releaseUndoWrite = r; });
      return origWrite(handle, bytes);
    };
    const undoing = h.ctx.undoLastSave("doc-1");
    await new Promise(r => setTimeout(r, 10));
    d1.text = h.ctx.source.value;
    h.ctx.activeDocumentId = "doc-2";
    h.ctx.source.value = "doc2";
    releaseUndoWrite();
    await undoing;
    await h.advanceMs(2000);
    assert.equal(h.stores.get("drafts").size, 1, "Undo save while switching tabs still schedules and writes 1 draft");
    assert.equal(Array.from(h.stores.get("drafts").values())[0].documentId, "doc-1");
  }

  // 9. Crash recovery: active vs inactive window filtering, locks-unavailable hint, >5 rows footer,
  // 30-day expiry show-once-then-delete, restore without permission, baseDigest save/external checks,
  // write-new-before-delete-old, and already-open clean vs dirty tab handling.
  {
    const extendRecovery = (h) => {
      vm.runInContext(`
        const RECOVERY_NOTICE_MAX_ROWS = 5;
        let nextDocumentId = 1;
        const restoringDraftIds = new Set();
        const EXTERNAL_CHECK_RETRY_MS = 1000;
        const EXTERNAL_WRITE_SETTLE_MS = 1000;
        const EXTERNAL_READ_MAX_RETRIES = 5;
        let currentLang = "en";
      `, h.ctx);
      Object.assign(h.ctx, {
        renderNotices: () => {},
        buildCopySuggestedName: name => name.replace(/(\.[^.]+)?$/, " (2)$1"),
        isPlainTextFileName: () => false,
        readFileStamp: async handle => handle._stamp || { exists: true, modified: 1000, size: (handle._disk?.byteLength || 0) },
        sameDiskStamp: (a, b) => !!a && !!b && a.modified === b.modified && a.size === b.size,
        clearExternalCheckTimer: () => {},
        scheduleExternalFileCheck: () => {},
        shouldDeferExternalCheck: () => false,
        showExternalMissingNotice: () => {},
        showExternalChangedConflictNotice: (state, diskBytes) => { h.notices.push({ kind: "fileChanged", documentId: state.id, diskBytes }); },
        applyDiskContent: () => {},
        isBinaryBufferForState: () => false,
        decodeDiskBytesForState: (_s, buf) => ({ text: new TextDecoder().decode(buf) }),
      });
      for (const name of [
        "createDocumentState", "getNextUnusedUntitledNumber", "addDocumentState", "findDocumentForIdentity",
        "formatDraftTimestamp", "formatDraftExpiryDate", "getDraftDisplayName",
        "loadRecoverableDrafts", "findOpenDocumentForStoredRecord", "readOriginalFileSilently",
        "restoreRecoveryDraft", "discardRecoveryDraft", "renderRecoveryDraftsNotice",
        "checkStartupRecoveryDrafts", "handleExternalFileChange", "checkActiveDocumentExternalChange",
      ]) {
        vm.runInContext(extractFunction(name), h.ctx);
      }
      return h;
    };

    // 9a. Active window drafts are excluded; dead window drafts are shown; >5 drafts show 5 rows + footer.
    const h = extendRecovery(makeDraftHarness({ activeLockWindowIds: ["live-win"] }));
    const nowBase = h.ctx.Date.now();
    await h.ctx.recoveryStorePut("drafts", {
      id: "live-win:d1", windowId: "live-win", documentId: "d1", updatedAt: nowBase - 5000,
      fileName: "live.md", body: new Blob(["live"]), size: 4,
    });
    for (let i = 1; i <= 6; i += 1) {
      await h.ctx.recoveryStorePut("drafts", {
        id: `dead-win:d${i}`, windowId: "dead-win", documentId: `d${i}`, updatedAt: nowBase - 10000 + i * 100,
        fileName: i === 6 ? "" : `dead-${i}.md`, firstLine: i === 6 ? "First untitled line" : "",
        body: new Blob([`text ${i}`]), size: 6,
      });
    }
    const res = await h.ctx.checkStartupRecoveryDrafts();
    assert.equal(res.locksSupported, true);
    assert.equal(res.items.length, 6, "excludes active window draft and returns 6 dead-window drafts");
    const recNotice = h.notices.at(-1);
    assert.equal(recNotice.kind, "recovery");
    assert.equal(recNotice.rows.length, 5, "shows at most 5 rows in recovery banner");
    assert.ok(recNotice.rows[0].text().includes("First untitled line"), "untitled draft shows firstLine snippet");
    assert.equal(recNotice.footer(), "draftMoreCount", "shows +N more footer when > 5 drafts");
    assert.equal(recNotice.text(), "", "no other-window warning when Web Locks supported");

    // 9b. When navigator.locks is unavailable, shows other-window hint.
    const noLocks = extendRecovery(makeDraftHarness({ activeLockWindowIds: false }));
    await noLocks.ctx.recoveryStorePut("drafts", {
      id: "other:d1", windowId: "other", documentId: "d1", updatedAt: noLocks.ctx.Date.now() - 5000,
      fileName: "a.md", body: new Blob(["abc"]), size: 3,
    });
    const noLocksRes = await noLocks.ctx.checkStartupRecoveryDrafts();
    assert.equal(noLocksRes.locksSupported, false);
    assert.equal(noLocks.notices.at(-1).text(), "recoveryOtherWindowHint", "warns when locks API is unavailable");

    // 9c. 30-day expired draft is shown once with expiredNotice, then deleted on next startup.
    const exp = extendRecovery(makeDraftHarness());
    const oldTime = exp.ctx.Date.now() - (31 * 24 * 60 * 60 * 1000);
    await exp.ctx.recoveryStorePut("drafts", {
      id: "dead:old", windowId: "dead", documentId: "old", updatedAt: oldTime,
      fileName: "old.md", body: new Blob(["old text"]), size: 8,
    });
    const firstBoot = await exp.ctx.loadRecoverableDrafts();
    assert.equal(firstBoot.items.length, 1, "expired draft shown once");
    assert.equal(firstBoot.items[0].expiredNotice, true);
    assert.equal(exp.stores.get("drafts").get("dead:old").expiredShown, true, "marks expiredShown in IDB");
    const secondBoot = await exp.ctx.loadRecoverableDrafts();
    assert.equal(secondBoot.items.length, 0, "expired draft omitted on next startup");
    assert.equal(exp.stores.get("drafts").has("dead:old"), false, "expired draft deleted from IDB on next startup");

    // 9d. Restore keeps old draft if writing new draft fails.
    const failRestore = extendRecovery(makeDraftHarness({ failPut: true }));
    failRestore.stores.get("drafts").set("dead:keep", {
      id: "dead:keep", schema: 1, windowId: "dead", documentId: "keep", updatedAt: failRestore.ctx.Date.now() - 5000,
      fileName: "keep.md", body: new Blob(["important"]), size: 9,
    });
    const restoredOnFail = await failRestore.ctx.restoreRecoveryDraft(failRestore.stores.get("drafts").get("dead:keep"));
    assert.ok(restoredOnFail, "still restores text onto screen");
    assert.equal(failRestore.stores.get("drafts").has("dead:keep"), true, "old draft kept when writing new draft fails");

    // 9e. Restored draft without buffer (permission prompt) checks baseDigest on save and external-change check.
    const digestH = extendRecovery(makeDraftHarness());
    const origBytes = new TextEncoder().encode("original on disk").buffer;
    const origDigest = await digestH.ctx.hashFileBytes(origBytes);
    let permAsked = 0;
    const fh = {
      kind: "file", name: "doc.md",
      isSameEntry: async o => o === fh,
      queryPermission: async () => "prompt",
      requestPermission: async () => { permAsked += 1; return "granted"; },
      _disk: origBytes,
    };
    await digestH.ctx.recoveryStorePut("drafts", {
      id: "dead:doc", windowId: "dead", documentId: "doc", updatedAt: digestH.ctx.Date.now() - 5000,
      fileName: "doc.md", fileHandle: fh, baseDigest: origDigest,
      body: new Blob(["edited before crash"]), size: 19,
    });
    const restored = await digestH.ctx.restoreRecoveryDraft(digestH.stores.get("drafts").get("dead:doc"));
    assert.equal(permAsked, 0, "restoring does not prompt for file permission");
    assert.equal(restored.text, "edited before crash");
    assert.equal(restored.unsaved, true);
    assert.equal(restored.buffer, null, "buffer stays null when file is not silently readable");
    assert.equal(restored.baseDigest, origDigest, "retains baseDigest for save/external checks");
    assert.equal(digestH.stores.get("drafts").has("dead:doc"), false, "old draft removed after new draft succeeded");

    // If disk changed externally, saveFile rejects with FILE_CHANGED and does not overwrite.
    fh._disk = new TextEncoder().encode("modified by another app").buffer;
    digestH.ctx.source.value = "edited before crash";
    await assert.rejects(
      digestH.ctx.saveFile({ documentId: restored.id }),
      { code: "FILE_CHANGED" },
      "refuses to overwrite when disk differs from restored draft baseDigest"
    );

    // If disk is unchanged, external-change check hydrates buffer and emits NO conflict notice.
    fh._disk = origBytes;
    fh.queryPermission = async () => "granted";
    const noticesBefore = digestH.notices.length;
    await digestH.ctx.checkActiveDocumentExternalChange({ forceRead: true });
    assert.equal(digestH.notices.length, noticesBefore, "no external-change banner when disk matches baseDigest");
    assert.ok(restored.buffer instanceof ArrayBuffer, "hydrates buffer when disk matches baseDigest");
    assert.equal(restored.baseDigest, "");

    // Unknown baseDigest asks confirmation before overwriting on save.
    const unk = extendRecovery(makeDraftHarness());
    const unkHandle = {
      kind: "file", name: "u.md", requestPermission: async () => "granted",
      _disk: new TextEncoder().encode("disk bytes").buffer,
    };
    const unkDoc = unk.makeDoc("doc-u", { handle: unkHandle, buffer: null, baseDigest: "unknown", unsaved: true });
    unk.ctx.activeDocumentId = "doc-u";
    unk.ctx.source.value = "restored unknown";
    unk.confirmAnswers.push(false);
    const canceledSave = await unk.ctx.saveFile({ documentId: unkDoc.id });
    assert.equal(canceledSave, undefined, "unknown baseDigest stops when user declines confirmation");
    assert.equal(new TextDecoder().decode(unkHandle._disk), "disk bytes", "disk unchanged when confirmation declined");

    // 9f. Already-open clean doc gets restored in place; already-open dirty doc gets an unlinked copy tab.
    const openH = extendRecovery(makeDraftHarness());
    const sameHandle = { kind: "file", name: "shared.md", isSameEntry: async o => o === sameHandle, queryPermission: async () => "prompt", requestPermission: async () => "granted" };
    const cleanDoc = openH.makeDoc("doc-clean", { name: "shared.md", handle: sameHandle, unsaved: false, text: "orig" });
    await openH.ctx.recoveryStorePut("drafts", {
      id: "dead:s1", windowId: "dead", documentId: "s1", updatedAt: openH.ctx.Date.now() - 5000,
      fileName: "shared.md", fileHandle: sameHandle, baseDigest: origDigest,
      body: new Blob(["recovered into clean"]), size: 20,
    });
    const inPlace = await openH.ctx.restoreRecoveryDraft(openH.stores.get("drafts").get("dead:s1"));
    assert.equal(inPlace.id, cleanDoc.id, "restores into already-open clean tab");
    assert.equal(inPlace.text, "recovered into clean");

    // Now cleanDoc is dirty; restoring another draft for the same file opens an unlinked copy tab!
    await openH.ctx.recoveryStorePut("drafts", {
      id: "dead:s2", windowId: "dead", documentId: "s2", updatedAt: openH.ctx.Date.now() - 4000,
      fileName: "shared.md", fileHandle: sameHandle, baseDigest: origDigest,
      body: new Blob(["second draft"]), size: 12,
    });
    const copyTab = await openH.ctx.restoreRecoveryDraft(openH.stores.get("drafts").get("dead:s2"));
    assert.notEqual(copyTab.id, cleanDoc.id, "opens a separate tab when original file is already dirty");
    assert.equal(copyTab.handle, null, "copy tab is unlinked from original file");
    assert.equal(copyTab.text, "second draft");

    // 9g. Discard asks confirmation before deleting.
    openH.confirmAnswers.push(false);
    await openH.ctx.recoveryStorePut("drafts", {
      id: "dead:disc", windowId: "dead", documentId: "disc", updatedAt: openH.ctx.Date.now() - 3000,
      fileName: "disc.md", body: new Blob(["x"]), size: 1,
    });
    assert.equal(await openH.ctx.discardRecoveryDraft(openH.stores.get("drafts").get("dead:disc")), false);
    assert.equal(openH.stores.get("drafts").has("dead:disc"), true, "cancel keeps draft");
    openH.confirmAnswers.push(true);
    assert.equal(await openH.ctx.discardRecoveryDraft(openH.stores.get("drafts").get("dead:disc")), true);
    assert.equal(openH.stores.get("drafts").has("dead:disc"), false, "confirm deletes draft");

    // 9h. createLastSave preserves baseDigest across Save As + Undo Save.
    const hLast = makeDraftHarness();
    const origH = { name: "a.md", requestPermission: async () => "granted", _disk: new TextEncoder().encode("disk-v2").buffer };
    const st = hLast.makeDoc("restored-a", {
      name: "a.md", handle: origH, buffer: null, baseDigest: "sha256-of-disk-v1", unsaved: true, text: "restored edit",
    });
    const last = hLast.ctx.createLastSave(st, new TextEncoder().encode("target-orig").buffer, { linked: false, changedElsewhere: false });
    assert.equal(last.link.baseDigest, "sha256-of-disk-v1", "createLastSave preserves baseDigest when relinking after Save As");

    // 9i. Per-document draftWriteFailed: small tab success does not clear draftFailed while oversized tab is still dirty.
    const hFail = makeDraftHarness({ maxDocBytes: 10 });
    const big = hFail.makeDoc("big", { text: "0123456789ABCDEF", unsaved: true });
    const small = hFail.makeDoc("small", { text: "ok", unsaved: true });
    assert.equal(await hFail.ctx.flushDocumentDraft(big), false);
    assert.ok(hFail.notices.some(n => n.kind === "draftFailed"), "oversized tab raises draftFailed");
    assert.equal(await hFail.ctx.flushDocumentDraft(small), true);
    assert.ok(!hFail.removedNotices.includes("draftFailed"), "small tab success keeps draftFailed while big tab is still dirty");
    await hFail.ctx.deleteDocumentDraft(big);
    assert.ok(hFail.removedNotices.includes("draftFailed"), "clearing big tab dismisses draftFailed");

    // 9j. Quota pruning without Web Locks does not evict non-expired drafts from other windows.
    const hNoLock = makeDraftHarness({ activeLockWindowIds: false, maxTotalBytes: 20 });
    await hNoLock.ctx.recoveryStorePut("drafts", {
      id: "other-live:doc-x", windowId: "other-live", documentId: "doc-x",
      updatedAt: 1766664000000 - 1000, size: 15, body: new Blob(["123456789012345"]),
    });
    const dNew = hNoLock.makeDoc("doc-new", { text: "1234567890", unsaved: true });
    assert.equal(await hNoLock.ctx.flushDocumentDraft(dNew), false, "refuses to evict non-expired other-window draft when locks unsupported");
    assert.ok(hNoLock.stores.get("drafts").has("other-live:doc-x"), "other live window draft survives when locks unsupported");

    // A rename while the recovery notice is visible must retarget its Restore action too.
    for (const isTauri of [false, true]) {
      const { ctx, notices } = extendRecovery(makeDraftHarness({ isTauri }));
      const oldHandle = { name: "old.md" }, newHandle = { name: "new.md" };
      const oldTauriPath = "fixture/old.md", newTauriPath = "fixture/new.md";
      await ctx.recoveryStorePut("drafts", {
        id: "prior:1", windowId: "prior", updatedAt: ctx.Date.now(), fileName: oldHandle.name, text: "draft",
        ...(isTauri ? { tauriPath: oldTauriPath } : { fileHandle: oldHandle }),
      });
      const pending = await ctx.checkStartupRecoveryDrafts();
      const matches = await ctx.collectStoredDraftMoveMatches({ kind: "file", oldHandle, oldTauriPath });
      await ctx.applyStoredDraftMoveMatches(matches, { newHandle, newTauriPath, newName: newHandle.name });
      assert.ok(notices.at(-1).rows[0].text().includes("new.md"));
      const doc = await ctx.restoreRecoveryDraft(pending.items[0]);
      assert.equal(isTauri ? doc.handle.tauriPath : doc.handle, isTauri ? newTauriPath : newHandle);
    }

    // A tab can finish opening while the restored file's folder is being resolved.
    for (const unsaved of [false, true]) {
      const { ctx } = extendRecovery(makeDraftHarness());
      const started = Promise.withResolvers(), folder = Promise.withResolvers();
      ctx.dirState.handle = { resolve() { started.resolve(); return folder.promise; } };
      const restoring = ctx.restoreRecoveryDraft({ id: "prior:2", fileHandle: fh, fileName: fh.name, text: "draft" });
      await started.promise;
      const opened = ctx.addDocumentState({ name: fh.name, handle: fh, text: "live", unsaved });
      folder.resolve([fh.name]);
      const doc = await restoring;
      assert.equal(doc.handle, unsaved ? null : fh);
      assert.equal(doc.text, "draft");
      assert.equal(opened.text, unsaved ? "live" : "draft");
    }

    // Recovery can finish reading the original during a save comparison or after the write.
    for (const timing of ["during", "after"]) {
      const { ctx, stores } = extendRecovery(makeDraftHarness());
      const started = Promise.withResolvers(), read = Promise.withResolvers();
      ctx.readOriginalFileSilently = () => { started.resolve(); return read.promise; };
      const record = { id: "prior:3", fileHandle: { ...fh, _disk: origBytes }, baseDigest: origDigest, text: "saved" };
      await ctx.recoveryStorePut("drafts", record);
      const restoring = ctx.restoreRecoveryDraft(record);
      await started.promise;
      assert.equal(ctx.source.value, record.text);
      if (timing === "during") {
        const hash = ctx.hashFileBytes;
        ctx.hashFileBytes = async bytes => {
          ctx.hashFileBytes = hash;
          read.resolve(origBytes);
          await restoring;
          return hash(bytes);
        };
      }
      assert.equal(await ctx.runSave(), true);
      if (timing === "after") read.resolve(origBytes);
      const doc = await restoring;
      assert.equal(doc.baselineText, record.text);
      assert.equal(stores.get("drafts").has(record.id), false);
      ctx.source.value += "!";
      ctx.setDirtyState(true);
      assert.equal(await ctx.runSave(), true);
    }

    // A reload during digest comparison must not authorize overwriting the new bytes.
    {
      const { ctx, makeDoc } = extendRecovery(makeDraftHarness());
      const doc = makeDoc("doc-1", { buffer: origBytes });
      const hash = ctx.hashFileBytes;
      ctx.hashFileBytes = async bytes => {
        ctx.hashFileBytes = hash;
        doc.buffer = doc.handle._disk = new TextEncoder().encode("external").buffer;
        return hash(bytes);
      };
      await ctx.restoreRecoveryDraft({ id: "prior:4", fileHandle: doc.handle, baseDigest: origDigest, text: "draft" });
      assert.equal(ctx.source.value, "draft");
      await assert.rejects(ctx.saveFile(), { code: "FILE_CHANGED" });
      assert.equal(new TextDecoder().decode(doc.handle._disk), "external");
    }

    // The old digest can finish last, after both a rename and a more recent backup.
    for (const composing of [false, true]) {
      const { ctx, makeDoc, stores } = makeDraftHarness();
      const doc = makeDoc("doc-1", { unsaved: true });
      const hash = ctx.hashFileBytes, pending = Promise.withResolvers();
      ctx.hashFileBytes = () => pending.promise;
      ctx.source.value = "first";
      const first = ctx.flushDocumentDraft(doc);
      ctx.hashFileBytes = hash;
      doc.name = "new.md";
      doc.handle = { name: doc.name };
      ctx.source.value = "later";
      await ctx.flushDocumentDraft(doc);
      if (composing) {
        ctx.sourceIsComposing = true;
        ctx.source.value = "unfinished";
      }
      pending.resolve(await hash(doc.buffer));
      await first;
      const saved = stores.get("drafts").get(ctx.getDraftRecordId(doc));
      assert.equal(await saved.body.text(), "later");
      assert.equal(saved.fileHandle, doc.handle);
    }

    // Save As can finish while the browser compares the old handle.
    for (const action of ["open", "restore"]) {
      const { ctx, makeDoc } = extendRecovery(makeDraftHarness());
      const doc = makeDoc("doc-1");
      doc.handle.isSameEntry = async () => {
        doc.handle = { name: "other.md" };
        return true;
      };
      if (action === "open") {
        assert.equal(await ctx.findDocumentForIdentity({ fileHandle: fh }), null);
      } else {
        const restored = await ctx.restoreRecoveryDraft({ id: "prior:5", fileHandle: fh, text: "draft" });
        assert.equal(restored.handle, fh);
        assert.equal(doc.text, "orig");
      }
    }

    // Reopening or saving under another name invalidates the tab found before hashing.
    for (const action of ["reopen", "saveAs"]) {
      const { ctx, makeDoc } = extendRecovery(makeDraftHarness());
      const doc = makeDoc("doc-1", { handle: fh, buffer: origBytes });
      const hash = ctx.hashFileBytes;
      ctx.hashFileBytes = async bytes => {
        ctx.hashFileBytes = hash;
        if (action === "reopen") {
          ctx.closeDocumentState(doc.id);
          ctx.addDocumentState({ name: fh.name, handle: fh, unsaved: true, text: "live" });
        } else {
          doc.handle = { name: "other.md" };
        }
        return hash(bytes);
      };
      const restored = await ctx.restoreRecoveryDraft({ id: "prior:6", fileHandle: fh, baseDigest: origDigest, text: "draft" });
      assert.equal(restored.handle, action === "reopen" ? null : fh);
      assert.equal(restored.text, "draft");
    }

    // An old read finishing after a tree rename must reuse the tab opened under the new name.
    for (const isTauri of [false, true]) {
      const { ctx, documentStates } = extendRecovery(makeDraftHarness({ isTauri }));
      const entryFor = name => ({ name, path: name, ...(isTauri
        ? { tauriPath: "fixture/" + name }
        : { fileHandle: { name, getFile: async () => ({ name }) } }) });
      const entry = entryFor("old.md");
      const started = Promise.withResolvers(), read = Promise.withResolvers();
      const load = () => { started.resolve(); return read.promise; };
      ctx.dirState.selectedPaths = new Set();
      Object.assign(ctx, {
        beginDirectoryStartupIntent() {}, updateActiveSelection() {}, getPathFileName: path => path.split("/").pop(),
        readMarkdownFile: load, readTauriMarkdownFile: load, getLoadedStatus: () => "",
        isBinaryBuffer: () => false, detectLineEnding: () => "lf", getFileViewMode: () => "markdown",
      });
      for (const name of ["loadDirectoryEntry", "openDocumentTab", "getTauriFileHandle",
        "applyLoadedContent", "updateDocumentDirectoryMetadata"]) vm.runInContext(extractFunction(name), ctx);
      const opening = ctx.loadDirectoryEntry(entry);
      await started.promise;
      Object.assign(entry, entryFor("new.md"));
      const handle = isTauri ? ctx.getTauriFileHandle(entry.tauriPath) : entry.fileHandle;
      const live = ctx.addDocumentState({ name: entry.name, handle, text: "edited", unsaved: true });
      ctx.activateDocumentState(live.id);
      read.resolve({ text: "old", buffer: origBytes });
      assert.equal(await opening, live);
      assert.equal(documentStates.size, 1);
      assert.equal(ctx.source.value, "edited");
    }

    // The first backup can appear during a rename, or Save As can replace a previous one.
    for (const saveAs of [false, true]) {
      const { ctx, makeDoc, stores } = makeDraftHarness();
      const doc = makeDoc("doc-1", { unsaved: true });
      ctx.source.value = "first";
      if (saveAs) await ctx.flushDocumentDraft(doc);
      const matches = await ctx.collectStoredDraftMoveMatches({
        kind: "file", oldHandle: doc.handle, openDoc: { state: doc, sameRoot: false },
      });
      if (saveAs) {
        const handle = { name: "other.md", requestPermission: async () => "granted" };
        ctx.ensureWritableHandle = async () => ({ handle, existing: false });
        assert.equal(await ctx.runSave({ forcePick: true }), true);
        ctx.setDirtyState(true);
      }
      ctx.source.value = "second";
      await ctx.flushDocumentDraft(doc);
      const newHandle = { name: "renamed.md" };
      if (!saveAs) doc.handle = newHandle;
      await ctx.applyStoredDraftMoveMatches(matches, { newHandle, newName: newHandle.name });
      const saved = stores.get("drafts").get(ctx.getDraftRecordId(doc));
      assert.equal(saved.fileHandle, doc.handle);
      assert.equal(await saved.body.text(), "second");
    }
  }
}

// Persistent previous-folder restore banner (Browser permission prompt, intent invalidation,
// Desktop NOT_AUTHORIZED reselect, and Keep-work OFF independence).
{
  const makeFolderRestoreHarness = ({ isTauri = false, keepWork = true, storedHandle = null, tauriError = null } = {}) => {
    const notices = [];
    const removed = [];
    const shownDirs = [];
    const storedCalls = [];
    let openFolderCalls = 0;
    const ctx = vm.createContext({
      Promise, Error, Array, String,
      isTauri,
      supportsDirectoryAccess: true,
      dirState: { files: [] },
      t: (_g, k) => (k === "reopenLastFolder" ? "Open {name}" : k),
      setStatus: () => {},
      updateCardLayout: () => {},
      renderFileList: () => {},
      reportTauriListingWarning: () => {},
      getSortedDirectoryFiles: f => f,
      getPathBaseName: p => String(p).split(/[\\/]/).filter(Boolean).pop() || "",
      getFolderOpenErrorMessage: e => String(e),
      isTerminalDirectoryHandleError: e => !!(e && e.name === "NotFoundError"),
      isKeepWorkEnabled: () => keepWork,
      getLastDirectoryHandle: async () => storedHandle,
      storeLastDirectoryHandle: async h => { storedCalls.push(h); },
      collectDirectoryHandleFiles: async h => [{ name: "a.md", from: h.name }],
      collectTauriShallowFiles: async () => { if (tauriError) throw tauriError; return { files: [] }; },
      showDirectoryFiles: (files, name, handle, opts) => { shownDirs.push({ files, name, handle, opts }); },
      openFolder: async () => { openFolderCalls += 1; },
      showNotice: n => { notices.push(n); },
      removeNotice: k => { removed.push(k); },
    });
    vm.runInContext(`
      let directoryStartupGeneration = 0;
      let directoryStartupOwner = "initial";
      let lastSessionNoticeMode = "";
    `, ctx);
    for (const name of [
      "beginDirectoryStartupIntent", "isDirectoryStartupIntentCurrent",
      "isWorkspaceNotAuthorizedError", "showRestoreLastDirectoryNotice", "restoreLastDirectory",
    ]) {
      vm.runInContext(extractFunction(name), ctx);
    }
    return { ctx, notices, removed, shownDirs, storedCalls, getOpenFolderCalls: () => openFolderCalls };
  };

  // Browser: when permission is prompt, shows persistent banner; clicking requests read permission once and opens with revealFileList: true.
  {
    let permReqs = 0;
    const dirHandle = {
      kind: "directory", name: "notes",
      queryPermission: async () => "prompt",
      requestPermission: async () => { permReqs += 1; return "granted"; },
    };
    const h = makeFolderRestoreHarness({ isTauri: false, keepWork: false, storedHandle: dirHandle });
    await h.ctx.restoreLastDirectory();
    assert.equal(h.notices.length, 1, "shows banner even when Keep-work is OFF");
    assert.equal(h.notices[0].kind, "lastSession");
    assert.equal(h.notices[0].actions[0].label(), "Open notes");
    await h.notices[0].actions[0].run();
    assert.equal(permReqs, 1, "requests permission once");
    assert.equal(h.shownDirs.length, 1);
    assert.equal(h.shownDirs[0].opts?.revealFileList, true, "reveals file list on user click");
  }

  // Browser: if user opens another folder first, banner disappears and stale action does not overwrite.
  {
    const dirHandle = {
      kind: "directory", name: "old-notes",
      queryPermission: async () => "prompt",
      requestPermission: async () => "granted",
    };
    const h = makeFolderRestoreHarness({ isTauri: false, storedHandle: dirHandle });
    await h.ctx.restoreLastDirectory();
    assert.equal(h.notices.length, 1);
    h.ctx.beginDirectoryStartupIntent("open-folder");
    assert.ok(h.removed.includes("lastSession"), "opening another folder dismisses the banner");
    await h.notices[0].actions[0].run();
    assert.equal(h.shownDirs.length, 0, "stale banner click does not overwrite newly opened folder");
  }

  // Desktop: NOT_AUTHORIZED keeps remembered folder, shows Choose folder again button calling openFolder().
  {
    const h = makeFolderRestoreHarness({
      isTauri: true,
      storedHandle: "C:\\work\\notes",
      tauriError: new Error("NOT_AUTHORIZED: Path is outside the authorized workspace folders."),
    });
    await h.ctx.restoreLastDirectory();
    assert.equal(h.storedCalls.length, 0, "NOT_AUTHORIZED does not wipe remembered folder");
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].actions[0].label(), "reselectFolder");
    await h.notices[0].actions[0].run();
    assert.equal(h.getOpenFolderCalls(), 1, "clicking Choose folder again invokes openFolder()");
  }
}

// Reopen last session: tab order + active tab + cursor/scroll restore, partial permission buttons,
// missing files, Desktop exit freeze/unfreeze, mid-resume interruption, and Desktop/Browser rename sync.
{
  const makeSessionHarness = ({ isTauri = false, activeLockWindowIds = [] } = {}) => {
    const stores = new Map([["recent", new Map()], ["drafts", new Map()], ["sessions", new Map()]]);
    const notices = [];
    const removed = [];
    const openedCalls = [];
    const selectedTabs = [];
    const closedTabs = [];
    const shownDirs = [];
    let fakeNow = 1766664000000;
    const documentStates = new Map();
    const dirState = { handle: null, path: "", displayName: "", files: [] };
    const fakeDb = {
      objectStoreNames: { contains: name => stores.has(name) },
      createObjectStore: name => { if (!stores.has(name)) stores.set(name, new Map()); },
      transaction() {
        const tx = {
          objectStore(storeName) {
            const map = stores.get(storeName);
            return {
              getAll() { const r = {}; queueMicrotask(() => { r.result = Array.from(map.values()); r.onsuccess?.(); }); return r; },
              get(id) { const r = {}; queueMicrotask(() => { r.result = map.get(id); r.onsuccess?.(); }); return r; },
              put(val) { map.set(val.id, val); },
              delete(id) { map.delete(id); },
              clear() { map.clear(); },
            };
          },
        };
        queueMicrotask(() => tx.oncomplete?.());
        return tx;
      },
      close() {},
    };
    const ctx = vm.createContext({
      Promise, Error, Array, Map, Set, Object, Number, String, Math,
      Date: class FakeDate extends Date {
        constructor(...args) { super(...(args.length ? args : [fakeNow])); }
        static now() { return fakeNow; }
      },
      crypto: { getRandomValues: arr => { for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 7) & 0xff; return arr; } },
      navigator: {
        locks: {
          held: [],
          request(name, cb) { this.held.push({ name }); cb(); return new Promise(() => {}); },
          async query() {
            return { held: [...this.held, ...activeLockWindowIds.map(id => ({ name: `offline-md-editor-window:${id}` }))] };
          },
        },
      },
      indexedDB: { open() { const r = {}; queueMicrotask(() => { r.result = fakeDb; r.onsuccess?.(); }); return r; } },
      setTimeout, clearTimeout,
      isTauri,
      documentStates,
      dirState,
      activeDocumentId: "blank-0",
      source: { value: "", selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } },
      preview: { scrollTop: 0 },
      t: (_g, k) => k,
      setStatus: () => {},
      getPathBaseName: p => String(p).split(/[\\/]/).filter(Boolean).pop() || "",
      getPathFileName: p => String(p).split(/[\\/]/).filter(Boolean).pop() || "",
      isPathInsideDirectory: (p, d) => p === d || p.startsWith(`${d}/`),
      isSameBrowserHandle: async (a, b) => (a && b ? (typeof a.isSameEntry === "function" ? a.isSameEntry(b) : a === b) : false),
      getNestedFileHandle: async (dir, rel) => dir._nested?.get(rel) || null,
      normalizePathForCompare: p => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
      collectDirectoryHandleFiles: async h => [{ name: "a.md", from: h.name }],
      collectTauriShallowFiles: async () => ({ files: [] }),
      showDirectoryFiles: (files, name, handle, opts) => { shownDirs.push({ files, name, handle, opts }); },
      showNotice: n => { notices.push(n); },
      removeNotice: k => { removed.push(k); },
      getDocumentState: (id = ctx.activeDocumentId) => documentStates.get(id) || null,
      closeDocumentState: id => { closedTabs.push(id); const s = documentStates.get(id); if (s) s.closed = true; documentStates.delete(id); },
      selectDocumentTab: id => {
        selectedTabs.push(id);
        ctx.activeDocumentId = id;
        const s = documentStates.get(id);
        if (s) {
          ctx.source.value = s.text || "";
          ctx.source.selectionStart = s.selectionStart || 0;
          ctx.source.selectionEnd = s.selectionEnd || 0;
          ctx.source.scrollTop = s.sourceScrollTop || 0;
          ctx.preview.scrollTop = s.previewScrollTop || 0;
        }
        return true;
      },
      openStoredDocument: async (doc, opts) => {
        openedCalls.push({ doc, opts });
        if (doc._permNeeded && opts.requestPermission === false) {
          throw Object.assign(new Error("need permission"), { code: "PERMISSION_DENIED" });
        }
        if (doc._missing) {
          throw Object.assign(new Error("missing"), { code: "FILE_NOT_FOUND" });
        }
        if (doc._onOpen) await doc._onOpen();
        const id = `opened-${openedCalls.length}`;
        const state = {
          id, name: doc.fileName, handle: doc.fileHandle || { name: doc.fileName, tauriPath: doc.tauriPath || "" },
          text: doc._text || "0123456789abcdefghij", hasContent: true, unsaved: false, closed: false,
          selectionStart: 0, selectionEnd: 0, sourceScrollTop: 0, sourceScrollLeft: 0, previewScrollTop: 0,
        };
        documentStates.set(id, state);
        return state;
      },
    });
    vm.runInContext(`
      const RECOVERY_DB_NAME = "offline-md-editor-recovery";
      const RECOVERY_DB_VERSION = 1;
      const RECOVERY_SCHEMA_VERSION = 1;
      const RECOVERY_STORES = ["recent", "drafts", "sessions"];
      let recoveryDatabase;
      let recentClearGeneration = 0;
      let draftClearGeneration = 0;
      let directoryStartupGeneration = 0;
      let directoryStartupOwner = "initial";
      let lastSessionNoticeMode = "";
      let keepWorkEnabled = true;
      function isKeepWorkEnabled() { return keepWorkEnabled; }
      const DRAFT_LOCK_PREFIX = "offline-md-editor-window:";
      const SESSION_DEBOUNCE_MS = 1000;
      const SESSION_MAX_RECORDS = 3;
      let sessionClearGeneration = 0;
      let sessionStoreQueue = Promise.resolve();
      let sessionSaveTimer = null;
      let sessionHasRecord = false;
      let sessionRecordingFrozen = false;
      let resumingLastSession = false;
    `, ctx);
    for (const name of [
      "beginDirectoryStartupIntent", "isDirectoryStartupIntentCurrent",
      "idbResult", "recoveryDb", "recoveryTransaction", "buildStoredDocumentRecord",
      "recoveryStoreReadAll", "recoveryStoreGet", "recoveryStorePut", "recoveryStoreDelete", "clearRecoveryStores",
      "createWindowInstanceId", "acquireWindowRecoveryLock", "listActiveRecoveryWindowIds",
      "queueSessionStoreWork", "clearSessionSaveTimer", "resetSessionTracking",
      "captureCurrentSessionRecord", "scheduleSessionSave", "flushSessionSave",
      "freezeSessionForExit", "unfreezeSessionAfterCanceledExit",
      "collectStoredSessionMoveMatches", "applyStoredSessionMoveMatches",
      "loadLastSession", "formatLastSessionSummary", "applySessionDocumentPosition",
      "renderSessionFollowupNotice", "resumeLastSession", "renderLastSessionNotice", "checkStartupLastSession",
    ]) {
      vm.runInContext(extractFunction(name), ctx);
    }
    vm.runInContext("const windowInstanceId = createWindowInstanceId(); let windowLockHeld = false; acquireWindowRecoveryLock();", ctx);
    documentStates.set("blank-0", { id: "blank-0", name: "", handle: null, buffer: null, text: "", hasContent: false, unsaved: false, closed: false });
    return { ctx, stores, notices, removed, openedCalls, selectedTabs, closedTabs, shownDirs, documentStates, dirState };
  };

  // 1. Resume restores 3 tabs in exact order, activates yesterday's active tab, clamps cursor/scroll, and closes blank untitled tab.
  {
    const h = makeSessionHarness();
    const folderH = { kind: "directory", name: "club-notes", queryPermission: async () => "prompt", requestPermission: async () => "granted" };
    const session = {
      id: "old-win", windowId: "old-win", updatedAt: 1766660000000,
      folder: { isTauri: false, handle: folderH, name: "club-notes" },
      activeIndex: 1,
      documents: [
        { fileName: "a.md", fileHandle: { name: "a.md" }, selectionStart: 2, selectionEnd: 4, sourceScrollTop: 10, sourceScrollLeft: 0, previewScrollTop: 20, _text: "hello world" },
        { fileName: "b.md", fileHandle: { name: "b.md" }, selectionStart: 999, selectionEnd: 999, sourceScrollTop: 55, sourceScrollLeft: 0, previewScrollTop: 80, _text: "short" },
        { fileName: "c.md", fileHandle: { name: "c.md" }, selectionStart: 1, selectionEnd: 1, sourceScrollTop: 0, sourceScrollLeft: 0, previewScrollTop: 0, _text: "third" },
      ],
    };
    await h.ctx.recoveryStorePut("sessions", session);
    const loaded = await h.ctx.checkStartupLastSession();
    assert.ok(loaded, "loads dead window's session");
    assert.equal(h.notices[0].kind, "lastSession");
    await h.ctx.resumeLastSession(loaded);
    assert.equal(h.shownDirs.length, 1, "reopens folder once");
    assert.deepEqual(h.openedCalls.map(c => c.doc.fileName), ["a.md", "b.md", "c.md"], "opens tabs in original order");
    assert.ok(h.openedCalls.every(c => c.opts.beginIntent === false && c.opts.activate === false), "passes beginIntent:false and activate:false");
    assert.equal(h.documentStates.get(h.selectedTabs.at(-1)).name, "b.md", "activates yesterday's active tab");
    assert.equal(h.ctx.source.selectionStart, 5, "clamps cursor to shortened file length");
    assert.equal(h.ctx.source.scrollTop, 55, "restores source scroll position");
    assert.equal(h.ctx.preview.scrollTop, 80, "restores preview scroll position");
    assert.ok(h.closedTabs.includes("blank-0"), "closes untouched initial untitled tab");
  }

  // 2. Partial permission leaves remaining docs as per-file buttons and lists missing files.
  {
    const h = makeSessionHarness();
    const docPerm = { fileName: "locked.md", fileHandle: { name: "locked.md" }, _permNeeded: true };
    const session = {
      id: "old-win-2", windowId: "old-win-2", updatedAt: 1766660000000,
      folder: null, activeIndex: 0,
      documents: [
        { fileName: "ok.md", fileHandle: { name: "ok.md" } },
        docPerm,
        { fileName: "gone.md", fileHandle: { name: "gone.md" }, _missing: true },
      ],
    };
    const res = await h.ctx.resumeLastSession(session);
    assert.equal(res.opened.length, 1);
    assert.equal(res.needsPermission.length, 1);
    assert.equal(res.missing.length, 1);
    const follow = h.notices.at(-1);
    assert.equal(follow.kind, "lastSession");
    assert.equal(follow.actions.length, 1, "leaves 1 button for the doc needing permission");
    assert.equal(follow.text(), "sessionMissingFiles", "mentions missing file name");
    // Clicking the button opens the remaining doc with requestPermission:true.
    await follow.actions[0].run();
    assert.equal(h.openedCalls.at(-1).opts.requestPermission, true);
  }

  // 3. Desktop exit freeze preserves tabs even as confirmAllUnsavedDocumentsForExit closes them one by one.
  {
    const h = makeSessionHarness({ isTauri: true });
    h.documentStates.set("d1", {
      id: "d1", closed: false, name: "one.md", handle: { name: "one.md", tauriPath: "C:\\work\\one.md" },
      directoryRootHandle: "C:\\work", directoryRootPath: "C:\\work", directoryRootName: "work", directoryEntryPath: "one.md",
    });
    h.documentStates.set("d2", {
      id: "d2", closed: false, name: "two.md", handle: { name: "two.md", tauriPath: "C:\\work\\two.md" },
      directoryRootHandle: "C:\\work", directoryRootPath: "C:\\work", directoryRootName: "work", directoryEntryPath: "two.md",
    });
    h.ctx.activeDocumentId = "d2";
    await h.ctx.freezeSessionForExit();
    // Simulate closing all tabs during exit confirmation.
    h.documentStates.clear();
    await h.ctx.flushSessionSave(); // must be ignored while frozen!
    const stored = Array.from(h.stores.get("sessions").values())[0];
    assert.deepEqual(Array.from(stored.documents, d => d.fileName), ["one.md", "two.md"], "frozen session retains tabs closed during Desktop exit");
    assert.equal(stored.activeIndex, 1);
  }

  // 4. Opening another folder mid-resume aborts opening remaining tabs.
  {
    const h = makeSessionHarness();
    const session = {
      id: "old-win-3", windowId: "old-win-3", updatedAt: 1766660000000,
      folder: null, activeIndex: 0,
      documents: [
        { fileName: "first.md", fileHandle: { name: "first.md" }, _onOpen: async () => { h.ctx.beginDirectoryStartupIntent("open-folder"); } },
        { fileName: "second.md", fileHandle: { name: "second.md" } },
      ],
    };
    await h.ctx.resumeLastSession(session);
    assert.deepEqual(h.openedCalls.map(c => c.doc.fileName), ["first.md"], "stops restoring remaining tabs when user opens another folder mid-resume");
  }

  // 5. Desktop and Browser rename updates stored sessions so reopening uses the new name/path/handle.
  {
    const dt = makeSessionHarness({ isTauri: true });
    dt.dirState.handle = "C:\\work";
    await dt.ctx.recoveryStorePut("sessions", {
      id: "prev-dt", windowId: "prev-dt", updatedAt: 1766660000000,
      folder: { isTauri: true, path: "C:\\work", name: "work" }, activeIndex: 0,
      documents: [{ fileName: "old.md", fileHandle: null, tauriPath: "C:\\work\\old.md", rootHandle: "C:\\work", rootPath: "C:\\work", rootName: "work", entryPath: "old.md" }],
    });
    await dt.ctx.applyStoredSessionMoveMatches(
      { isTauri: true, kind: "file", oldTauriPath: "C:\\work\\old.md", oldDisplayPath: "old.md" },
      { newTauriPath: "C:\\work\\new.md", newDisplayPath: "new.md", newName: "new.md" }
    );
    const dtSess = dt.stores.get("sessions").get("prev-dt");
    assert.equal(dtSess.documents[0].fileName, "new.md");
    assert.equal(dtSess.documents[0].tauriPath, "C:\\work\\new.md");

    const br = makeSessionHarness({ isTauri: false });
    const rootH = { kind: "directory", name: "work", isSameEntry: async o => o === rootH };
    const oldH = { kind: "file", name: "old.md", isSameEntry: async o => o === oldH };
    const newH = { kind: "file", name: "new.md", isSameEntry: async o => o === newH };
    br.dirState.handle = rootH;
    await br.ctx.recoveryStorePut("sessions", {
      id: "prev-br", windowId: "prev-br", updatedAt: 1766660000000,
      folder: { isTauri: false, handle: rootH, name: "work" }, activeIndex: 0,
      documents: [{ fileName: "old.md", fileHandle: oldH, tauriPath: "", rootHandle: rootH, rootPath: "", rootName: "work", entryPath: "old.md" }],
    });
    const m = await br.ctx.collectStoredSessionMoveMatches({ kind: "file", oldHandle: oldH, oldDisplayPath: "old.md" });
    await br.ctx.applyStoredSessionMoveMatches(m, { newHandle: newH, newDisplayPath: "new.md", newName: "new.md" });
    const brSess = br.stores.get("sessions").get("prev-br");
    assert.strictEqual(brSess.documents[0].fileHandle, newH);
    assert.equal(brSess.documents[0].fileName, "new.md");

    // 5b. Shifted array index between collect and apply still updates the matching document, not an unrelated neighbor.
    const otherH = { kind: "file", name: "other.md", isSameEntry: async o => o === otherH };
    const old2H = { kind: "file", name: "old2.md", isSameEntry: async o => o === old2H };
    const new2H = { kind: "file", name: "new2.md", isSameEntry: async o => o === new2H };
    await br.ctx.recoveryStorePut("sessions", {
      id: "shift-br", windowId: "shift-br", updatedAt: 1766660000000,
      folder: { isTauri: false, handle: rootH, name: "work" }, activeIndex: 0,
      documents: [
        { fileName: "other.md", fileHandle: otherH, tauriPath: "", rootHandle: rootH, rootPath: "", rootName: "work", entryPath: "other.md" },
        { fileName: "old2.md", fileHandle: old2H, tauriPath: "", rootHandle: rootH, rootPath: "", rootName: "work", entryPath: "old2.md" },
      ],
    });
    const mShift = await br.ctx.collectStoredSessionMoveMatches({ kind: "file", oldHandle: old2H, oldDisplayPath: "old2.md" });
    // Simulate closing "other.md" while move was in flight (old2.md shifts from index 1 to index 0).
    await br.ctx.recoveryStorePut("sessions", {
      id: "shift-br", windowId: "shift-br", updatedAt: 1766660001000,
      folder: { isTauri: false, handle: rootH, name: "work" }, activeIndex: 0,
      documents: [
        { fileName: "old2.md", fileHandle: old2H, tauriPath: "", rootHandle: rootH, rootPath: "", rootName: "work", entryPath: "old2.md" },
      ],
    });
    await br.ctx.applyStoredSessionMoveMatches(mShift, { newHandle: new2H, newDisplayPath: "new2.md", newName: "new2.md" });
    const shifted = br.stores.get("sessions").get("shift-br");
    assert.strictEqual(shifted.documents[0].fileHandle, new2H, "matches shifted document by handle instead of stale index");
    assert.equal(shifted.documents[0].fileName, "new2.md");
  }

  // 6. Regression checks from recovery & session hardening.
  {
    // 6a. activateDocumentState does not overwrite mutated active document state with stale DOM.
    assert.match(
      extractFunction("activateDocumentState"),
      /if \(activeDocumentId !== documentId\) captureActiveDocumentState\(\);/,
      "activateDocumentState skips captureActiveDocumentState when re-activating the already-active document"
    );

    // 6b. Desktop NOT_AUTHORIZED during session resume offers reselectFolder and does not mark files missing.
    const dt = makeSessionHarness({ isTauri: true });
    dt.ctx.isWorkspaceNotAuthorizedError = (err) => !!err && /NOT_AUTHORIZED:/.test(String(err.message || err));
    let openedFolderPicker = 0;
    dt.ctx.openFolder = async () => { openedFolderPicker += 1; };
    dt.ctx.collectTauriShallowFiles = async () => { throw new Error("NOT_AUTHORIZED: workspace root not authorized"); };
    dt.ctx.openStoredDocument = async () => { throw new Error("NOT_AUTHORIZED: workspace root not authorized"); };
    const dtRes = await dt.ctx.resumeLastSession({
      id: "dt-unauth", windowId: "dt-unauth", updatedAt: 1766660000000,
      folder: { isTauri: true, path: "C:\\work", name: "work" }, activeIndex: 0,
      documents: [{ fileName: "a.md", tauriPath: "C:\\work\\a.md" }],
    });
    assert.equal(dtRes.missing.length, 0, "unauthorized Desktop files are not reported as missing");
    assert.equal(dtRes.desktopUnauthorized, true);
    const dtNotice = dt.notices.at(-1);
    assert.equal(dtNotice.title(), "folderRestorePermission");
    assert.equal(dtNotice.actions[0].label(), "reselectFolder");
    dtNotice.actions[0].run();
    assert.equal(openedFolderPicker, 1);

    // 6f. Double-clicking follow-up [Open] button does not invoke openStoredDocument concurrently.
    const dbl = makeSessionHarness();
    let openCalls = 0;
    let releaseOpen;
    const origOpen = dbl.ctx.openStoredDocument;
    dbl.ctx.openStoredDocument = async (doc, opts) => {
      if (opts.requestPermission) {
        openCalls += 1;
        await new Promise(r => { releaseOpen = r; });
        return { id: "opened-1", name: doc.fileName, text: "hi" };
      }
      return origOpen(doc, opts);
    };
    const docPerm = { fileName: "locked.md", fileHandle: { name: "locked.md" }, _permNeeded: true };
    await dbl.ctx.resumeLastSession({
      id: "dbl-win", windowId: "dbl-win", updatedAt: 1766660000000,
      folder: null, activeIndex: 0, documents: [docPerm],
    });
    const btn = dbl.notices.at(-1).actions[0];
    const p1 = btn.run();
    const p2 = btn.run();
    releaseOpen();
    await Promise.all([p1, p2]);
    assert.equal(openCalls, 1, "re-entrancy guard prevents duplicate open on double-click");
  }
}

console.log("OK browser file operation contracts");
