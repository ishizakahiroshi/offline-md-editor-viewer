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
  RENDER_DEBOUNCE_MS: 150,
  setStatus: () => {},
  t: (_group, key) => key,
  setEncodingSelectValue: () => {},
  updateFileStatusBarVisibility: () => {},
  setReadOnlyMode: () => {},
  setAppDocumentTitle: () => {},
  setDirtyState(isDirty) {
    context.fileState.unsaved = isDirty;
    counters.dirty += 1;
  },
  updateEditorMetrics: () => { counters.metrics += 1; },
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
  "scheduleSourceRender",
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

context.applySourceTextChange("after", 1, 6);
assert.equal(context.source.value, "after", "programmatic replacement updates source text");
assert.equal(counters.dirty, 1, "programmatic replacement marks the document dirty");
assert.equal(counters.metrics, 1, "programmatic replacement runs editor metrics");
assert.equal(counters.find, 1, "programmatic replacement refreshes find state once");
assert.equal(counters.mirror, 1, "programmatic replacement refreshes selection mirror");
flushTimers();
assert.equal(counters.render, 1, "programmatic replacement schedules preview rendering");

Object.assign(counters, { dirty: 0, metrics: 0, find: 0, mirror: 0, render: 0 });
context.source.value = "日本";
context.handleSourceCompositionStart();
// The syntax-highlight overlay paints the text and `#source` is transparent underneath it, but the
// IME preedit is painted into `#source`. `is-composing` is what restores its colour, so losing this
// class makes the conversion string invisible while it is being typed.
assert.ok(shellClasses.has("is-composing"), "composition start marks the shell as composing");
context.handleSourceInput({ isComposing: true });
assert.equal(counters.dirty, 1, "IME input marks dirty immediately");
assert.equal(counters.metrics, 0, "IME input defers metrics while composing");
context.handleSourceCompositionEnd();
assert.ok(!shellClasses.has("is-composing"), "composition end clears the composing marker");
assert.equal(counters.metrics, 1, "IME composition end flushes metrics once");
context.handleSourceInput({ isComposing: false });
assert.equal(counters.metrics, 1, "duplicate post-composition input is coalesced");
flushTimers();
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

// BUG-TABS-ASYNC-ENCODING-001: encodingSelect の change ハンドラは、確認/描画待ちの間に
// document tab が切り替わっても、切り替わった後の文書へ decode 結果を書き込んではならない。
// ハンドラ本体を HTML からそのまま抽出して実行し、回帰させないことを確認する。
{
  function buildEncodingHarness(startUnsaved) {
    const docs = new Map([
      ["document-a", { id: "document-a", hasContent: true, unsaved: startUnsaved, buffer: new ArrayBuffer(4), bom: false, encoding: "utf-8", text: "before-a" }],
      ["document-b", { id: "document-b", hasContent: true, unsaved: false, buffer: new ArrayBuffer(4), bom: false, encoding: "utf-8", text: "before-b" }],
    ]);
    const harness = {
      activeDocumentId: "document-a",
      encodingSelect: { value: "shift_jis" },
      bomCheckbox: { checked: false },
      lineEndingSelect: { value: "lf" },
      source: { value: "before-a" },
      t: (_group, key) => key,
      setStatus: () => {},
      setEncodingSelectValue: () => {},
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
    harness.setLoadedMarkdownCalls = [];
    harness.setLoadedMarkdown = (text, encoding) => {
      harness.setLoadedMarkdownCalls.push({ documentId: harness.activeDocumentId, text, encoding });
      const state = docs.get(harness.activeDocumentId);
      state.text = text;
      state.encoding = encoding;
      state.unsaved = false;
    };
    const confirmDeferred = makeDeferred();
    harness.openConfirmDialog = () => confirmDeferred.promise;
    harness.resolveConfirm = confirmDeferred.resolve;
    const paintDeferred = makeDeferred();
    harness.waitForPaint = () => paintDeferred.promise;
    harness.resolvePaint = paintDeferred.resolve;
    vm.runInNewContext(`
      ${extractFunction("updateEncodingControls")}
      async function runEncodingChange() ${extractArrowFunctionBody('encodingSelect.addEventListener("change", async () => {')}
      this.runEncodingChange = runEncodingChange;
    `, harness);
    harness.docs = docs;
    return harness;
  }

  const driftedDuringConfirm = buildEncodingHarness(true);
  const pendingConfirmDrift = driftedDuringConfirm.runEncodingChange();
  assertEncodingControls(driftedDuringConfirm, true, "format controls are busy while confirming");
  driftedDuringConfirm.activeDocumentId = "document-b";
  const pendingSecondDecode = driftedDuringConfirm.runEncodingChange();
  driftedDuringConfirm.resolveConfirm(true);
  await pendingConfirmDrift;
  assert.equal(driftedDuringConfirm.setLoadedMarkdownCalls.length, 0, "leaving the tab during the encoding confirm skips applying the decode anywhere");
  assert.equal(driftedDuringConfirm.docs.get("document-a").text, "before-a", "the original document's text is untouched after the tab was left");
  assert.equal(driftedDuringConfirm.docs.get("document-b").text, "before-b", "the newly active document is not overwritten by another tab's encoding change");
  assertEncodingControls(driftedDuringConfirm, true, "completion in A keeps the in-progress B controls disabled");
  driftedDuringConfirm.resolvePaint();
  await pendingSecondDecode;
  assertEncodingControls(driftedDuringConfirm, false, "finishing B enables B's format controls");

  const driftedDuringPaint = buildEncodingHarness(false);
  const pendingPaintDrift = driftedDuringPaint.runEncodingChange();
  driftedDuringPaint.activeDocumentId = "document-b";
  driftedDuringPaint.resolvePaint();
  await pendingPaintDrift;
  assert.equal(driftedDuringPaint.setLoadedMarkdownCalls.length, 0, "leaving the tab while decoding skips applying the decode anywhere");
  assert.equal(driftedDuringPaint.docs.get("document-a").text, "before-a", "the original document's text is untouched after the tab was left mid-decode");

  const stableEncoding = buildEncodingHarness(false);
  const pendingStableEncoding = stableEncoding.runEncodingChange();
  stableEncoding.resolvePaint();
  await pendingStableEncoding;
  assert.deepEqual(
    stableEncoding.setLoadedMarkdownCalls,
    [{ documentId: "document-a", text: "decoded-as-shift_jis", encoding: "shift_jis" }],
    "confirming without switching tabs still applies the decoded text to the confirmed document"
  );
  assert.equal(stableEncoding.docs.get("document-a").text, "decoded-as-shift_jis", "the target document receives the decoded text");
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

console.log("OK browser editor state contracts");
