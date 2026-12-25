import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const htmlPath = new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url);
const html = fs.readFileSync(htmlPath, "utf8");

function extractFunction(name) {
  const signature = new RegExp(`function\\s+${name}\\s*\\(`);
  const match = signature.exec(html);
  assert.ok(match, `source function not found: ${name}`);
  const bodyMarker = html.indexOf(") {", match.index + match[0].length);
  const bodyStart = bodyMarker < 0 ? -1 : bodyMarker + 2;
  assert.notEqual(bodyStart, -1, `source function has no body: ${name}`);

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
      if (ch === "\\") {
        index += 1;
      } else if (ch === quote) {
        state = "code";
      }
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
    if (ch === "'" || ch === '"') {
      state = "quote";
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return html.slice(match.index, index + 1);
    }
  }
  assert.fail(`source function has unbalanced braces: ${name}`);
}

// Same brace-balancing walk as extractFunction, but anchored on a literal
// prefix ending at the arrow function's opening "{" (event listeners are
// anonymous, so they cannot be located via the `function NAME(` signature).
function extractArrowFunctionBody(anchor) {
  const anchorIndex = html.indexOf(anchor);
  assert.ok(anchorIndex >= 0, `event handler anchor not found: ${anchor}`);
  const braceIndex = anchorIndex + anchor.length - 1;
  assert.equal(html[braceIndex], "{", `event handler anchor does not end at an opening brace: ${anchor}`);

  let depth = 0;
  let state = "code";
  let quote = "";
  for (let index = braceIndex; index < html.length; index += 1) {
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
      if (ch === "\\") {
        index += 1;
      } else if (ch === quote) {
        state = "code";
      }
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
      if (depth === 0) return html.slice(braceIndex, index + 1);
    }
  }
  assert.fail(`event handler has unbalanced braces: ${anchor}`);
}

function makeDeferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

const pendingTimers = new Map();
let nextTimerId = 0;
const fakeSetTimeout = (callback) => {
  const id = ++nextTimerId;
  pendingTimers.set(id, callback);
  return id;
};
const fakeClearTimeout = (id) => pendingTimers.delete(id);
const flushTimers = () => {
  for (const [id, callback] of [...pendingTimers]) {
    pendingTimers.delete(id);
    callback();
  }
};

const classes = new Set();
// `.source-scroll-shell` carries the IME state class. The composition handlers toggle it so the
// textarea stops being transparent while a preedit is on screen, so the stub has to exist here or
// those handlers throw before any of the assertions below can run.
const shellClasses = new Set();
const counters = {
  dirty: 0,
  metrics: 0,
  find: 0,
  mirror: 0,
  render: 0,
  layout: 0,
  persistedCards: 0,
  persistedOutline: 0,
};
const source = {
  value: "before",
  selectionStart: 0,
  selectionEnd: 0,
  setRangeText(value, start, end) {
    this.value = this.value.slice(0, start) + value + this.value.slice(end);
  },
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  },
};
const context = {
  console,
  source,
  sourceIsComposing: false,
  sourceCompositionChanged: false,
  sourceCompositionFlushText: null,
  sourceProgrammaticChange: false,
  sourceTabLeavesEditor: false,
  activeDocumentId: "document-a",
  STORAGE_OUTLINE_VISIBLE_KEY: "outline",
  fileState: {
    readOnly: false,
    hasContent: true,
    handle: { name: "fixture.md" },
    encoding: "utf-8",
    buffer: new ArrayBuffer(0),
    bom: false,
    lineEnding: "lf",
    unsaved: false,
    previewAutoCollapsed: false,
    text: "before",
    renderGeneration: 0,
    undoStack: [],
    redoStack: [],
    compositionSnapshot: null,
    closed: false,
  },
  encodingSelect: { disabled: false },
  bomCheckbox: { disabled: false, checked: false },
  lineEndingSelect: { disabled: false, value: "lf" },
  editorPanel: { classList: { contains: () => false } },
  fileStatusBar: { style: {} },
  sourceScrollShell: {
    classList: {
      add: (name) => shellClasses.add(name),
      remove: (name) => shellClasses.delete(name),
      contains: (name) => shellClasses.has(name),
      toggle(name, force) {
        const enabled = force === undefined ? !shellClasses.has(name) : !!force;
        if (enabled) shellClasses.add(name);
        else shellClasses.delete(name);
        return enabled;
      },
    },
    style: { setProperty: () => {} },
  },
  document: {
    body: {
      classList: {
        contains: (name) => classes.has(name),
        toggle(name, force) {
          const enabled = force === undefined ? !classes.has(name) : !!force;
          if (enabled) classes.add(name);
          else classes.delete(name);
          return enabled;
        },
      },
    },
  },
  window: { setTimeout: fakeSetTimeout },
  setTimeout: fakeSetTimeout,
  clearTimeout: fakeClearTimeout,
  renderDebounceTimer: null,
  deferredMetricsTimer: null,
  RENDER_DEBOUNCE_MS: 150,
  DEFERRED_METRICS_DEBOUNCE_MS: 150,
  lastPreviewRenderMs: 0,
  findState: { matches: [], currentIndex: -1, error: "", capped: false, pending: false },
  sourceFindHighlight: { textContent: "" },
  setStatus: () => {},
  t: (_group, key) => key,
  setEncodingSelectValue: () => {},
  updateFileStatusBarVisibility: () => {},
  setReadOnlyMode: () => {},
  setAppDocumentTitle: () => {},
  renderSaveState: () => { counters.saveState = (counters.saveState || 0) + 1; },
  scheduleDocumentDraftSave: () => { counters.draft = (counters.draft || 0) + 1; },
  setDirtyState(isDirty) {
    context.fileState.unsaved = isDirty;
    counters.dirty += 1;
  },
  updateEditorMetrics: () => { counters.metrics += 1; },
  updateEditorMetricsImmediate: () => { counters.immediateMetrics = (counters.immediateMetrics || 0) + 1; },
  updateByteCountStatus: () => {},
  updateTextMetrics: () => {},
  scheduleOutlineRefresh: () => {},
  updateEofMarker: () => {},
  updateScrollSyncAnchors: () => {},
  isFindBarOpen: () => true,
  refreshFindMatches: () => { counters.find += 1; },
  scheduleMirroredSelectionUpdate: () => { counters.mirror += 1; },
  renderContent: () => { counters.render += 1; },
  getDocumentState(documentId = context.activeDocumentId) {
    return documentId === context.activeDocumentId ? context.fileState : null;
  },
  cardVisibility: { fileList: true, source: true, preview: true },
  dirState: { path: "", files: [] },
  hasDirectoryContent: () => false,
  saveCardVisibility: () => { counters.persistedCards += 1; },
  updateCardLayout: () => { counters.layout += 1; },
  outlineVisible: true,
  outlinePanel: { classList: { toggle: () => {} } },
  outlineToggleBtn: { setAttribute: () => {}, classList: { toggle: () => {} } },
  safeLocalStorageSet: () => { counters.persistedOutline += 1; },
  renderOutline: () => {},
};

for (const name of [
  "updateEncodingControls",
  "prepareSourceChange",
  "getAdaptivePreviewDebounceMs",
  "scheduleSourceRender",
  "scheduleDeferredEditorMetrics",
  "runSourceChangePipeline",
  "pushDocumentUndoSnapshot",
  "applySourceTextChange",
  "applySourceRangeChange",
  "getLineStart",
  "parseListMarker",
  "findListItemAbove",
  "getSourceIndentUnit",
  "getSourceTabEdit",
  "handleSourceTabKey",
  "handleSourceCompositionStart",
  "handleSourceCompositionEnd",
  "handleSourceInput",
  "restoreDocumentHistorySnapshot",
  "stepSourceHistory",
  "handleSourceHistoryKey",
  "handleSourceBeforeInput",
  "setCardVisibility",
  "setOutlineVisible",
]) {
  const code = extractFunction(name);
  vm.runInNewContext(`${code}\nthis[${JSON.stringify(name)}] = ${name};`, context);
}

context.fileState.unsaved = false;
context.applySourceTextChange("after", 1, 6);
assert.equal(context.source.value, "after", "programmatic replacement updates source text");
assert.equal(counters.dirty, 1, "programmatic replacement marks the document dirty");
assert.equal(counters.immediateMetrics, 1, "programmatic replacement runs immediate editor metrics");
assert.equal(counters.find, 0, "find refresh waits for the 150ms deferred timer");
assert.equal(counters.mirror, 1, "programmatic replacement refreshes selection mirror");
assert.equal(counters.saveState, 1, "pipeline refreshes save-state bar on edit");
assert.equal(counters.draft, 1, "pipeline schedules draft backup on edit");
flushTimers();
assert.equal(counters.find, 1, "programmatic replacement refreshes find state once after debounce");
assert.equal(counters.render, 1, "programmatic replacement schedules preview rendering");

// Subsequent edit while already unsaved skips redundant setDirtyState but keeps draft/saveState hooks running.
context.applySourceTextChange("after2", 1, 6);
assert.equal(counters.dirty, 1, "subsequent edit does not re-trigger setDirtyState while already dirty");
assert.equal(counters.saveState, 2, "subsequent edit still refreshes save-state bar");
assert.equal(counters.draft, 2, "subsequent edit still refreshes draft backup timer");
flushTimers();

Object.assign(counters, { dirty: 0, metrics: 0, immediateMetrics: 0, find: 0, mirror: 0, render: 0, saveState: 0, draft: 0 });
context.fileState.unsaved = false;
context.source.value = "日本";
context.handleSourceCompositionStart();
// The syntax-highlight overlay paints the text and `#source` is transparent underneath it, but the
// IME preedit is painted into `#source`. `is-composing` is what restores its colour, so losing this
// class makes the conversion string invisible while it is being typed.
assert.ok(shellClasses.has("is-composing"), "composition start marks the shell as composing");
context.handleSourceInput({ isComposing: true });
assert.equal(counters.dirty, 1, "IME input marks dirty immediately");
assert.equal(counters.immediateMetrics, 0, "IME input defers immediate metrics while composing");
assert.equal(counters.draft, 1, "IME input schedules draft backup immediately");
context.handleSourceCompositionEnd();
assert.ok(!shellClasses.has("is-composing"), "composition end clears the composing marker");
assert.equal(counters.immediateMetrics, 1, "IME composition end flushes immediate metrics once");
context.handleSourceInput({ isComposing: false });
assert.equal(counters.immediateMetrics, 1, "duplicate post-composition input is coalesced");
flushTimers();
assert.equal(counters.find, 1, "IME composition refreshes find once after debounce");
assert.equal(counters.render, 1, "IME composition schedules one preview render");

context.source.value = "first";
context.source.selectionStart = 5;
context.source.selectionEnd = 5;
context.fileState.undoStack = [];
context.fileState.redoStack = [];
let emptyUndoPrevented = false;
context.handleSourceBeforeInput({ inputType: "historyUndo", preventDefault: () => { emptyUndoPrevented = true; } });
assert.equal(emptyUndoPrevented, true, "empty document history still prevents the shared textarea undo");
assert.equal(context.source.value, "first", "empty document history leaves the source text unchanged");

context.fileState.undoStack = [{ text: "before", selectionStart: 0, selectionEnd: 0 }];
context.fileState.redoStack = [];
let undoPrevented = false;
context.handleSourceBeforeInput({ inputType: "historyUndo", preventDefault: () => { undoPrevented = true; } });
assert.equal(undoPrevented, true, "document history intercepts native undo after document switches");
assert.equal(context.source.value, "before", "undo restores only the active document snapshot");
assert.equal(context.fileState.redoStack[0].text, "first", "undo keeps an active-document redo snapshot");

const historyKey = (key, shiftKey = false) => context.handleSourceHistoryKey({
  ctrlKey: true, key, shiftKey, preventDefault() {},
});
historyKey("z", true);
assert.equal(context.source.value, "first", "the source redo shortcut uses the active document stack");
historyKey("z");
assert.equal(context.source.value, "before", "one shortcut can undo a programmatic edit without a native history event");

// Tab indents the text instead of leaving it. "|" marks the caret, or both ends of the selection.
function pressTab(marked, { shift = false, name = "note.md", readOnly = false, event = {} } = {}) {
  const [before, ...rest] = marked.split("|");
  const selected = rest.length > 1 ? rest[0] : "";
  context.source.value = before + selected + rest.at(-1);
  context.source.setSelectionRange(before.length, before.length + selected.length);
  Object.assign(context.fileState, { name, readOnly, undoStack: [], redoStack: [] });
  let prevented = false;
  context.handleSourceTabKey({ key: "Tab", shiftKey: shift, preventDefault() { prevented = true; }, ...event });
  context.fileState.readOnly = false;
  return { prevented, text: showSelection() };
}
function showSelection() {
  const { value, selectionStart, selectionEnd } = context.source;
  return selectionStart === selectionEnd
    ? value.slice(0, selectionStart) + "|" + value.slice(selectionStart)
    : value.slice(0, selectionStart) + "|" + value.slice(selectionStart, selectionEnd) + "|" + value.slice(selectionEnd);
}
for (const [title, before, after, name] of [
  ["a bullet", "- 日程|", "  - 日程|"],
  ["an empty bullet", "- 会場\n- |", "- 会場\n  - |"],
  ["a task", "- [ ] 手紙|", "  - [ ] 手紙|"],
  ["a caret at the head of the line", "|- 日程", "  |- 日程"],
  ["a number", "1. 駐車場\n2. ごみ|", "1. 駐車場\n   2. ごみ|"],
  ["a wide number", "10. 駐車場\n- ごみ|", "10. 駐車場\n    - ごみ|"],
  ["a bullet below a number", "1. 駐車場\n\n- 案内板|", "1. 駐車場\n\n   - 案内板|"],
  ["a bullet below a nested one", "1. a\n   - b\n   - c|", "1. a\n   - b\n     - c|"],
  ["a bullet of the next list", "1. a\n\n本文\n\n- b|", "1. a\n\n本文\n\n  - b|"],
  ["a number after a bullet that is not nested", "1. a\n  - b\n2. c|", "1. a\n  - b\n   2. c|"],
  ["three selected lines", "|- a\n- b\n- c|", "|  - a\n  - b\n  - c|"],
  ["selected lines below a number", "1. a\n2. |b\n   - c\n3. d|", "1. a\n   2. |b\n      - c\n   3. d|"],
  ["a selection that ends at the head of a line", "|- a\n- b\n|- c", "|  - a\n  - b\n|- c"],
  ["empty lines in between", "|a\n\nb|\n", "|  a\n\n  b|\n"],
  ["a list in a file indented with tabs", "- a\n\t- b\n- c|", "- a\n\t- b\n\t- c|", "tabs.md"],
]) {
  const tabbed = pressTab(before, { name });
  assert.deepEqual(tabbed, { prevented: true, text: after }, "Tab: " + title);
  assert.equal(context.fileState.undoStack.length, 1, "one step to undo: " + title);
  assert.deepEqual(pressTab(after, { name, shift: true }), { prevented: true, text: before }, "Shift+Tab: " + title);
}
for (const [title, before, after, name] of [
  ["text", "本|文", "本  |文"],
  ["text in a file indented with tabs", "\ta\nb|", "\ta\nb\t|"],
  ["a cell", "- 5|\tb", "- 5\t|\tb", "budget.tsv"],
]) assert.deepEqual(pressTab(before, { name }), { prevented: true, text: after }, "Tab in " + title);
assert.equal(pressTab("本|文|です").text, "  本|文|です", "Tab does not replace a selected word");
for (const [title, before, after] of [
  ["one level of text", "    本文|", "  本文|"],
  ["a single space", " 本文|", "本文|"],
  ["a tab", "\t本文|", "本文|"],
  ["a caret inside the indent", "本文\n | 本文", "本文\n|本文"],
  ["nothing to take back", "本文|", "本文|"],
]) assert.deepEqual(pressTab(before, { shift: true }), { prevented: true, text: after }, "Shift+Tab: " + title);
assert.equal(context.fileState.undoStack.length, 0, "a key press that changes nothing leaves nothing to undo");
assert.equal(pressTab("\ta\tb|", { shift: true, name: "budget.tsv" }).text, "a\tb|", "Shift+Tab in a .tsv takes one tab back");

pressTab("- 日程|");
historyKey("z");
assert.equal(showSelection(), "- 日程|", "undo takes the indent back");
historyKey("y");
assert.equal(showSelection(), "  - 日程|", "redo puts it back in");

const untouched = { prevented: false, text: "- 日程|" };
assert.deepEqual(pressTab("- 日程|", { readOnly: true }), untouched, "Tab is left alone in a read-only document");
for (const event of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
  assert.deepEqual(pressTab("- 日程|", { event }), untouched, "Tab is left alone with " + Object.keys(event)[0]);
}
context.sourceIsComposing = true;
assert.deepEqual(pressTab("- 日程|"), untouched, "Tab is left alone while text is being converted");
context.sourceIsComposing = false;

const pressKey = (key, more = {}) => context.handleSourceTabKey({ key, preventDefault() { assert.fail(key + " is taken"); }, ...more });
pressKey("Escape");
assert.deepEqual(pressTab("- 日程|"), untouched, "Tab after Esc moves to the next control");
pressKey("Shift", { shiftKey: true });
assert.deepEqual(pressTab("- 日程|", { shift: true }), untouched, "Shift+Tab after Esc moves to the previous control");
pressKey("a");
assert.equal(pressTab("- 日程|").prevented, true, "any other key makes Tab indent again");
pressKey("Escape", { isComposing: true });
assert.equal(pressTab("- 日程|").prevented, true, "Esc that cancels a conversion does not make Tab leave the text");
pressKey("Escape");
pressKey("Process", { keyCode: 229 });
assert.equal(pressTab("- 日程|").prevented, true, "starting a conversion makes Tab indent again");
assert.match(html, /source\.addEventListener\("keydown", handleSourceTabKey\);/);
for (const type of ["pointerdown", "blur"]) {
  assert.ok(html.includes(`source.addEventListener("${type}", () => { sourceTabLeavesEditor = false; });`), type + " makes Tab indent again");
}
assert.match(html, /<textarea id="source"[^>]* aria-describedby="sourceTabHelp"/, "a screen reader says how to leave the text");
assert.ok(html.includes('document.getElementById("sourceTabHelp").textContent = t("ui", "sourceTabHelp");'), "in the chosen language");

// Seeded as composing: switching tabs mid-conversion must clear the marker, otherwise the next
// document keeps the overlay hidden and the textarea opaque.
const switchShellClasses = new Set(["is-composing"]);
const switchContext = {
  Map,
  sourceScrollShell: {
    classList: {
      add: (name) => switchShellClasses.add(name),
      remove: (name) => switchShellClasses.delete(name),
      contains: (name) => switchShellClasses.has(name),
    },
  },
  source: {
    value: "A edited",
    selectionStart: 2,
    selectionEnd: 2,
    scrollTop: 12,
    scrollLeft: 3,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
  },
  preview: { scrollTop: 8 },
  encodingSelect: { disabled: true },
  bomCheckbox: { checked: false, disabled: true },
  lineEndingSelect: { value: "lf", disabled: true },
  clearTimeout: () => {},
  disposeRegexFindWorker: () => {},
  findState: { matches: [], currentIndex: -1, error: "", capped: false, pending: false },
  isFindBarOpen: () => false,
  refreshFindMatches: () => {},
  setEncodingSelectValue: () => {},
  setReadOnlyMode: () => {},
  updateCardLayout: () => {},
  updateEditorMetrics: () => {},
  renderContent: () => {},
  setDirtyState: () => {},
  setAppDocumentTitle: () => {},
};
vm.runInNewContext(`
  ${extractFunction("createDocumentState")}
  const documentStates = new Map();
  let activeDocumentId = "document-a";
  let renderDebounceTimer = null;
  let deferredMetricsTimer = 999;
  let findGeneration = 0;
  let regexFindRequestId = 0;
  let sourceIsComposing = false;
  let sourceCompositionChanged = false;
  let sourceCompositionFlushText = null;
  documentStates.set("document-a", createDocumentState("document-a", { text: "A" }));
  documentStates.set("document-b", createDocumentState("document-b", { hasContent: true, text: "B edited", selectionStart: 1, selectionEnd: 1 }));
  ${extractFunction("getDocumentState")}
  ${extractFunction("updateEncodingControls")}
  ${extractFunction("captureActiveDocumentState")}
  ${extractFunction("activateDocumentState")}
  this.documents = documentStates;
  this.activateDocumentState = activateDocumentState;
  this.activeId = () => activeDocumentId;
`, switchContext);
switchContext.bomCheckbox.checked = true;
switchContext.lineEndingSelect.value = "crlf";
assert.equal(switchContext.activateDocumentState("document-b"), true, "B can be activated without replacing A");
function assertEncodingControls(harness, disabled, message) {
  for (const name of ["encodingSelect", "bomCheckbox", "lineEndingSelect"]) {
    assert.equal(harness[name].disabled, disabled, `${name}: ${message}`);
  }
}
assertEncodingControls(switchContext, false, "activating a loaded document enables its format controls");
assert.equal(switchContext.documents.get("document-a").bom, true, "background saves keep A's chosen BOM");
assert.equal(switchContext.documents.get("document-a").lineEnding, "crlf", "background saves keep A's chosen line ending");
assert.equal(switchContext.bomCheckbox.checked, false, "B keeps its own BOM setting");
assert.equal(switchContext.lineEndingSelect.value, "lf", "B keeps its own line ending");
assert.ok(!switchShellClasses.has("is-composing"), "switching documents clears the composing marker");
assert.equal(switchContext.documents.get("document-a").text, "A edited", "switching captures A's edited text");
assert.equal(switchContext.source.value, "B edited", "switching restores B's edited text");
switchContext.source.value = "B newer";
assert.equal(switchContext.activateDocumentState("document-a"), true, "A can be reactivated");
assertEncodingControls(switchContext, true, "the empty tab keeps its format controls disabled");
assert.equal(switchContext.documents.get("document-b").text, "B newer", "switching back captures B's edited text");
assert.equal(switchContext.source.value, "A edited", "switching back restores A's text");
assert.equal(switchContext.bomCheckbox.checked, true, "switching back restores A's chosen BOM");
assert.equal(switchContext.lineEndingSelect.value, "crlf", "switching back restores A's chosen line ending");

classes.clear();
context.cardVisibility = { fileList: true, source: true, preview: true };
context.setCardVisibility("preview", false);
assert.equal(counters.persistedCards, 1, "normal card changes persist");
classes.add("zen-mode");
context.setCardVisibility("preview", true);
assert.equal(counters.persistedCards, 1, "Zen card changes do not persist");

context.setOutlineVisible(false, { persist: false });
assert.equal(counters.persistedOutline, 0, "Zen outline changes can be non-persistent");
context.setOutlineVisible(true);
assert.equal(counters.persistedOutline, 1, "normal outline changes persist");

// BUG-TABS-ASYNC-TOGGLE-001: modeToggle の change ハンドラは、確認ダイアログ待ちの間に
// document tab が切り替わっても、切り替わった後の文書へ読み取り専用状態を適用しては
// ならない。ハンドラ本体を HTML からそのまま抽出して実行し、回帰させないことを確認する。
{
  function buildToggleHarness(startUnsaved) {
    const docs = new Map([
      ["document-a", { id: "document-a", unsaved: startUnsaved, readOnly: false, handle: null, hasContent: true }],
      ["document-b", { id: "document-b", unsaved: false, readOnly: false, handle: null, hasContent: true }],
    ]);
    const harness = {
      activeDocumentId: "document-a",
      modeToggle: { checked: false },
      supportsFsAccess: true,
      t: (_group, key) => key,
      setStatus: () => {},
      updateModeToggleLabels: () => {},
      setDirtyState: () => {},
      updateEditorMetrics: () => {},
    };
    harness.getDocumentState = (id = harness.activeDocumentId) => docs.get(id) || null;
    harness.fileState = new Proxy({}, {
      get(_t, prop) {
        const state = docs.get(harness.activeDocumentId);
        return state ? state[prop] : undefined;
      },
      set(_t, prop, value) {
        const state = docs.get(harness.activeDocumentId);
        if (!state) return false;
        state[prop] = value;
        return true;
      },
    });
    harness.setReadOnlyModeCalls = [];
    harness.setReadOnlyMode = (enabled) => {
      harness.setReadOnlyModeCalls.push({ documentId: harness.activeDocumentId, enabled: !!enabled });
      harness.fileState.readOnly = !!enabled;
    };
    const deferred = makeDeferred();
    harness.openConfirmDialog = () => deferred.promise;
    harness.resolveConfirm = deferred.resolve;
    vm.runInNewContext(`
      async function runModeToggle() ${extractArrowFunctionBody('modeToggle.addEventListener("change", async () => {')}
      this.runModeToggle = runModeToggle;
    `, harness);
    harness.docs = docs;
    return harness;
  }

  const drifted = buildToggleHarness(true);
  const pendingDrift = drifted.runModeToggle();
  drifted.activeDocumentId = "document-b";
  drifted.resolveConfirm(true);
  await pendingDrift;
  assert.equal(drifted.setReadOnlyModeCalls.length, 0, "leaving the tab during the confirm skips applying read-only anywhere");
  assert.equal(drifted.docs.get("document-a").readOnly, false, "the original document keeps its read/write state after the tab was left");
  assert.equal(drifted.docs.get("document-b").readOnly, false, "the newly active document is not forced read-only by another tab's toggle");

  const stable = buildToggleHarness(true);
  const pendingStable = stable.runModeToggle();
  stable.resolveConfirm(true);
  await pendingStable;
  assert.deepEqual(
    stable.setReadOnlyModeCalls,
    [{ documentId: "document-a", enabled: true }],
    "confirming without switching tabs still applies read-only to the confirmed document"
  );
  assert.equal(stable.docs.get("document-a").readOnly, true, "the confirmed document becomes read-only");
}

// BUG-TABS-ASYNC-ENCODING-001: encodingSelect の change ハンドラは、見本の窓/描画待ちの間に
// document tab が切り替わっても、切り替わった後の文書へ decode 結果を書き込んではならない。
// ハンドラ本体を HTML からそのまま抽出して実行し、回帰させないことを確認する。
{
  function buildEncodingHarness(startUnsaved, requested = "shift_jis") {
    const docs = new Map([
      ["document-a", { id: "document-a", hasContent: true, unsaved: startUnsaved, buffer: new ArrayBuffer(4), bom: false, encoding: "utf-8", text: "before-a", fileWork: null }],
      ["document-b", { id: "document-b", hasContent: true, unsaved: false, buffer: new ArrayBuffer(4), bom: false, encoding: "utf-8", text: "before-b", fileWork: null }],
    ]);
    const body = {};
    const harness = {
      activeDocumentId: "document-a",
      document: { body, activeElement: body },
      encodingSelect: {
        value: requested,
        options: ["auto", "utf-8", "shift_jis", "utf-16le"].map((value) => ({ value })),
        focused: 0,
        focus() { this.focused += 1; },
      },
      bomCheckbox: { checked: false },
      lineEndingSelect: { value: "lf" },
      source: { value: "before-a" },
      t: (_group, key) => key,
      setStatus: () => {},
      setDirtyStateCalls: [],
      updateByteCountStatus: () => {},
      updateEditorMetrics: () => {},
      decodeMarkdownBuffer: () => ({ text: "auto-decoded", encoding: "utf-8", hasBom: false }),
      decodeBuffer: (_buffer, encoding) => `decoded-as-${encoding}`,
      detectLineEnding: () => "lf",
    };
    harness.getDocumentState = (id = harness.activeDocumentId) => docs.get(id) || null;
    harness.fileState = new Proxy({}, {
      get(_t, prop) {
        const state = docs.get(harness.activeDocumentId);
        return state ? state[prop] : undefined;
      },
      set(_t, prop, value) {
        const state = docs.get(harness.activeDocumentId);
        if (!state) return false;
        state[prop] = value;
        return true;
      },
    });
    harness.setDirtyState = (isDirty) => {
      harness.setDirtyStateCalls.push(isDirty);
      const state = docs.get(harness.activeDocumentId);
      if (state) state.unsaved = isDirty;
    };
    harness.setLoadedMarkdownCalls = [];
    harness.setLoadedMarkdown = (text, encoding, { encodingChosen }) => {
      harness.setLoadedMarkdownCalls.push({ documentId: harness.activeDocumentId, text, encoding });
      const state = docs.get(harness.activeDocumentId);
      state.text = text;
      state.encoding = encoding;
      state.encodingChosen = encodingChosen;
      state.unsaved = false;
    };
    // The window with the sample. Resolved with the chosen encoding, or with "" for Cancel and Esc.
    const samples = new Map([...docs.keys()].map((id) => [id, [makeDeferred()]]));
    const activeSamples = new Map();
    harness.openedSamples = [];
    harness.openEncodingSample = (state, encoding) => {
      harness.openedSamples.push([state.id, encoding]);
      const queue = samples.get(state.id);
      const next = queue.shift() || makeDeferred();
      activeSamples.set(state.id, next);
      return next.promise;
    };
    harness.queueSample = (id = "document-a") => {
      const d = makeDeferred();
      samples.get(id).push(d);
      return d;
    };
    harness.resolveSample = (encoding, id = "document-a") => (activeSamples.get(id) || samples.get(id)[0]).resolve(encoding);
    const paintDeferred = makeDeferred();
    const paintReached = makeDeferred();
    harness.paintReached = paintReached.promise;
    harness.waitForPaint = () => { paintReached.resolve(); return paintDeferred.promise; };
    harness.resolvePaint = paintDeferred.resolve;
    vm.runInNewContext(`
      ${extractFunction("queueFileWork")}
      ${extractFunction("updateEncodingControls")}
      ${extractFunction("setEncodingSelectValue")}
      ${extractFunction("decodeWithChosenEncoding")}
      async function runEncodingChange() ${extractArrowFunctionBody('encodingSelect.addEventListener("change", async () => {')}
      this.runEncodingChange = runEncodingChange;
    `, harness);
    harness.docs = docs;
    return harness;
  }

  const driftedDuringSample = buildEncodingHarness(true);
  const pendingSampleDrift = driftedDuringSample.runEncodingChange();
  assertEncodingControls(driftedDuringSample, true, "format controls are busy while the sample is shown");
  driftedDuringSample.activeDocumentId = "document-b";
  driftedDuringSample.encodingSelect.value = "utf-16le";
  const pendingSecondDecode = driftedDuringSample.runEncodingChange();
  driftedDuringSample.resolveSample("shift_jis");
  await pendingSampleDrift;
  assert.equal(driftedDuringSample.setLoadedMarkdownCalls.length, 0, "leaving the tab while the sample is shown skips applying the decode anywhere");
  assert.equal(driftedDuringSample.docs.get("document-a").text, "before-a", "the original document's text is untouched after the tab was left");
  assert.equal(driftedDuringSample.docs.get("document-b").text, "before-b", "the newly active document is not overwritten by another tab's encoding change");
  assertEncodingControls(driftedDuringSample, true, "completion in A keeps the in-progress B controls disabled");
  driftedDuringSample.resolveSample("utf-16le", "document-b");
  driftedDuringSample.resolvePaint();
  await pendingSecondDecode;
  assertEncodingControls(driftedDuringSample, false, "finishing B enables B's format controls");
  assert.deepEqual(driftedDuringSample.setLoadedMarkdownCalls, [{ documentId: "document-b", text: "decoded-as-utf-16le", encoding: "utf-16le" }],
    "B is read again in the encoding that was chosen for B");

  const driftedDuringPaint = buildEncodingHarness(false);
  const pendingPaintDrift = driftedDuringPaint.runEncodingChange();
  driftedDuringPaint.resolveSample("shift_jis");
  await driftedDuringPaint.paintReached;
  driftedDuringPaint.activeDocumentId = "document-b";
  driftedDuringPaint.resolvePaint();
  await pendingPaintDrift;
  assert.equal(driftedDuringPaint.setLoadedMarkdownCalls.length, 0, "leaving the tab while decoding skips applying the decode anywhere");
  assert.equal(driftedDuringPaint.docs.get("document-a").text, "before-a", "the original document's text is untouched after the tab was left mid-decode");

  const stableEncoding = buildEncodingHarness(false);
  const pendingStableEncoding = stableEncoding.runEncodingChange();
  assert.deepEqual(stableEncoding.openedSamples, [["document-a", "shift_jis"]], "the sample is shown even when nothing is unsaved");
  assert.equal(stableEncoding.encodingSelect.value, "utf-8", "the field shows the encoding in use until another one is chosen");
  stableEncoding.resolveSample("shift_jis");
  stableEncoding.resolvePaint();
  await pendingStableEncoding;
  assert.deepEqual(
    stableEncoding.setLoadedMarkdownCalls,
    [{ documentId: "document-a", text: "decoded-as-shift_jis", encoding: "shift_jis" }],
    "confirming without switching tabs still applies the decoded text to the confirmed document"
  );
  assert.equal(stableEncoding.docs.get("document-a").text, "decoded-as-shift_jis", "the target document receives the decoded text");
  assert.equal(stableEncoding.docs.get("document-a").encodingChosen, true, "an encoding chosen by hand is remembered as such");

  const autoEncoding = buildEncodingHarness(false, "auto");
  autoEncoding.docs.get("document-a").encodingChosen = true;
  const pendingAutoEncoding = autoEncoding.runEncodingChange();
  autoEncoding.resolveSample("auto");
  autoEncoding.resolvePaint();
  await pendingAutoEncoding;
  assert.equal(autoEncoding.docs.get("document-a").text, "auto-decoded", "Auto reads the file in the detected encoding");
  assert.equal(autoEncoding.docs.get("document-a").encodingChosen, false, "Auto takes the choice by hand back");

  // The same text in both encodings, such as plain ASCII: only the encoding changes.
  for (const [requested, chosen] of [["shift_jis", true], ["auto", false]]) {
    const sameText = buildEncodingHarness(false, requested);
    sameText.decodeBuffer = () => "before-a";
    sameText.decodeMarkdownBuffer = () => ({ text: "before-a", encoding: "utf-8", hasBom: false });
    sameText.docs.get("document-a").encodingChosen = !chosen;
    const pendingSameText = sameText.runEncodingChange();
    sameText.resolveSample(requested);
    sameText.resolvePaint();
    await pendingSameText;
    assert.equal(sameText.setLoadedMarkdownCalls.length, 0, "the same text is not loaded again");
    assert.equal(sameText.docs.get("document-a").encodingChosen, chosen, "the choice is kept for the same text: " + requested);
    assert.deepEqual(sameText.setDirtyStateCalls, [false], "identical-text encoding change updates dirty/save state");
  }

  // An encoding reread chosen while a save is still writing waits for the save and re-opens the sample if buffer changed.
  {
    const racing = buildEncodingHarness(true, "shift_jis");
    const docA = racing.docs.get("document-a");
    let finishSave;
    docA.fileWork = new Promise(resolve => { finishSave = resolve; });
    const sample2 = racing.queueSample("document-a");
    const pendingRace = racing.runEncodingChange();
    racing.resolveSample("shift_jis");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(racing.setLoadedMarkdownCalls.length, 0, "reread waits for in-flight fileWork before applying");
    docA.buffer = new ArrayBuffer(8);
    docA.fileWork = null;
    finishSave(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(racing.openedSamples.length, 2, "sample re-opens when save changed the buffer");
    sample2.resolve("shift_jis");
    racing.resolvePaint();
    await pendingRace;
    assert.equal(racing.setLoadedMarkdownCalls.length, 1, "applies after the new buffer is confirmed");
  }

  for (const unsaved of [true, false]) {
    const cancelled = buildEncodingHarness(unsaved);
    const before = { ...cancelled.docs.get("document-a") };
    const pendingCancel = cancelled.runEncodingChange();
    cancelled.resolveSample("");
    await pendingCancel;
    assert.deepEqual({ ...cancelled.docs.get("document-a") }, { ...before, encodingChangeInProgress: false }, "Cancel changes nothing in the document");
    assert.equal(cancelled.source.value, "before-a", "Cancel leaves the text alone");
    assert.equal(cancelled.encodingSelect.value, "utf-8", "Cancel leaves the encoding alone");
    assertEncodingControls(cancelled, false, "Cancel gives the format controls back");
    assert.equal(cancelled.encodingSelect.focused, 1, "the keyboard goes back to the field");
  }

  const newDocument = buildEncodingHarness(true);
  newDocument.docs.get("document-a").buffer = null;
  newDocument.setDirtyState = (isDirty) => { newDocument.shownAsUnsaved = isDirty; };
  await newDocument.runEncodingChange();
  assert.deepEqual(newDocument.openedSamples, [], "a document without a file has nothing to read again");
  assert.equal(newDocument.docs.get("document-a").encoding, "shift_jis", "it is saved in the encoding that was picked");
  assert.equal(newDocument.docs.get("document-a").encodingChosen, true, "choosing an encoding before saving marks encodingChosen");
  assert.equal(newDocument.shownAsUnsaved, true, "and the state in the status bar is brought up to date");

  const typedMeanwhile = buildEncodingHarness(false);
  const pendingTyped = typedMeanwhile.runEncodingChange();
  typedMeanwhile.resolveSample("shift_jis");
  await typedMeanwhile.paintReached;
  typedMeanwhile.source.value = "before-a, typed";
  typedMeanwhile.resolvePaint();
  await pendingTyped;
  assert.equal(typedMeanwhile.setLoadedMarkdownCalls.length, 0, "text typed after the choice is not thrown away");
}
assert.match(extractFunction("setLoadedMarkdown"), /fileState\.encodingChosen = !!options\.encodingChosen;/, "a newly loaded file starts without a choice by hand");

// The window itself: what it shows for a file, and what it answers.
{
  class FakeElement {
    constructor(tag) {
      Object.assign(this, { tag, children: [], listeners: {}, attributes: {}, textContent: "", hidden: false, disabled: false });
      this.classList = { add: (name) => { this.className = [this.className, name].filter(Boolean).join(" "); } };
    }
    append(...items) { this.children.push(...items); }
    add(item) { this.children.push(item); }
    after(item) { this.next = item; }
    get options() { return this.children; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    async fire(type) { for (const listener of this.listeners[type] || []) await listener({ stopPropagation() {} }); }
    focus() { sampleContext.focused = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.fire("close"); }
    remove() {}
  }
  const encodings = { auto: "Auto", "utf-8": "UTF-8", shift_jis: "Shift_JIS", "euc-jp": "EUC-JP", "iso-2022-jp": "ISO-2022-JP", "utf-16le": "UTF-16LE" };
  const sampleContext = {
    TextDecoder, Uint8Array, Promise, Math,
    currentLang: "en",
    document: { createElement: (tag) => new FakeElement(tag), body: new FakeElement("body") },
    Option: function (textContent, value) { return { textContent, value }; },
    encodingSelect: { options: Object.entries(encodings).map(([value, textContent]) => ({ value, textContent })) },
    t: (_group, key) => key + ({ encodingUnreadable: "={count}", encodingDetected: "={encoding}" }[key] || ""),
  };
  vm.runInNewContext(["editingDialog", "editingButton", "getEncodingSample", "decodeWithChosenEncoding", "openEncodingSample", "decodeBuffer",
    "countMatches", "scoreDecodedText", "decodeCandidate", "decodeBestJapaneseText", "looksLikeUtf16WithoutBom", "decodeMarkdownBuffer"]
    .map(extractFunction).join("\n") + "\nthis.api = { getEncodingSample, openEncodingSample };", sampleContext);
  const { getEncodingSample, openEncodingSample } = sampleContext.api;
  const openSample = (state, requested) => {
    const answer = openEncodingSample(state, requested);
    const dialog = sampleContext.document.body.children.at(-1);
    const [, body, message, actions] = dialog.children;
    const [label, sample] = body.children;
    return { answer, dialog, message, sample, select: label.children[1], warning: message.next, cancel: actions.children[0], reread: actions.children[1] };
  };
  const text = "# Notes\n" + "plain\n".repeat(30) + "日本語の行\n" + "続き\n".repeat(30);
  const state = { buffer: new TextEncoder().encode(text).buffer, unsaved: false, bom: false };

  const wrong = openSample(state, "iso-2022-jp");
  const unreadable = new TextDecoder("iso-2022-jp").decode(state.buffer).split("\uFFFD").length - 1;
  assert.ok(unreadable > 100);
  assert.equal(wrong.message.textContent, "encodingUnreadable=" + unreadable, "the unreadable characters of the whole file are counted");
  assert.match(wrong.sample.textContent, /\uFFFD/, "and the sample shows them");
  assert.equal(sampleContext.focused, wrong.cancel, "the focus starts on Cancel");
  assert.equal(wrong.warning.hidden, true, "no warning without unsaved edits");
  wrong.select.value = "utf-8";
  await wrong.select.fire("change");
  assert.equal(wrong.message.textContent, "encodingUnreadable=0", "choosing another encoding in the window shows its sample");
  const lines = wrong.sample.textContent.split("\n");
  assert.equal(lines.length, 20, "the sample is short");
  assert.equal(lines.indexOf("日本語の行"), 5, "and starts just above the first Japanese line");
  assert.equal(wrong.sample.attributes["aria-label"], "encodingLabel: UTF-8");
  await wrong.reread.fire("click");
  assert.equal(await wrong.answer, "utf-8", "the answer is the encoding shown last");

  const auto = openSample(state, "auto");
  assert.equal(auto.message.textContent, "encodingDetected=UTF-8 · encodingUnreadable=0", "Auto names the detected encoding");
  await auto.cancel.fire("click");
  assert.equal(await auto.answer, "", "Cancel answers nothing");
  const escaped = openSample(state, "shift_jis");
  escaped.dialog.close();
  assert.equal(await escaped.answer, "", "Esc closes the window and answers nothing");

  const changing = openSample(state, "utf-8");
  Object.assign(state, { buffer: new TextEncoder().encode("新しい中身").buffer, unsaved: true });
  await changing.reread.fire("click");
  assert.equal(changing.dialog.open, true, "a file that has changed meanwhile is shown first");
  assert.equal(changing.sample.textContent, "新しい中身");
  assert.equal(changing.warning.hidden, false, "with the warning about unsaved edits");
  await changing.reread.fire("click");
  assert.equal(await changing.answer, "utf-8");

  // If the buffer disappears (e.g. Undo save back to an unsaved buffer) while the sample is open, close cleanly.
  const vanished = openSample({ buffer: new TextEncoder().encode("abc").buffer, unsaved: false, bom: false }, "utf-8");
  vanished.stateRef = null;
  const vanishedState = { buffer: new TextEncoder().encode("abc").buffer, unsaved: false, bom: false };
  const vanished2 = openSample(vanishedState, "utf-8");
  vanishedState.buffer = null;
  await vanished2.reread.fire("click");
  assert.equal(vanished2.dialog.open, false, "sample closes cleanly when buffer vanishes");
  assert.equal(await vanished2.answer, "", "vanished buffer answers nothing without throwing");
  vanished.dialog.close();

  assert.equal(getEncodingSample(""), "");
  assert.equal(getEncodingSample("a\r\nb\rc"), "a\nb\nc", "a text without Japanese is shown from the top");
  assert.equal(getEncodingSample("a\n".repeat(50) + "é\nb").split("\n")[5], "é", "or from its first letter outside ASCII");
  const long = getEncodingSample("x".repeat(9000) + "日" + "y".repeat(900000));
  assert.ok(long.length < 400 && long.includes("x日y"), "one very long line is cut around the first Japanese letter");
}

const literalCalls = new Set();
for (const match of html.matchAll(/\bt\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\)/g)) {
  literalCalls.add(`${match[1]}.${match[2]}`);
}
const stringTableKeys = new Set(
  [...html.matchAll(/^\s*"((?:ui|status|preview|about)\.[^"]+)":\s*\[/gm)].map((match) => match[1])
);
const missingLiteralKeys = [...literalCalls].filter((key) => !stringTableKeys.has(key));
assert.deepEqual(missingLiteralKeys, [], "all literal i18n calls are registered");
assert.match(html, /if \(!licenseTextsOverlay\.hidden\) \{ closeLicenseTextsDialog\(\); return; \}/);
assert.match(html, /if \(!aboutOverlay\.hidden\) \{ closeAboutDialog\(\); return; \}/);
assert.match(html, /status\.noFilesMatchFilter/);
assert.match(html, /const documentStates = new Map\(\)/, "document states are stored independently");
assert.match(html, /async function saveFile\((?:(?!await )[\s\S])*const documentId = activeDocumentId;(?:(?!await )[\s\S])*const snapshot = getSaveSnapshot\(state\);/,
  "save captures its target document before awaiting");
assert.match(html, /function getSaveSnapshot\(state\) \{\s*const front = state\.id === activeDocumentId;[\s\S]*?text: front \? source\.value : state\.text,/,
  "the document in front is read from the screen, any other from its own state");

// Diff view: long documents, CRLF normalization, hidden toggling, omitted count, and custom inputs.
{
  class DiffEl {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.textContent = "";
      this.className = "";
      this.hidden = false;
      this.focused = 0;
      const set = new Set();
      this.classList = {
        add: (...names) => names.forEach(n => set.add(n)),
        remove: (...names) => names.forEach(n => set.delete(n)),
        contains: n => set.has(n),
      };
    }
    replaceChildren(...items) { this.children = items; }
    appendChild(item) { this.children.push(item); }
    focus() { this.focused += 1; }
  }
  let lang = "en";
  const diffCtx = {
    Uint16Array, Math, Array, String,
    get currentLang() { return lang; },
    fileState: { hasContent: true, baselineText: "", unsaved: false, handle: {} },
    source: { value: "" },
    diffOverlay: new DiffEl("div"),
    diffTitle: new DiffEl("h2"),
    diffDiskLabel: new DiffEl("div"),
    diffEditedLabel: new DiffEl("div"),
    diffSummary: new DiffEl("div"),
    diffBody: new DiffEl("div"),
    diffDiskPre: new DiffEl("pre"),
    diffEditedPre: new DiffEl("pre"),
    diffEmpty: new DiffEl("div"),
    diffCloseBtn: new DiffEl("button"),
    document: { createElement: tag => new DiffEl(tag) },
    closeCommandPalette: () => {},
    closeRecentFiles: () => {},
    t: (_g, key) => ({
      diffTitle: lang === "ja" ? "未保存の変更" : "Unsaved changes",
      diffDisk: lang === "ja" ? "保存時" : "Saved",
      diffEdited: lang === "ja" ? "編集中" : "Current",
      diffNoChanges: lang === "ja" ? "差分はありません" : "No differences",
      diffSummary: "+{add} / ~{chg} / -{del}",
      diffOmittedLines: lang === "ja" ? "ほか {count} 行は比べていません" : "{count} more lines were not compared",
    })[key] || key,
  };
  diffCtx.diffOverlay.hidden = true;
  const diffCode = ["lcsDiffLines", "renderDiffSide", "openDiffView", "closeDiffView"].map(extractFunction).join("\n");
  vm.runInNewContext(`let currentDiffViewOptions = null;\n${diffCode}\nthis.api = { lcsDiffLines, openDiffView, closeDiffView, getOptions: () => currentDiffViewOptions };`, diffCtx);
  const { lcsDiffLines, openDiffView, closeDiffView } = diffCtx.api;

  // 1. 3,000-line document where only line 2,500 differs: that line must be highlighted.
  const base3k = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`);
  const edit3k = base3k.slice();
  edit3k[2499] = "line 2500 edited";
  diffCtx.fileState.baselineText = base3k.join("\n");
  diffCtx.source.value = edit3k.join("\n");
  openDiffView();
  assert.equal(diffCtx.diffBody.hidden, false, "diff body is shown");
  assert.equal(diffCtx.diffEmpty.hidden, true, "diff empty is hidden");
  assert.equal(diffCtx.diffSummary.textContent, "+0 / ~1 / -0", "3,000-line doc detects edit at line 2,500");
  assert.equal(diffCtx.diffDiskPre.children[2499].className, "diff-line-chg");
  assert.equal(diffCtx.diffEditedPre.children[2499].className, "diff-line-chg");
  assert.equal(diffCtx.diffEditedPre.children[2499].textContent, "line 2500 edited");

  // 2. Opening with no differences, then editing 1 char and reopening must hide "No differences".
  diffCtx.fileState.baselineText = "alpha\nbeta";
  diffCtx.source.value = "alpha\nbeta";
  openDiffView();
  assert.equal(diffCtx.diffEmpty.hidden, false, "empty notice shown when identical");
  assert.equal(diffCtx.diffBody.hidden, true, "diff body hidden when identical");
  assert.equal(diffCtx.diffEmpty.textContent, "No differences");
  diffCtx.source.value = "alpha\nbeta!";
  openDiffView();
  assert.equal(diffCtx.diffEmpty.hidden, true, "empty notice hidden once a difference exists");
  assert.equal(diffCtx.diffBody.hidden, false, "diff body shown once a difference exists");
  assert.equal(diffCtx.diffSummary.textContent, "+0 / ~1 / -0");

  // 3. CRLF baseline vs LF source with identical text counts as no differences.
  diffCtx.fileState.baselineText = "first\r\nsecond\r\nthird";
  diffCtx.source.value = "first\nsecond\nthird";
  openDiffView();
  assert.equal(diffCtx.diffEmpty.hidden, false, "CRLF vs LF only is treated as no differences");
  assert.equal(diffCtx.diffBody.hidden, true);
  assert.equal(diffCtx.diffEmpty.textContent, "No differences");

  // 4. More than 2,000 lines remaining after trimming prefix/suffix reports how many lines were not compared.
  const leftWide = Array.from({ length: 2400 }, (_, i) => `L-${i}`);
  const rightWide = Array.from({ length: 2400 }, (_, i) => `R-${i}`);
  const wideOps = lcsDiffLines(leftWide, rightWide);
  assert.ok(wideOps.some(op => op.type === "omitted" && op.count === 400), "reports 400 omitted lines");
  diffCtx.fileState.baselineText = leftWide.join("\n");
  diffCtx.source.value = rightWide.join("\n");
  openDiffView();
  assert.match(diffCtx.diffSummary.textContent, /400 more lines were not compared/);
  assert.ok(diffCtx.diffDiskPre.children.some(el => el.textContent.includes("400 more lines were not compared")));

  // 5. Custom left/right texts and labels stay intact when redrawn after a language change.
  diffCtx.fileState.baselineText = "live baseline";
  diffCtx.source.value = "live source";
  const custom = {
    leftText: "disk version\r\nline 2",
    rightText: "my version\nline 2",
    title: () => lang === "ja" ? "外部の変更との違い" : "External change diff",
    leftLabel: () => lang === "ja" ? "ディスク" : "On disk",
    rightLabel: () => lang === "ja" ? "自分" : "Yours",
  };
  openDiffView(custom);
  assert.equal(diffCtx.diffTitle.textContent, "External change diff");
  assert.equal(diffCtx.diffDiskLabel.textContent, "On disk");
  assert.equal(diffCtx.diffEditedLabel.textContent, "Yours");
  assert.equal(diffCtx.diffDiskPre.children[0].textContent, "disk version");
  assert.equal(diffCtx.diffEditedPre.children[0].textContent, "my version");
  lang = "ja";
  openDiffView(diffCtx.api.getOptions());
  assert.equal(diffCtx.diffTitle.textContent, "外部の変更との違い", "custom title follows language switch");
  assert.equal(diffCtx.diffDiskLabel.textContent, "ディスク");
  assert.equal(diffCtx.diffDiskPre.children[0].textContent, "disk version", "custom content is not replaced by live source");
  closeDiffView();
  assert.equal(diffCtx.api.getOptions(), null, "closing diff clears stored custom content");
  // Passing an Event object directly must not bypass !fileState.hasContent or be stored as custom options.
  diffCtx.Event = class FakeEvent {};
  diffCtx.fileState.hasContent = false;
  diffCtx.diffOverlay.hidden = true;
  openDiffView(new diffCtx.Event());
  assert.equal(diffCtx.diffOverlay.hidden, true, "Event passed to openDiffView does not open when no content");
  assert.equal(diffCtx.api.getOptions(), null);
  assert.match(html, /\.diff-body\[hidden\],\s*\.diff-empty\[hidden\]\s*\{\s*display:\s*none;\s*\}/, "CSS hides [hidden] diff panels");
  assert.match(html, /if \(!diffOverlay\.hidden\) openDiffView\(currentDiffViewOptions\);/, "language change keeps current diff view content");
}

console.log("OK browser editor state contracts");
