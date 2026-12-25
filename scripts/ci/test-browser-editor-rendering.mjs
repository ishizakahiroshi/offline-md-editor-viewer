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
