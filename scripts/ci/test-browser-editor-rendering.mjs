// Editor line rendering, virtualized line numbers, mirror layer focusability,
// and (with --chromium) real-DOM wrapped line alignment across widths/resizes.
//
// Usage: node scripts/ci/test-browser-editor-rendering.mjs [--chromium /path/to/chrome]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const html = readFileSync(new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url), "utf8");

function extractFunction(name) {
  let start = html.indexOf(`      function ${name}(`);
  if (start < 0) start = html.indexOf(`      async function ${name}(`);
  assert.ok(start >= 0, `function exists: ${name}`);
  const end = html.indexOf("\n      }\n", start);
  assert.ok(end > start, `unterminated function: ${name}`);
  return html.slice(start, end + "\n      }\n".length);
}

// --- 1. Static CSS & structure contracts --------------------------------------------

for (const selector of [".source-highlight", ".source-find-highlight", ".source-selection-mirror"]) {
  const idx = html.indexOf(`    ${selector} {`);
  assert.ok(idx >= 0, `${selector} CSS block exists`);
  const block = html.slice(idx, html.indexOf("}", idx));
  assert.match(block, /overflow:\s*hidden;/, `${selector} uses overflow:hidden so keyboard Tab never stops on mirror layers`);
}
assert.ok(!html.includes("function getMeasuredLineHeights("), "getMeasuredLineHeights is removed");
assert.match(
  html,
  /\.source-scroll-shell\.syntax-highlight-on\.find-highlight-on #source \{[^}]*color:\s*transparent !important;/,
  "find transparency applies only when the highlight layer is active"
);

// --- 2. Per-line highlighter state transitions --------------------------------------
{
  const ctx = vm.createContext({ RegExp, String, Array, Object, Math });
  for (const name of [
    "escapeHtml", "mdSourceSpan", "highlightMarkdownInline",
    "highlightMarkdownLine", "highlightMarkdownSourceLine", "highlightMarkdownSource",
  ]) {
    vm.runInContext(extractFunction(name), ctx);
  }
  const s0 = { inCodeFence: false, fenceChar: "" };
  const r1 = ctx.highlightMarkdownSourceLine("# Heading", s0);
  assert.equal(r1.inCodeFence, false);
  assert.match(r1.html, /md-src-heading/);

  const r2 = ctx.highlightMarkdownSourceLine("```js", r1);
  assert.equal(r2.inCodeFence, true);
  assert.equal(r2.fenceChar, "`");
  assert.match(r2.html, /md-src-code/);

  // Tilde fence inside backtick fence stays inside backtick fence.
  const r3 = ctx.highlightMarkdownSourceLine("~~~", r2);
  assert.equal(r3.inCodeFence, true);
  assert.equal(r3.fenceChar, "`");
  assert.match(r3.html, /md-src-code/);

  // Closing backtick fence exits code fence.
  const r4 = ctx.highlightMarkdownSourceLine("```", r3);
  assert.equal(r4.inCodeFence, false);
  assert.equal(r4.fenceChar, "");

  const r5 = ctx.highlightMarkdownSourceLine("**bold**", r4);
  assert.equal(r5.inCodeFence, false);
  assert.match(r5.html, /md-src-strong/);

  console.log("OK per-line Markdown syntax state transitions");
}

// --- 3. Virtualized line numbers & selection range in VM ----------------------------
{
  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => (force === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (force ? set.add(c) : set.delete(c))),
    };
  }
  function makeEl(tag = "div") {
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      dataset: {},
      style: { setProperty(k, v) { this[k] = v; } },
      children: [],
      textContent: "",
      classList: makeClassList(),
      appendChild(child) {
        if (child && child._isFragment) {
          this.children.push(...child.children);
          child.children = [];
        } else {
          this.children.push(child);
        }
        return child;
      },
      replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) this.appendChild(n);
      },
      querySelectorAll() { return this.children; },
      getBoundingClientRect() { return this._rect || { top: 0, bottom: 26, height: 26 }; },
    };
    return el;
  }

  const lineNumberTrack = makeEl("div");
  const sourceHighlight = makeEl("pre");
  sourceHighlight.clientHeight = 700;
  const sourceScrollShell = { classList: makeClassList(["syntax-highlight-on"]), style: { setProperty() {} } };
  const source = {
    value: "",
    clientHeight: 700,
    scrollTop: 0,
    scrollLeft: 0,
    focus() {},
    setSelectionRange() {},
  };

  const ctx = vm.createContext({
    Array, Number, Math, String,
    source,
    sourceHighlight,
    sourceScrollShell,
    lineNumberTrack,
    document: {
      createElement: (tag) => makeEl(tag),
      createDocumentFragment: () => ({ _isFragment: true, children: [], appendChild(c) { this.children.push(c); } }),
    },
    getComputedStyle: () => ({ paddingTop: "16px", lineHeight: "26px", fontSize: "16px" }),
    t: (_g, k) => k,
    setUiTooltip() {},
  });
  vm.runInContext(`
    let lineRanges = [];
    let selectedLineRange = null;
    let renderedLineNumberStart = -1;
    let renderedLineNumberEnd = -1;
    let renderedLineNumberCount = 0;
  `, ctx);
  for (const name of [
    "getSourceLineHeightPx", "getLineRanges", "hasMeasuredSourceLines",
    "getLineTop", "getLineHeight", "getTotalSourceContentHeight",
    "findLineIndexAtContentY", "applySelectedLineNumbers",
    "syncVisibleLineNumbers", "renderLineNumbers",
    "getLineRangeForSelection", "setLineSelection", "clearLineSelection",
  ]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  // Build 5,600 lines where every 10th line wraps to 3x height (78px).
  const lines = [];
  let y = 16;
  for (let i = 0; i < 5600; i += 1) {
    lines.push(`Line ${i + 1}`);
    const row = makeEl("div");
    const h = i % 10 === 0 ? 78 : 26;
    row._rect = { top: y, bottom: y + h, height: h };
    y += h;
    sourceHighlight.children.push(row);
  }
  source.value = lines.join("\n");
  ctx.lineRanges = ctx.getLineRanges(source.value);
  ctx.renderLineNumbers(ctx.lineRanges);
  assert.ok(lineNumberTrack.children.length > 0 && lineNumberTrack.children.length <= 200,
    `virtualized gutter renders <= 200 elements (got ${lineNumberTrack.children.length})`);
  assert.equal(lineNumberTrack.children[0].dataset.line, "1");

  // Select line 5595 before scrolling down; selection must survive virtualization when scrolling there.
  ctx.setLineSelection(5595, 5597);
  source.scrollTop = y - 600;
  ctx.syncVisibleLineNumbers(false);
  assert.ok(lineNumberTrack.children.length <= 200, "still <= 200 elements at bottom");
  assert.equal(lineNumberTrack.children.at(-1).dataset.line, "5600", "renders last line at bottom");
  const line5596 = lineNumberTrack.children.find((el) => el.dataset.line === "5596");
  assert.ok(line5596 && line5596.classList.contains("is-selected"), "selected range persists across virtual scroll");
  console.log("OK virtualized line numbers and range selection");
}

// --- 3b. Incremental highlight diffing, fence propagation & deferred metrics --------
{
  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (f ? set.add(c) : set.delete(c))),
    };
  }
  function makeNode(tag = "div") {
    const node = {
      tagName: tag.toUpperCase(),
      className: "",
      parentNode: null,
      children: [],
      _text: "",
      _html: "",
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this._html = ""; this.children = []; },
      get innerHTML() { return this._html; },
      set innerHTML(v) {
        this._html = String(v);
        // Strip tags and unescape basic entities so textContent reflects visible text.
        this._text = this._html
          .replace(/<[^>]+>/g, "")
          .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
        this.children = [];
      },
      appendChild(child) {
        if (child && child._isFragment) {
          for (const c of child.children) { c.parentNode = this; this.children.push(c); }
          child.children = [];
        } else {
          if (child && child.tagName === "BR") { this._text = ""; }
          if (child) { child.parentNode = this; this.children.push(child); }
        }
        return child;
      },
      insertBefore(child, ref) {
        const idx = ref ? this.children.indexOf(ref) : -1;
        const items = child && child._isFragment ? child.children.splice(0) : [child];
        for (const c of items) c.parentNode = this;
        if (idx >= 0) this.children.splice(idx, 0, ...items);
        else this.children.push(...items);
        return child;
      },
      replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) this.appendChild(n);
      },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
    };
    return node;
  }

  const sourceHighlight = makeNode("pre");
  const sourceScrollShell = { classList: makeClassList() };
  const ctx = vm.createContext({
    Array, String, Number, Math, RegExp, Object,
    sourceHighlight,
    sourceScrollShell,
    fileState: { viewMode: "markdown" },
    SOURCE_HIGHLIGHT_SOFT_LIMIT_CHARS: 120000,
    SOURCE_HIGHLIGHT_SOFT_LIMIT_LINE_CHARS: 4000,
    document: {
      createElement: (tag) => makeNode(tag),
      createDocumentFragment: () => ({ _isFragment: true, children: [], appendChild(c) { this.children.push(c); } }),
    },
    updateSourceScrollChrome() {},
    updateFindHighlight() {},
  });
  vm.runInContext(`
    const SOURCE_HIGHLIGHT_LAYER_LIMIT_CHARS = 300000;
    let lineRanges = [];
    let sourceHighlightLineMode = "off";
    let sourceLineFenceStates = [];
  `, ctx);
  for (const name of [
    "escapeHtml", "getLineRanges", "mdSourceSpan", "highlightMarkdownInline",
    "highlightMarkdownLine", "highlightMarkdownSourceLine",
    "setSourceLineElementContent", "createSourceLineElement",
    "renderSourceHighlight", "updateSourceHighlightIncremental",
  ]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  const layerText = () => sourceHighlight.children.map((el) => el.textContent).join("\n");
  const editTo = (nextText) => {
    const prev = ctx.lineRanges;
    const next = ctx.getLineRanges(nextText);
    ctx.lineRanges = next;
    return ctx.updateSourceHighlightIncremental(nextText, prev, next);
  };

  // Initial render and edits at start, middle, end, newline add/remove, paste, replace-all.
  const initial = "# Title\nbody **bold**\nend";
  ctx.lineRanges = ctx.getLineRanges(initial);
  ctx.renderSourceHighlight(initial);
  assert.equal(layerText(), initial);

  for (const next of [
    "X# Title\nbody **bold**\nend",
    "X# Title\nbody **bold** mid\nend",
    "X# Title\nbody **bold** mid\nend!",
    "X# Title\n\nbody **bold** mid\nnew line\nend!",
    "X# Title\nbody **bold** mid\nend!",
    "pasted1\npasted2\npasted3\nend!",
    "replaced\nreplaced\nreplaced\nreplaced",
  ]) {
    editTo(next);
    assert.equal(layerText(), next, "incremental layer text matches source after edit");
  }

  // Code fence propagation: adding ``` turns subsequent lines into code; removing restores headings/bold.
  const fenceDoc = "intro\n# Heading\n**bold**\nafter";
  ctx.lineRanges = ctx.getLineRanges(fenceDoc);
  ctx.renderSourceHighlight(fenceDoc);
  assert.match(sourceHighlight.children[1].innerHTML, /md-src-heading/);
  assert.match(sourceHighlight.children[2].innerHTML, /md-src-strong/);

  editTo("intro\n```\n# Heading\n**bold**\nafter");
  assert.match(sourceHighlight.children[2].innerHTML, /md-src-code/, "adding opening fence highlights downstream heading as code");
  assert.match(sourceHighlight.children[3].innerHTML, /md-src-code/, "adding opening fence highlights downstream bold as code");

  editTo("intro\n# Heading\n**bold**\nafter");
  assert.match(sourceHighlight.children[1].innerHTML, /md-src-heading/, "removing fence restores heading highlight");
  assert.match(sourceHighlight.children[2].innerHTML, /md-src-strong/, "removing fence restores bold highlight");

  // 5,600-line doc (<= 120k so syntax mode active): editing 1 char touches only 1 line!
  const manyLines = Array.from({ length: 5600 }, (_, i) => `L${i + 1} **b**`);
  const doc5600 = manyLines.join("\n");
  assert.ok(doc5600.length <= 120000);
  ctx.lineRanges = ctx.getLineRanges(doc5600);
  ctx.renderSourceHighlight(doc5600);
  manyLines[2800] = "L2801 **bold**";
  const touched = editTo(manyLines.join("\n"));
  assert.equal(touched, 1, `single-char edit in 5,600-line doc touches 1 line (got ${touched})`);
  assert.equal(sourceHighlight.children[2800].textContent, "L2801 **bold**");
  console.log("OK incremental highlight diffing and fence propagation");
}

// --- 3c. Deferred metrics tab-switch cancellation & rapid replace guard -------------
{
  const timers = new Map();
  let nextTimer = 1;
  const deferredAppliedTo = [];
  const docA = { id: "doc-a", closed: false, metricsGeneration: 0, text: "foo bar foo", unsaved: false, readOnly: false, hasContent: true, undoStack: [], redoStack: [] };
  const docB = { id: "doc-b", closed: false, metricsGeneration: 0, text: "other", unsaved: false, readOnly: false, hasContent: true, undoStack: [], redoStack: [] };
  const docs = new Map([["doc-a", docA], ["doc-b", docB]]);

  const ctx = vm.createContext({
    Array, String, Number, Math, Object,
    activeDocumentId: "doc-a",
    deferredMetricsTimer: null,
    DEFERRED_METRICS_DEBOUNCE_MS: 150,
    source: {
      value: "foo bar foo",
      selectionStart: 0,
      selectionEnd: 0,
      setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },
    },
    findInput: { value: "foo" },
    replaceInput: { value: "baz" },
    findRegexToggle: { checked: false },
    findState: { matches: [], currentIndex: -1, error: "", capped: false, pending: false },
    getDocumentState: (id = ctx.activeDocumentId) => docs.get(id) || null,
    fileState: docA,
    isFindBarOpen: () => true,
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    refreshFindMatches(pos) {
      const q = ctx.findInput.value;
      const text = ctx.source.value;
      const matches = [];
      let idx = text.indexOf(q);
      while (idx >= 0) {
        matches.push({ start: idx, end: idx + q.length, text: q });
        idx = text.indexOf(q, idx + q.length);
      }
      ctx.findState.matches = matches;
      const next = matches.findIndex((m) => m.start >= pos);
      ctx.findState.currentIndex = matches.length ? (next >= 0 ? next : 0) : -1;
    },
    updateByteCountStatus() { deferredAppliedTo.push(ctx.activeDocumentId); },
    updateTextMetrics() {},
    scheduleOutlineRefresh() {},
    updateEofMarker() {},
    updateScrollSyncAnchors() {},
    applySourceTextChange(nextText, s, e) {
      ctx.source.value = nextText;
      ctx.source.setSelectionRange(s, e);
      // Simulate immediate clear of stale find matches done by runSourceChangePipeline.
      ctx.findState.matches = [];
      ctx.findState.currentIndex = -1;
    },
  });
  for (const name of ["scheduleDeferredEditorMetrics", "getReplacementForMatch", "replaceCurrentMatch"]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  // Schedule deferred metrics on doc-a, then switch to doc-b before 150ms elapses.
  ctx.scheduleDeferredEditorMetrics();
  ctx.activeDocumentId = "doc-b";
  for (const fn of Array.from(timers.values())) fn();
  assert.equal(deferredAppliedTo.length, 0, "switching tabs within 150ms drops previous document's deferred metrics");

  // Rapid replace right after typing (when findState.matches is empty) re-searches fresh matches cleanly.
  ctx.activeDocumentId = "doc-a";
  ctx.source.value = "XX foo YY foo ZZ";
  ctx.source.setSelectionRange(0, 0);
  ctx.findState.matches = [];
  ctx.findState.currentIndex = -1;
  ctx.replaceCurrentMatch();
  assert.equal(ctx.source.value, "XX baz YY foo ZZ", "first rapid replace hits exact first match");
  ctx.replaceCurrentMatch();
  assert.equal(ctx.source.value, "XX baz YY baz ZZ", "second rapid replace within 150ms re-searches and replaces second match");
  ctx.replaceCurrentMatch();
  assert.equal(ctx.source.value, "XX baz YY baz ZZ", "third rapid replace does nothing when no matches remain");
  console.log("OK deferred metrics cancellation and rapid replace safety");
}

// --- 3d. Regression guards: regex worker invalidation, same-tab reload, regex moveFindSelection ---
{
  const timers = new Map();
  let nextTimer = 1;
  let disposedWorkers = 0;
  let clearedLineSelection = 0;
  const byteUpdates = [];
  const refreshCalls = [];
  const docA = { id: "doc-a", closed: false, metricsGeneration: 0, renderGeneration: 0, text: "abc foo", unsaved: true, readOnly: false, hasContent: true, undoStack: [], redoStack: [] };
  const shellClasses = new Set(["find-highlight-on", "replace-preview-on"]);

  const ctx = vm.createContext({
    Array, String, Number, Math, Object,
    activeDocumentId: "doc-a",
    deferredMetricsTimer: null,
    DEFERRED_METRICS_DEBOUNCE_MS: 150,
    findGeneration: 5,
    regexFindRequestId: 9,
    sourceIsComposing: false,
    sourceCompositionChanged: false,
    lineRanges: [{ start: 0, end: 7, text: "abc foo" }],
    source: { value: "XXXXabc foo", selectionStart: 4, selectionEnd: 4 },
    sourceFindHighlight: { textContent: "old" },
    sourceScrollShell: { classList: { remove: (c) => shellClasses.delete(c), contains: (c) => shellClasses.has(c) } },
    totalLinesStatus: { textContent: "" },
    findInput: { value: "foo" },
    findRegexToggle: { checked: true },
    findState: { matches: [{ start: 4, end: 7, text: "foo" }], currentIndex: 0, error: "err", capped: true, pending: true },
    fileState: docA,
    getDocumentState: (id = ctx.activeDocumentId) => (id === "doc-a" ? docA : null),
    prepareSourceChange: () => true,
    renderSaveState() {},
    scheduleDocumentDraftSave() {},
    clearLineSelection() { clearedLineSelection += 1; },
    disposeRegexFindWorker() { disposedWorkers += 1; },
    isFindBarOpen: () => true,
    updateEditorMetricsImmediate() {},
    scheduleMirroredSelectionUpdate() {},
    scheduleSourceRender() {},
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    getLineRanges: (t) => [{ start: 0, end: t.length, text: t }],
    renderSourceHighlight() {},
    renderLineNumbers() {},
    updateScrollSyncAnchors() {},
    updateByteCountStatus: (t) => { byteUpdates.push(t); },
    updateTextMetrics() {},
    scheduleOutlineRefresh() {},
    updateSourceScrollChrome() {},
    updateEofMarker() {},
    refreshFindMatches: (pos, preserve) => { refreshCalls.push({ pos, preserve }); ctx.findState.pending = true; },
    updateFindCount() {},
    t: (_g, k) => k,
  });
  for (const name of ["scheduleDeferredEditorMetrics", "runSourceChangePipeline", "updateEditorMetrics", "moveFindSelection"]) {
    vm.runInContext(extractFunction(name), ctx);
  }

  // Editing invalidates in-flight regex worker, clears pending/error, clears replace-preview-on, and clears line selection.
  ctx.runSourceChangePipeline();
  assert.equal(ctx.findGeneration, 6, "edit increments findGeneration");
  assert.equal(ctx.regexFindRequestId, 10, "edit increments regexFindRequestId");
  assert.equal(disposedWorkers, 1, "edit disposes in-flight regex worker");
  assert.equal(ctx.findState.pending, false, "edit resets findState.pending");
  assert.equal(ctx.findState.error, "", "edit resets findState.error");
  assert.equal(shellClasses.has("replace-preview-on"), false, "edit removes replace-preview-on while highlight is cleared");
  assert.equal(clearedLineSelection, 1, "edit clears gutter line selection");

  // Same-tab full updateEditorMetrics cancels the pending deferred timer so stale metrics never overwrite.
  const staleTimers = Array.from(timers.values());
  ctx.source.value = "short";
  ctx.updateEditorMetrics();
  assert.equal(timers.size, 0, "updateEditorMetrics cancels deferredMetricsTimer");
  for (const fn of staleTimers) fn();
  assert.deepEqual(byteUpdates, ["short"], "stale deferred callback is ignored after updateEditorMetrics");

  // moveFindSelection in regex mode right after edit passes preserveSourceSelection=false so match selects on completion.
  ctx.findState.matches = [];
  ctx.findState.pending = false;
  ctx.moveFindSelection(1);
  assert.equal(refreshCalls.length, 1);
  assert.equal(refreshCalls[0].preserve, false, "regex moveFindSelection requests selection on async completion");
  console.log("OK regex invalidation, same-tab metrics cancellation, and regex moveFindSelection");
}

// --- 4. Real Chromium layout tests (--chromium /path/to/chrome) ---------------------
if (process.argv[2] === "--chromium") {
  assert.ok(process.argv[3], "missing chromium path after --chromium");
  const temp = mkdtempSync(join(tmpdir(), "md-render-"));
  try {
    cpSync(new URL("../../apps/browser/lib/", import.meta.url), join(temp, "lib"), { recursive: true });
    const runScenario = (viewportW, viewportH, scenarioFn) => {
      const anchor = "      if (!supportsFsAccess) {";
      const idx = html.lastIndexOf(anchor);
      assert.ok(idx >= 0, "injection anchor exists");
      const wrapped = `
        (${scenarioFn.toString()})().then(() => {
          document.documentElement.dataset.renderTest = "passed";
        }, (err) => {
          document.documentElement.dataset.renderTest = "FAIL: " + (err && err.message ? err.message : String(err));
        });
      `;
      const fixture = join(temp, `render-${viewportW}x${viewportH}.html`);
      writeFileSync(fixture, html.slice(0, idx) + wrapped + html.slice(idx));
      const run = spawnSync(process.argv[3], [
        "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--no-default-browser-check",
        `--window-size=${viewportW},${viewportH}`,
        "--user-data-dir=" + join(temp, `profile-${viewportW}`),
        "--dump-dom", "--virtual-time-budget=8000",
        pathToFileURL(fixture).href,
      ], { encoding: "utf8", maxBuffer: 64_000_000, timeout: 90_000 });
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr.slice(-500));
      const result = /<html\b[^>]*data-render-test="([^"]+)"/.exec(run.stdout)?.[1];
      assert.equal(result, "passed", `Chromium ${viewportW}x${viewportH}: ${result}`);
    };

    const alignmentScenario = async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const raf = () => wait(32);
      const check = (cond, msg) => { if (!cond) throw new Error(msg); };
      function assertAlignment(label) {
        const rows = Array.from(lineNumberTrack.querySelectorAll(".line-number"));
        check(rows.length > 0, label + ": line numbers exist");
        const gutterRect = lineNumberGutter.getBoundingClientRect();
        let checked = 0;
        for (const numEl of rows) {
          const lineIdx = Number(numEl.dataset.line) - 1;
          const lineEl = sourceHighlight.children[lineIdx];
          check(!!lineEl, label + ": matching source-line exists for " + (lineIdx + 1));
          const numRect = numEl.getBoundingClientRect();
          const lineRect = lineEl.getBoundingClientRect();
          if (numRect.bottom < gutterRect.top || numRect.top > gutterRect.bottom) continue;
          const diff = Math.abs(numRect.top - lineRect.top);
          check(diff < 1, label + ": line " + (lineIdx + 1) + " misaligned by " + diff.toFixed(2) + "px");
          checked += 1;
        }
        check(checked >= 3, label + ": checked at least 3 visible lines (checked " + checked + ")");
      }

      // Build document with long wrapped lines, Tabs, and consecutive empty lines.
      const docLines = [
        "# Wrapped Alignment Document",
        "",
        "",
        "\tIndented with tab and a very long wrapped sentence that will definitely wrap across multiple visual lines at both 1440px and 1366px widths even when the preview pane is closed or open.",
        "\t\tDouble tab line with extra words to force wrapping across at least two or three visual rows in the source editor panel for strict pixel measurement.",
        "",
        "",
        "",
      ];
      for (let i = 1; i <= 45; i += 1) {
        docLines.push("Paragraph " + i + ": " + "longword_segment_".repeat(12) + " end of line " + i);
        if (i % 5 === 0) docLines.push("", "");
      }
      source.value = docLines.join("\n");
      fileState.viewMode = "markdown";
      fileState.hasContent = true;
      updateEditorMetrics();
      await raf();
      assertAlignment("initial open");

      // Scroll halfway and check alignment.
      source.scrollTop = Math.floor(source.scrollHeight / 2);
      source.dispatchEvent(new Event("scroll"));
      await raf();
      assertAlignment("scrolled middle");
      source.scrollTop = 0;
      source.dispatchEvent(new Event("scroll"));
      await raf();

      // Open outline panel.
      outlineToggleBtn.click();
      await raf();
      await wait(60);
      assertAlignment("after opening outline");

      // Drag the real #splitter 150px to the left.
      const splitterEl = document.getElementById("splitter");
      const spRect = splitterEl.getBoundingClientRect();
      splitterEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: spRect.left + 4, clientY: spRect.top + 40 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: spRect.left - 146, clientY: spRect.top + 40 }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: spRect.left - 146, clientY: spRect.top + 40 }));
      await raf();
      assertAlignment("after 150px splitter drag");

      // Close preview pane.
      cardVisibility.preview = false;
      updateCardLayout();
      await raf();
      await wait(60);
      assertAlignment("after closing preview");
      cardVisibility.preview = true;
      updateCardLayout();
      await raf();

      // Wrap-off horizontal scroll width check: sourceHighlight must scroll as far right as source.
      wrapEnabled = false;
      wrapToggle.checked = false;
      applyWrapMode();
      source.value = "short\n" + "horizontal_scroll_check_".repeat(40);
      updateEditorMetrics();
      await raf();
      const maxSourceScrollLeft = source.scrollWidth - source.clientWidth;
      source.scrollLeft = maxSourceScrollLeft;
      source.dispatchEvent(new Event("scroll"));
      await raf();
      check(Math.abs(sourceHighlight.scrollLeft - source.scrollLeft) <= 2,
        "wrap-off scrollLeft tracks source (diff=" + Math.abs(sourceHighlight.scrollLeft - source.scrollLeft) + ")");
      wrapEnabled = true;
      wrapToggle.checked = true;
      applyWrapMode();
      await raf();

      // Mirror layers must have overflow:hidden and not be tabbable.
      for (const id of ["sourceHighlight", "sourceFindHighlight", "sourceSelectionMirror"]) {
        const el = document.getElementById(id);
        const st = getComputedStyle(el);
        check(st.overflowX === "hidden" && st.overflowY === "hidden", id + " must have overflow:hidden");
        check(el.tabIndex < 0, id + " must not have positive/zero tabIndex");
      }

      // 5,600-line document virtualization check.
      const bigLines = [];
      for (let i = 1; i <= 5600; i += 1) bigLines.push("Line " + i + " sample markdown text");
      source.value = bigLines.join("\n");
      updateEditorMetrics();
      await raf();
      const countTop = lineNumberTrack.querySelectorAll(".line-number").length;
      check(countTop > 0 && countTop <= 200, "5600-line doc creates <= 200 line-number elements at top (got " + countTop + ")");
      source.scrollTop = source.scrollHeight;
      source.dispatchEvent(new Event("scroll"));
      await raf();
      const bottomNums = Array.from(lineNumberTrack.querySelectorAll(".line-number"), (el) => Number(el.dataset.line));
      check(bottomNums.length <= 200, "5600-line doc creates <= 200 line-number elements at bottom");
      check(bottomNums.includes(5600), "scrolling to bottom renders line 5600");
      for (let k = 1; k < bottomNums.length; k += 1) {
        check(bottomNums[k] === bottomNums[k - 1] + 1, "no gap in rendered line numbers at bottom");
      }

      // Search visibility in .txt, >120,000 chars, and >300,000 chars.
      findReplaceBar.classList.remove("hidden");
      findInput.value = "needle";
      const assertTextVisible = (label, expectLayer) => {
        const hasLayer = sourceScrollShell.classList.contains("syntax-highlight-on");
        check(hasLayer === expectLayer, label + ": expected syntax-highlight-on=" + expectLayer);
        if (expectLayer) {
          check(getComputedStyle(sourceHighlight).display === "block", label + ": sourceHighlight visible");
          check(sourceHighlight.children.length > 0, label + ": sourceHighlight populated");
        } else {
          const col = getComputedStyle(source).color;
          check(col !== "rgba(0, 0, 0, 0)" && col !== "transparent", label + ": #source text stays visible when layer off (" + col + ")");
        }
      };

      // Case A: .txt (plain viewMode)
      fileState.viewMode = "plain";
      source.value = "plain text with needle here\nsecond line";
      updateEditorMetrics();
      refreshFindMatches(0);
      await raf();
      assertTextVisible(".txt search", true);

      // Case B: > 120,000 chars
      fileState.viewMode = "markdown";
      source.value = ("needle line padding text 0123456789\n").repeat(3600);
      check(source.value.length > 120000 && source.value.length <= 300000, "doc B in 120k..300k range");
      updateEditorMetrics();
      refreshFindMatches(0);
      await raf();
      assertTextVisible(">120k search", true);

      // Case C: > 300,000 chars
      source.value = ("needle giant doc line padding text 0123456789\n").repeat(7000);
      check(source.value.length > 300000, "doc C > 300k");
      updateEditorMetrics();
      refreshFindMatches(0);
      await raf();
      assertTextVisible(">300k search", false);
    };

    runScenario(1440, 900, alignmentScenario);
    console.log("OK Chromium editor rendering alignment (1440x900)");
    runScenario(1366, 768, alignmentScenario);
    console.log("OK Chromium editor rendering alignment (1366x768)");
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
