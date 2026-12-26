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
  const start = html.indexOf(`      function ${name}(`);
  assert.notEqual(start, -1, `function not found: ${name}`);
  const end = html.indexOf("\n      }\n", start);
  assert.notEqual(end, -1, `function end not found: ${name}`);
  return html.slice(start, end + "\n      }\n".length);
}

// --- 1. Static structural contracts ---
assert.match(html, /::highlight\(find-match\)/, "preview find-match highlight rule exists");
assert.match(html, /::highlight\(find-match-current\)/, "preview find-match-current highlight rule exists");
assert.match(html, /id="openPreviewFindBtn"/, "preview find button exists");
assert.match(html, /id="previewBody"/, "preview-body grid container exists");
assert.match(html, /PREVIEW_FIND_EXCLUDE_SELECTOR\s*=\s*"[^"]*\.markdown-math[^"]*mjx-container/, "preview find excludes math");
assert.match(html, /PREVIEW_FIND_EXCLUDE_SELECTOR\s*=\s*"[^"]*button/, "preview find excludes buttons");

// Ensure #openPreviewFindBtn is NOT inside .preview-print-group
const printGroupMatch = html.match(/<div class="preview-print-group">([\s\S]*?)<\/div>/);
assert.ok(printGroupMatch, ".preview-print-group markup found");
assert.doesNotMatch(printGroupMatch[1], /openPreviewFindBtn/, "preview find button must stay outside .preview-print-group");

console.log("OK static preview/read-only find contracts");

// --- 2. Node VM unit tests: replace safety guard & target switch ---
{
  let sourceHidden = true;
  let previewHidden = false;
  const replaceRowClasses = new Set(["hidden"]);
  const findBarClasses = new Set();
  const shellClasses = new Set();
  const findBarParent = { current: null };
  const editorBody = {
    name: "editorBody",
    firstChild: null,
    insertBefore(el) { findBarParent.current = this; el.parentElement = this; },
  };
  const previewBody = {
    name: "previewBody",
    firstChild: null,
    insertBefore(el) { findBarParent.current = this; el.parentElement = this; },
  };
  const findReplaceBar = {
    parentElement: previewBody,
    classList: {
      contains: (c) => findBarClasses.has(c),
      add: (c) => findBarClasses.add(c),
      remove: (c) => findBarClasses.delete(c),
    },
    contains: () => false,
  };
  const replaceRow = {
    classList: {
      contains: (c) => replaceRowClasses.has(c),
      add: (c) => replaceRowClasses.add(c),
      remove: (c) => replaceRowClasses.delete(c),
      toggle: (c, f) => (f ? replaceRowClasses.add(c) : replaceRowClasses.delete(c)),
    },
  };
  const statusLogs = [];
  const docA = { id: "doc-a", closed: false, readOnly: false, hasContent: true, unsaved: false };

  const ctx = vm.createContext({
    Array, String, Number, Math, Object, RegExp,
    document: { activeElement: null },
    window: {},
    activeDocumentId: "doc-a",
    FIND_MATCH_RENDER_LIMIT: 2000,
    PREVIEW_FIND_EXCLUDE_SELECTOR: "script,style,button,.code-copy-btn,.markdown-math,mjx-container",
    findGeneration: 0,
    regexFindRequestId: 0,
    fileState: docA,
    getDocumentState: () => docA,
    editorPanel: { classList: { contains: (c) => c === "panel-hidden" && sourceHidden } },
    previewPanel: { classList: { contains: (c) => c === "panel-hidden" && previewHidden } },
    editorBody,
    previewBody,
    findReplaceBar,
    replaceRow,
    openPreviewFindBtn: { hidden: true, disabled: false },
    openFindBtn: { disabled: false },
    openReplaceBtn: { disabled: false },
    findPrevBtn: { disabled: false },
    findNextBtn: { disabled: false },
    showReplaceBtn: { hidden: false, disabled: false },
    replaceOneBtn: { disabled: false },
    replaceAllBtn: { disabled: false, title: "" },
    findCount: { textContent: "", title: "", classList: { toggle() {} } },
    findInput: { value: "needle", scrollTop: 0, scrollLeft: 0, focus() {}, select() {} },
    replaceInput: { value: "FIXED", focus() {}, select() {} },
    findCaseToggle: { checked: false },
    findWordToggle: { checked: false },
    findRegexToggle: { checked: false },
    source: {
      value: "# Heading **needle**\n\nPlain needle text",
      selectionStart: 0,
      selectionEnd: 0,
      setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },
      focus() {},
    },
    preview: {
      classList: { contains: () => false },
      getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400 }),
      scrollTop: 0,
      clientHeight: 400,
      contains: () => false,
      focus() {},
    },
    sourceScrollShell: {
      classList: {
        contains: (c) => shellClasses.has(c),
        toggle: (c, f) => (f ? shellClasses.add(c) : shellClasses.delete(c)),
      },
    },
    sourceFindHighlight: { textContent: "", innerHTML: "" },
    findState: { target: "preview", matches: [], previewNodes: [], currentIndex: -1, error: "", capped: false, pending: false, usingPreviewSelectionFallback: false },
    isFindBarOpen: () => !findBarClasses.has("hidden"),
    isReplaceVisible: () => !replaceRowClasses.has("hidden"),
    isSourcePanelHidden: () => sourceHidden,
    shouldShowFindDecorations: () => false,
    escapeRegExp: (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    escapeHtml: (s) => s,
    isWordChar: (ch) => !!ch && /\w/.test(ch),
    getPreviewTextNodes: () => ({ nodes: [], text: "Heading needle\nPlain needle text" }),
    disposeRegexFindWorker() {},
    updateSourceScrollChrome() {},
    revealFindMatch() {},
    applySourceTextChange(nextText, s, e) {
      ctx.source.value = nextText;
      ctx.source.setSelectionRange(s, e);
    },
    setStatus: (msg) => statusLogs.push(msg),
    t: (_g, k) => k,
  });

  for (const name of [
    "getVisibleFindTarget",
    "canUseFindReplace",
    "updatePreviewFindButtonVisibility",
    "getPreviewFindText",
    "clearPreviewFindHighlights",
    "createPreviewMatchRange",
    "updatePreviewFindHighlights",
    "findFirstVisiblePreviewMatchIndex",
    "revealPreviewFindMatch",
    "resolveFindMatchIndex",
    "placeFindReplaceBar",
    "collectLiteralFindMatches",
    "updateFindButtons",
    "syncFindHighlightState",
    "updateFindHighlight",
    "updateFindCount",
    "selectFindMatch",
    "refreshFindMatches",
    "getReplacementForMatch",
    "replaceCurrentMatch",
    "replaceAllMatches",
  ]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  // 1) Preview search produces preview-text offsets (Heading needle -> index 8, not source index 12)
  ctx.refreshFindMatches();
  assert.equal(ctx.findState.target, "preview");
  assert.equal(ctx.findState.matches.length, 2);
  assert.equal(ctx.findState.matches[0].start, 8, "preview match offset differs from source offset");

  // 2) Calling replaceCurrentMatch / replaceAllMatches while target is preview does NOT corrupt source
  const originalSource = ctx.source.value;
  ctx.replaceCurrentMatch();
  ctx.replaceAllMatches();
  assert.equal(ctx.source.value, originalSource, "replace refuses to rewrite source from preview matches");

  // 3) Even if source becomes visible before target refreshes (direct call with stale target="preview"), replace still refuses
  sourceHidden = false;
  ctx.replaceCurrentMatch();
  ctx.replaceAllMatches();
  assert.equal(ctx.source.value, originalSource, "replace refuses stale preview matches before target switch");

  // 4) Once placeFindReplaceBar runs (as updateCardLayout does), bar moves to editorBody, re-searches source, and Replace All edits only real source matches
  ctx.placeFindReplaceBar();
  assert.equal(findBarParent.current, editorBody, "find bar moves to editorBody when source is shown");
  assert.equal(ctx.findState.target, "source", "target switches to source");
  assert.equal(ctx.findState.matches[0].start, 12, "re-searched match uses exact source offset");
  ctx.replaceAllMatches();
  assert.equal(
    ctx.source.value,
    "# Heading **FIXED**\n\nPlain FIXED text",
    "Replace All after preview-to-source switch replaces only the exact source words",
  );
  console.log("OK replace safety guard and target switch");
}

// --- 2b. Adversarial review regression guards ---
{
  // Synthetic block gap in getTextNodePosition(nodes, offset, preferEnd=true) clamps to previous node end.
  const gapCtx = vm.createContext({ Math });
  vm.runInContext(extractFunction("getTextNodePosition"), gapCtx);
  const n1 = { nodeValue: "abc" };
  const n2 = { nodeValue: "def" };
  const nodes = [{ node: n1, start: 0, end: 3 }, { node: n2, start: 4, end: 7 }];
  const endPos = gapCtx.getTextNodePosition(nodes, 4, true);
  assert.equal(endPos.node, n1, "preferEnd at synthetic gap clamps to previous node");
  assert.equal(endPos.offset, 3, "preferEnd at synthetic gap uses previous node end offset");

  // applySelectedTextToFindInput preserves regex query when selection came from preview fallback.
  const selCtx = vm.createContext({
    window: { getSelection: () => ({ isCollapsed: false, anchorNode: {}, focusNode: {}, toString: () => "item-42" }) },
    preview: { contains: () => true },
    findState: { usingPreviewSelectionFallback: true },
    findInput: { value: "item-\\d+", scrollTop: 0, scrollLeft: 0 },
    findRegexToggle: { checked: true },
    escapeRegExp: (s) => s,
    mirroredSelectionSource: "",
    source: { selectionStart: 0, selectionEnd: 0, value: "" },
  });
  vm.runInContext(extractFunction("applySelectedTextToFindInput"), selCtx);
  selCtx.applySelectedTextToFindInput("preview");
  assert.equal(selCtx.findInput.value, "item-\\d+", "repeated Ctrl+F in fallback selection preserves regex pattern");

  // hideReplaceRowSafely moves focus from replaceInput to findInput.
  let focused = null;
  const replaceInputEl = { id: "replaceInput" };
  const replaceClasses = new Set();
  const focusCtx = vm.createContext({
    document: { activeElement: replaceInputEl },
    replaceRow: {
      contains: (el) => el === replaceInputEl,
      classList: { add: (c) => replaceClasses.add(c) },
    },
    findInput: { focus() { focused = "findInput"; } },
  });
  vm.runInContext(extractFunction("hideReplaceRowSafely"), focusCtx);
  focusCtx.hideReplaceRowSafely();
  assert.equal(replaceClasses.has("hidden"), true);
  assert.equal(focused, "findInput", "hiding focused replaceRow moves focus to findInput");

  // placeOutlinePanel hides outline temporarily when content/target disappears without clearing outlineVisible.
  const outlineClasses = new Set();
  const editorMainRow = { firstChild: null, insertBefore(el) { el.parentElement = this; } };
  const previewMainRow = { firstChild: null, insertBefore(el) { el.parentElement = this; } };
  let renderCount = 0;
  let visibleTarget = "";
  const outlineCtx = vm.createContext({
    document: { activeElement: null },
    outlineVisible: true,
    fileState: { hasContent: true },
    outlinePanel: {
      parentElement: editorMainRow,
      contains: () => false,
      classList: {
        add: (c) => outlineClasses.add(c),
        contains: (c) => outlineClasses.has(c),
        toggle: (c, f) => (f ? outlineClasses.add(c) : outlineClasses.delete(c)),
      },
    },
    outlineToggleBtn: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, classList: { remove() {}, toggle() {} } },
    editorMainRow,
    previewMainRow,
    getVisibleFindTarget: () => visibleTarget,
    renderOutline: () => { renderCount += 1; },
  });
  vm.runInContext(extractFunction("placeOutlinePanel"), outlineCtx);
  outlineCtx.placeOutlinePanel();
  assert.equal(outlineClasses.has("hidden"), true, "outline hides when neither source nor preview is visible");
  assert.equal(outlineCtx.outlineVisible, true, "user outlineVisible preference is preserved");
  visibleTarget = "preview";
  outlineCtx.placeOutlinePanel();
  assert.equal(outlineClasses.has("hidden"), false, "outline reappears when preview becomes visible again");
  assert.equal(outlineCtx.outlinePanel.parentElement, previewMainRow, "outline docks into previewMainRow");
  assert.equal(renderCount, 1, "outline re-renders when restored from temporary hide");

  // Static contract checks for setLoadedMarkdown find reset and clearLoadedContent find close.
  const setLoadedSrc = extractFunction("setLoadedMarkdown");
  assert.match(setLoadedSrc, /disposeRegexFindWorker\(\)/, "setLoadedMarkdown disposes in-flight regex worker");
  assert.match(setLoadedSrc, /skipFindRefresh:\s*true/, "setLoadedMarkdown avoids premature find refresh before scrollTop reset");
  assert.match(setLoadedSrc, /refreshFindMatches\(/, "setLoadedMarkdown refreshes find bar cleanly after load");
  const clearLoadedSrc = extractFunction("clearLoadedContent");
  assert.match(clearLoadedSrc, /closeFindBar\(\)/, "clearLoadedContent closes open find bar on empty document");

  console.log("OK adversarial review regression guards");
}

// --- 3. Real headless Chromium tests (--chromium /path/to/chrome) ---
if (process.argv[2] === "--chromium") {
  assert.ok(process.argv[3], "missing chromium path after --chromium");
  const temp = mkdtempSync(join(tmpdir(), "md-find-"));
  try {
    const repoBrowserDir = dirname(htmlPath.pathname);
    symlinkSync(join(repoBrowserDir, "lib"), join(temp, "lib"));
    const copyPath = join(temp, "app.html");

    const runScenario = (name, fn) => {
      const driver = `<script>
window.addEventListener("load", () => {
  const report = document.createElement("pre");
  report.id = "find-test-report";
  document.body.appendChild(report);
  const done = (payload) => { report.textContent = JSON.stringify(payload); };
  Promise.resolve().then(${fn.toString()}).then(
    (data) => done({ ok: true, data }),
    (err) => done({ ok: false, error: err && err.stack ? err.stack : String(err) }),
  );
});
</script>`;
      writeFileSync(copyPath, html.replace("</body>", `${driver}</body>`));
      const dom = execFileSync(
        process.argv[3],
        [
          "--headless=new",
          "--no-sandbox",
          "--disable-gpu",
          "--allow-file-access-from-files",
          "--window-size=1280,820",
          "--virtual-time-budget=8000",
          "--dump-dom",
          pathToFileURL(copyPath).href,
        ],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
      );
      const match = dom.match(/<pre id="find-test-report">([\s\S]*?)<\/pre>/);
      assert.ok(match, `${name}: find-test-report missing`);
      const decoded = match[1]
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
      const parsed = JSON.parse(decoded);
      assert.equal(parsed.ok, true, `${name} failed: ${parsed.error}`);
      return parsed.data;
    };

    // Scenario A + B + C: Preview-only Ctrl+F, HTML immutability, 3x Next, math/button exclusion,
    // tab switch highlight cleanup, and preview -> source immediate Replace All
    const previewRes = runScenario("preview-find-and-replace-safety", async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const byId = (id) => document.getElementById(id);
      const filler = Array.from({ length: 18 }, (_, i) => `Filler line ${i + 1} with unrelated words.`).join("\n\n");
      const md = [
        "# Title **needle**",
        "",
        "Inline math $mathonly + x^2$ and button test:",
        "",
        "```js",
        "const sample = 1;",
        "```",
        "",
        filler,
        "",
        "Second paragraph with needle here.",
        "",
        filler,
        "",
        "Third paragraph with needle here.",
        "",
        filler,
        "",
        "Fourth paragraph with needle here.",
      ].join("\n");

      const source = byId("source");
      source.value = md;
      source.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(400);

      // Hide source pane -> preview-only mode
      byId("closeSourceBtn").click();
      await wait(120);

      const previewFindBtnVisible = !byId("openPreviewFindBtn").hidden;
      const preview = byId("preview");
      preview.scrollTop = 0;
      const htmlBefore = preview.innerHTML;

      // Press Ctrl+F in preview-only mode
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true, bubbles: true }));
      await wait(120);

      const barInPreview = byId("findReplaceBar").parentElement === byId("previewBody");
      const barVisible = !byId("findReplaceBar").classList.contains("hidden");
      const replaceHiddenInPreview = byId("replaceRow").classList.contains("hidden") && byId("showReplaceBtn").hidden;

      const findInput = byId("findInput");
      findInput.value = "needle";
      findInput.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(120);

      const count1 = byId("findCount").textContent;
      const htmlAfter = preview.innerHTML;
      const hasHighlightAPI = !!(window.CSS && CSS.highlights);
      const hasCurrentHighlight = hasHighlightAPI ? CSS.highlights.has("find-match-current") : true;
      const scroll1 = preview.scrollTop;

      // Press Next 3 times -> moves through matches 2, 3, 4
      byId("findNextBtn").click();
      await wait(80);
      const count2 = byId("findCount").textContent;
      const scroll2 = preview.scrollTop;

      byId("findNextBtn").click();
      await wait(80);
      const count3 = byId("findCount").textContent;
      const scroll3 = preview.scrollTop;

      byId("findNextBtn").click();
      await wait(80);
      const count4 = byId("findCount").textContent;
      const scroll4 = preview.scrollTop;

      // Math text must not match
      findInput.value = "mathonly";
      findInput.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(100);
      const mathCount = byId("findCount").textContent;

      // Code copy button text must not match
      const copyBtnText = (preview.querySelector(".code-copy-btn")?.textContent || "").trim();
      let buttonCount = "";
      if (copyBtnText) {
        findInput.value = copyBtnText;
        findInput.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(100);
        buttonCount = byId("findCount").textContent;
      }

      // Restore "needle" query, then switch to another tab and verify highlights are cleared
      findInput.value = "needle";
      findInput.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(100);
      const tabsBefore = document.querySelectorAll(".document-tab").length;
      byId("newDocumentTabBtn").click();
      await wait(120);
      const newTabSource = byId("source");
      // Put unrelated content in tab 2 so tab 2 has content
      byId("toggleSourceBtn").click();
      await wait(80);
      newTabSource.value = "# Other doc\n\nNothing matches here.";
      newTabSource.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(250);
      byId("closeSourceBtn").click();
      await wait(120);
      const highlightsClearedOnOtherTab = hasHighlightAPI
        ? (!CSS.highlights.has("find-match") && !CSS.highlights.has("find-match-current"))
        : true;

      // Switch back to tab 1, search "needle" in preview, then show source and immediately Replace All
      document.querySelectorAll(".document-tab-select")[0].click();
      await wait(200);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true, bubbles: true }));
      await wait(100);
      findInput.value = "needle";
      findInput.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(100);
      const previewMatchCountBeforeSwitch = byId("findCount").textContent;

      // Show source -> bar moves to editorBody and re-searches source text
      byId("toggleSourceBtn").click();
      await wait(120);
      const barBackInEditor = byId("findReplaceBar").parentElement === document.querySelector(".editor-body");
      byId("showReplaceBtn").click();
      await wait(80);
      byId("replaceInput").value = "REPLACED";
      byId("replaceAllBtn").click();
      await wait(120);
      const firstLineAfterReplace = byId("source").value.split("\n")[0];
      const remainingNeedleInSource = (byId("source").value.match(/needle/g) || []).length;

      return {
        previewFindBtnVisible,
        barInPreview,
        barVisible,
        replaceHiddenInPreview,
        htmlUnchanged: htmlBefore === htmlAfter,
        hasCurrentHighlight,
        count1,
        count2,
        count3,
        count4,
        scrollProgressed: scroll4 > scroll1 && scroll3 >= scroll2 && scroll4 >= scroll3,
        mathCount,
        copyBtnText,
        buttonCount,
        tabsBefore,
        highlightsClearedOnOtherTab,
        previewMatchCountBeforeSwitch,
        barBackInEditor,
        firstLineAfterReplace,
        remainingNeedleInSource,
      };
    });

    assert.equal(previewRes.previewFindBtnVisible, true, "preview find button appears when source is hidden");
    assert.equal(previewRes.barInPreview, true, "find bar docks inside previewBody");
    assert.equal(previewRes.barVisible, true, "Ctrl+F opens find bar in preview-only mode");
    assert.equal(previewRes.replaceHiddenInPreview, true, "replace row & toggle stay hidden in preview-only mode");
    assert.equal(previewRes.htmlUnchanged, true, "preview find does not mutate preview innerHTML");
    assert.equal(previewRes.hasCurrentHighlight, true, "CSS.highlights marks current preview match");
    assert.equal(previewRes.count1, "1/4");
    assert.equal(previewRes.count2, "2/4");
    assert.equal(previewRes.count3, "3/4");
    assert.equal(previewRes.count4, "4/4");
    assert.equal(previewRes.scrollProgressed, true, "Next advances preview scroll position through matches");
    assert.equal(previewRes.mathCount, "0/0", "math formula text is excluded from preview find");
    if (previewRes.copyBtnText) {
      assert.equal(previewRes.buttonCount, "0/0", "code copy button text is excluded from preview find");
    }
    assert.equal(previewRes.highlightsClearedOnOtherTab, true, "switching tabs clears previous preview highlights");
    assert.equal(previewRes.barBackInEditor, true, "showing source docks find bar back into editor-body");
    assert.equal(previewRes.firstLineAfterReplace, "# Title **REPLACED**", "Replace All after preview search preserves Markdown syntax");
    assert.equal(previewRes.remainingNeedleInSource, 0, "Replace All replaces all source occurrences cleanly");

    // Scenario D + E + F: Read-only hides only replace row, .txt hidden-source reveals editor, empty Untitled Ctrl+R prevents reload
    const edgeRes = runScenario("readonly-txt-empty-find", async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const byId = (id) => document.getElementById(id);

      // 1) Empty Untitled: Ctrl+R calls preventDefault and does NOT open find bar
      const ctrlR = new KeyboardEvent("keydown", { key: "r", ctrlKey: true, cancelable: true, bubbles: true });
      document.dispatchEvent(ctrlR);
      await wait(80);
      const emptyCtrlRPrevented = ctrlR.defaultPrevented;
      const emptyBarHidden = byId("findReplaceBar").classList.contains("hidden");

      // 2) Add content, open replace (Ctrl+H), then switch to read-only
      const source = byId("source");
      source.value = "alpha beta alpha";
      source.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(250);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, cancelable: true, bubbles: true }));
      await wait(100);
      const replaceOpenInEdit = !byId("replaceRow").classList.contains("hidden");

      byId("modeToggle").click();
      await wait(80);
      if (!byId("confirmOverlay").hidden) {
        byId("confirmOkBtn").click();
        await wait(80);
      }
      const barStillOpenInReadOnly = !byId("findReplaceBar").classList.contains("hidden");
      const replaceHiddenInReadOnly = byId("replaceRow").classList.contains("hidden") && byId("showReplaceBtn").hidden;
      byId("findInput").value = "alpha";
      byId("findInput").dispatchEvent(new Event("input", { bubbles: true }));
      await wait(80);
      const readOnlyCount = byId("findCount").textContent;
      byId("findCloseBtn").click();
      await wait(80);

      // 3) Simulate .txt with neither source nor preview visible (fileList visible, source hidden, preview hidden)
      byId("fileListPanel").classList.remove("panel-hidden");
      byId("editorPanel").classList.add("panel-hidden");
      byId("previewPanel").classList.add("panel-hidden");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true, bubbles: true }));
      await wait(120);
      const sourceRevealedForTxt = !byId("editorPanel").classList.contains("panel-hidden");
      const barOpenForTxt = !byId("findReplaceBar").classList.contains("hidden");

      return {
        emptyCtrlRPrevented,
        emptyBarHidden,
        replaceOpenInEdit,
        barStillOpenInReadOnly,
        replaceHiddenInReadOnly,
        readOnlyCount,
        sourceRevealedForTxt,
        barOpenForTxt,
      };
    });

    assert.equal(edgeRes.emptyCtrlRPrevented, true, "Ctrl+R on empty Untitled prevents page reload");
    assert.equal(edgeRes.emptyBarHidden, true, "Ctrl+R on empty Untitled does not open find bar");
    assert.equal(edgeRes.replaceOpenInEdit, true, "Ctrl+H opens replace row in edit mode");
    assert.equal(edgeRes.barStillOpenInReadOnly, true, "switching to read-only keeps find bar open");
    assert.equal(edgeRes.replaceHiddenInReadOnly, true, "switching to read-only hides replace row and toggle");
    assert.equal(edgeRes.readOnlyCount, "1/2", "find still counts matches in read-only mode");
    assert.equal(edgeRes.sourceRevealedForTxt, true, "Ctrl+F reveals source pane when neither source nor preview is visible");
    assert.equal(edgeRes.barOpenForTxt, true, "Ctrl+F opens find bar after revealing source pane");

    // Scenario G: Outline panel in preview-only mode, wrapped source, duplicate headings, and setext/blockquote headings
    const outlineRes = runScenario("outline-preview-and-wrapped-jump", async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const byId = (id) => document.getElementById(id);
      const longWrapped = Array.from({ length: 12 }, (_, i) => `Wrapped paragraph ${i + 1}: ` + "longword ".repeat(35)).join("\n\n");
      const md = [
        "Underlined Title",
        "================",
        "",
        "> ## Quoted Heading",
        "",
        "## Repeated",
        "",
        longWrapped,
        "",
        "## Repeated",
        "",
        longWrapped,
        "",
        "## Final Target",
        "",
        "End text.",
      ].join("\n");

      const source = byId("source");
      source.value = md;
      source.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(450);

      // 1) Open outline in edit+preview view, jump to Final Target with heavy line wrapping
      byId("outlineToggleBtn").click();
      await wait(120);
      const itemsEdit = Array.from(document.querySelectorAll("#outlineList .outline-item"));
      const finalBtnEdit = itemsEdit.find((b) => b.textContent.trim() === "Final Target");
      finalBtnEdit.click();
      await wait(120);
      const sourceScrollAfterWrappedJump = source.scrollTop;
      const sourceCaretAfterWrappedJump = source.selectionStart;
      const expectedFinalStart = md.indexOf("## Final Target");

      // 2) Switch to preview-only mode (hide source) -> outline moves into previewMainRow with width > 0
      byId("closeSourceBtn").click();
      await wait(150);
      const preview = byId("preview");
      preview.scrollTop = 0;
      const outlineRect = byId("outlinePanel").getBoundingClientRect();
      const outlineInPreview = byId("outlinePanel").parentElement === byId("previewMainRow");
      const sourceHiddenBeforeClick = byId("editorPanel").classList.contains("panel-hidden");

      // Click the 2nd "Repeated" heading in preview-only mode
      const itemsPreview = Array.from(document.querySelectorAll("#outlineList .outline-item"));
      const repeatedBtns = itemsPreview.filter((b) => b.textContent.trim() === "Repeated");
      const repeatedH2s = Array.from(preview.querySelectorAll("h2")).filter((h) => h.textContent.trim() === "Repeated");
      repeatedBtns[1].click();
      await wait(120);
      const sourceStillHiddenAfterRepeated = byId("editorPanel").classList.contains("panel-hidden");
      const secondRepeatedTopAfter = repeatedH2s[1].getBoundingClientRect().top - preview.getBoundingClientRect().top;
      const previewScrollAtSecondRepeated = preview.scrollTop;

      // Click "Final Target" in preview-only mode (with underlined + blockquote headings present!)
      const finalBtnPreview = itemsPreview.find((b) => b.textContent.trim() === "Final Target");
      finalBtnPreview.click();
      await wait(120);
      const sourceStillHiddenAfterFinal = byId("editorPanel").classList.contains("panel-hidden");
      const finalH2 = Array.from(preview.querySelectorAll("h2")).find((h) => h.textContent.trim() === "Final Target");
      const finalH2Rect = finalH2.getBoundingClientRect();
      const previewRect = preview.getBoundingClientRect();
      const finalVisibleInPreview = finalH2Rect.top >= previewRect.top - 5 && finalH2Rect.bottom <= previewRect.bottom + 5;
      const previewScrollAtFinal = preview.scrollTop;

      return {
        sourceScrollAfterWrappedJump,
        caretMatchedFinal: sourceCaretAfterWrappedJump === expectedFinalStart,
        outlineWidth: outlineRect.width,
        outlineInPreview,
        sourceHiddenBeforeClick,
        repeatedCount: repeatedBtns.length,
        sourceStillHiddenAfterRepeated,
        secondRepeatedNearTop: Math.abs(secondRepeatedTopAfter) < 40,
        previewScrollAtSecondRepeated,
        sourceStillHiddenAfterFinal,
        finalVisibleInPreview,
        previewScrollAtFinal,
      };
    });

    assert.equal(outlineRes.caretMatchedFinal, true, "outline jump moves source caret to wrapped heading");
    assert.ok(outlineRes.sourceScrollAfterWrappedJump > 200, "outline jump scrolls wrapped source to heading line");
    assert.equal(outlineRes.outlineInPreview, true, "outline panel relocates into previewMainRow when source is hidden");
    assert.ok(outlineRes.outlineWidth > 100, `outline panel has visible width in preview-only mode (got ${outlineRes.outlineWidth})`);
    assert.equal(outlineRes.repeatedCount, 2, "both duplicate headings appear in outline");
    assert.equal(outlineRes.sourceStillHiddenAfterRepeated, true, "clicking outline in preview-only mode does not reveal source");
    assert.equal(outlineRes.secondRepeatedNearTop, true, "clicking 2nd duplicate heading scrolls preview to the 2nd occurrence");
    assert.equal(outlineRes.sourceStillHiddenAfterFinal, true, "clicking heading with setext/blockquote headings stays in preview-only mode");
    assert.equal(outlineRes.finalVisibleInPreview, true, "Final Target heading is scrolled into view in preview-only mode");
    assert.ok(outlineRes.previewScrollAtFinal > outlineRes.previewScrollAtSecondRepeated, "Final Target scrolls further than 2nd Repeated");

    console.log("OK chromium preview/read-only find and outline tests");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

console.log("OK browser find tests");
