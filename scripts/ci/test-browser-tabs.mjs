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
const readmeEn = fs.readFileSync(new URL("../../README.md", import.meta.url), "utf8");
const readmeJa = fs.readFileSync(new URL("../../README.ja.md", import.meta.url), "utf8");

function extractFunction(name) {
  const start = html.indexOf(`      function ${name}(`);
  assert.notEqual(start, -1, `function not found: ${name}`);
  const end = html.indexOf("\n      }\n", start);
  assert.notEqual(end, -1, `function end not found: ${name}`);
  return html.slice(start, end + "\n      }\n".length);
}

// --- 1. Static & 4-way README contracts ---
assert.match(html, /function scrollActiveDocumentTabIntoView\(/, "scrollActiveDocumentTabIntoView exists");
assert.match(html, /function isUntouchedEmptyUntitledDocument\(/, "isUntouchedEmptyUntitledDocument exists");
assert.match(html, /function getNextUnusedUntitledNumber\(/, "getNextUnusedUntitledNumber exists");
assert.doesNotMatch(
  html.slice(html.indexOf("      function selectDocumentTab("), html.indexOf("      function createUntitledDocument(")),
  /scrollIntoView\(/,
  "selectDocumentTab no longer uses scrollIntoView"
);
assert.ok(readmeEn.includes("untouched empty untitled tab"), "README.md mentions untitled reuse");
assert.ok(html.includes("untouched empty untitled tab"), "embedded README_EN mentions untitled reuse");
assert.ok(readmeJa.includes("空のままの無題タブがあれば、それを再利用します"), "README.ja.md mentions untitled reuse");
assert.ok(html.includes("空のままの無題タブがあれば、それを再利用します"), "embedded README_JA mentions untitled reuse");

// --- 2. VM unit tests: close neighbor, untitled numbering & reuse predicate ---
{
  const documentStates = new Map();
  let activeDocumentId = null;
  let nextDocumentId = 1;
  const activated = [];
  const ctx = vm.createContext({
    Map, Set, Array, Math, Number, Boolean, Object,
    documentStates,
    get activeDocumentId() { return activeDocumentId; },
    set activeDocumentId(v) { activeDocumentId = v; },
    get nextDocumentId() { return nextDocumentId; },
    set nextDocumentId(v) { nextDocumentId = v; },
    source: { value: "" },
    createDocumentState: (id, overrides = {}) => ({
      id,
      name: "",
      handle: null,
      buffer: null,
      directoryEntryPath: "",
      readOnly: false,
      unsaved: false,
      loading: false,
      loadGeneration: 0,
      renderGeneration: 0,
      text: "",
      closed: false,
      undoStack: [],
      redoStack: [],
      untitledNumber: 1,
      ...overrides,
    }),
    getDocumentState: (id = activeDocumentId) => documentStates.get(id) || null,
    activateDocumentState: (id) => {
      activeDocumentId = id;
      activated.push(id);
      return true;
    },
    renderDocumentTabs: () => {},
  });
  const code = [
    extractFunction("getNextUnusedUntitledNumber"),
    extractFunction("addDocumentState"),
    extractFunction("closeDocumentState"),
    extractFunction("isUntouchedEmptyUntitledDocument"),
  ].join("\n");
  vm.runInContext(
    `${code}\nthis.api = { getNextUnusedUntitledNumber, addDocumentState, closeDocumentState, isUntouchedEmptyUntitledDocument };`,
    ctx
  );

  // Close 3rd of 5 -> moves to 4th; close 5th -> moves to 4th
  const docs = [1, 2, 3, 4, 5].map((n) => ctx.api.addDocumentState({ name: `doc-${n}.md` }));
  // Named documents do not consume untitled numbers
  assert.equal(ctx.api.getNextUnusedUntitledNumber(), 1, "named docs do not advance untitled numbering");
  activeDocumentId = docs[2].id; // 3rd
  ctx.api.closeDocumentState(docs[2].id);
  assert.equal(activeDocumentId, docs[3].id, "closing 3rd of 5 activates 4th (right neighbor)");
  activeDocumentId = docs[4].id; // 5th (last)
  ctx.api.closeDocumentState(docs[4].id);
  assert.equal(activeDocumentId, docs[3].id, "closing last tab activates 4th (left neighbor)");

  // Smallest unused untitled number
  const u1 = ctx.api.addDocumentState({ name: "" });
  const u2 = ctx.api.addDocumentState({ name: "" });
  assert.equal(u1.untitledNumber, 1, "first untitled gets 1");
  assert.equal(u2.untitledNumber, 2, "second untitled gets 2");
  ctx.api.closeDocumentState(u1.id);
  const u1Again = ctx.api.addDocumentState({ name: "" });
  assert.equal(u1Again.untitledNumber, 1, "reuses smallest unused untitled number 1");

  // Reuse predicate checks all conditions including live source.value
  activeDocumentId = u1Again.id;
  ctx.source.value = "";
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument(u1Again), true, "clean empty untitled is reusable");
  ctx.source.value = "a";
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument(u1Again), false, "typed untitled is not reusable");
  ctx.source.value = "";
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, name: "a.md" }), false, "named doc not reusable");
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, buffer: new ArrayBuffer(0) }), false, "0-byte buffered file not reusable");
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, loading: true }), false, "loading tab not reusable");
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, loadGeneration: 1 }), false, "loaded tab not reusable");
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, readOnly: true }), false, "readOnly tab not reusable");
  assert.equal(ctx.api.isUntouchedEmptyUntitledDocument({ ...u1Again, directoryEntryPath: "sub/a.md" }), false, "folder-linked tab not reusable");
}

// --- 2b. VM unit tests: grapheme-safe middle-ellipsis splitting (20 names + emoji + combining marks) ---
{
  const ctx = vm.createContext({ Intl, Array, String, Math, Object });
  const code = [
    "const FILENAME_TAIL_GRAPHEMES = 14;",
    "const FILENAME_SPLIT_MIN_GRAPHEMES = 18;",
    "let graphemeSegmenter = null;",
    extractFunction("splitGraphemes"),
    extractFunction("splitMiddleEllipsisFilename"),
    extractFunction("formatMiddleEllipsisOptionLabel"),
  ].join("\n");
  vm.runInContext(
    `${code}\nthis.api = { splitGraphemes, splitMiddleEllipsisFilename, formatMiddleEllipsisOptionLabel };`,
    ctx
  );

  const longNames = [
    "2026年度_町内会_定例議事録_配布資料一式_第01回_最終版.md",
    "2026年度_町内会_定例議事録_配布資料一式_第02回_最終版.md",
    "project_architecture_specification_revision_2026_q4_final_v12.md",
    "quarterly_financial_summary_report_apac_region_2026_october_03.md",
    "meeting_notes_with_product_design_engineering_sync_2026_12_25.md",
    "日本語のとても長いファイル名テストケース番号その06_確定稿.md",
    "alpha_beta_gamma_delta_epsilon_zeta_eta_theta_iota_kappa_07.md",
    "release_checklist_desktop_windows_portable_package_build_08.md",
    "offline_markdown_editor_viewer_regression_suite_fixture_09.md",
    "very_long_filename_containing_emoji_👨‍👩‍👧‍👦_family_10.md",
    "flag_sequence_test_🇯🇵🇺🇸🇬🇧🇫🇷🇩🇪_country_codes_11.md",
    "combining_nfd_か\u3099き\u3099く\u3099け\u3099こ\u3099_は\u309aひ\u309a_12.md",
    "latin_combining_re\u0301sume\u0301_cafe\u0301_nai\u0308ve_cooperate_13.md",
    "boundary_emoji_right_at_tail_split_xxxxxxxxxxxx_👨‍👩‍👧‍👦_14.md",
    "boundary_nfd_right_at_tail_split_xxxxxxxxxxxxxxx_か\u3099_15.md",
    "cyrillic_документация_по_архитектуре_проекта_версия_16.md",
    "korean_프로젝트_회의록_최종_검토_문서_버전_17_최종본.md",
    "vietnamese_tai_lieu_huong_dan_su_dung_phan_mem_phien_ban_18.md",
    "german_entwurfsdokument_fuer_die_benutzeroberflaeche_nr_19.md",
    "french_documentation_technique_complete_version_finale_20.md",
  ];
  assert.equal(longNames.length, 20, "test covers 20 long filenames");
  for (const name of longNames) {
    const { head, tail } = ctx.api.splitMiddleEllipsisFilename(name);
    assert.equal(head + tail, name, `concatenation restores exact filename: ${name}`);
    assert.ok(head.length > 0 && tail.length > 0, `long name splits into head and tail: ${name}`);
    // Must never start tail with a lone surrogate, combining mark, ZWJ, or variation selector
    assert.doesNotMatch(tail, /^[\u0300-\u036f\u3099\u309a\u200d\ufe0f\udc00-\udfff]/, `tail does not split grapheme: ${name}`);
    assert.doesNotMatch(head, /[\ud800-\udbff]$/, `head does not end with lone high surrogate: ${name}`);
    const opt = ctx.api.formatMiddleEllipsisOptionLabel(name);
    assert.ok(opt.includes("…") && opt.endsWith(tail), `option format uses head…tail for ${name}`);
  }
  const shortRes = ctx.api.splitMiddleEllipsisFilename("README.md");
  assert.equal(shortRes.head, "README.md", "short filename stays intact in head");
  assert.equal(shortRes.tail, "", "short filename is not split");
}

console.log("OK static & VM tab neighbor, untitled numbering, reuse, and middle-ellipsis contracts");

// --- 3. Optional headless Chromium behavioral tests ---
function parseChromiumArg() {
  const idx = process.argv.indexOf("--chromium");
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env.CHROMIUM_BIN || "";
}

const chromiumBin = parseChromiumArg();
if (!chromiumBin) {
  console.log("SKIP Chromium tab tests (pass --chromium <path> to run)");
  process.exit(0);
}

const browserDir = dirname(resolve(htmlPath.pathname));
const tmpDir = mkdtempSync(join(tmpdir(), "md-tabs-test-"));

function runChromiumScenario(name, scriptFn, { windowSize = "960,700", headScript = "" } = {}) {
  const workDir = mkdtempSync(join(tmpDir, `${name}-`));
  const libSrc = join(browserDir, "lib");
  if (fs.existsSync(libSrc)) {
    symlinkSync(libSrc, join(workDir, "lib"), "dir");
  }
  const injected = `<script>
window.addEventListener("load", () => {
  setTimeout(async () => {
    const out = document.createElement("pre");
    out.id = "__TABS_TEST_RESULT__";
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
  let patchedHtml = html.replace("async function restoreRecoveryDraft(",
    "window.__restoreDraft = restoreRecoveryDraft;\n$&");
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

  const match = stdout.match(/<pre id="__TABS_TEST_RESULT__">([\s\S]*?)<\/pre>/);
  assert.ok(match, `[${name}] missing __TABS_TEST_RESULT__ in DOM dump`);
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

const mockFileOpenerHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  window.__NEXT_FILES__ = [];
  window.__MAKE_HANDLE__ = (name, text, delayMs = 0) => {
    const bytes = new TextEncoder().encode(text);
    const h = {
      kind: "file",
      name,
      async isSameEntry(other) { return other === h; },
      async queryPermission() { return "granted"; },
      async requestPermission() { return "granted"; },
      async getFile() {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        return {
          name,
          size: bytes.length,
          type: "text/markdown",
          lastModified: Date.now(),
          async arrayBuffer() { return bytes.slice().buffer; },
          async text() { return text; },
        };
      },
    };
    return h;
  };
  window.showOpenFilePicker = async () => window.__NEXT_FILES__.shift() || [];
  window.showSaveFilePicker = async () => { throw new Error("unused in test"); };
})();
`;

try {
  const delayed = runChromiumScenario("close-while-reading", async () => {
    const src = document.getElementById("source");
    const tick = () => new Promise(resolve => setTimeout(resolve, 25));
    async function startRead(name) {
      const handle = window.__MAKE_HANDLE__(name, "disk");
      const file = await handle.getFile();
      let release;
      handle.getFile = async () => {
        handle.getFile = async () => file;
        return { ...file, arrayBuffer: () => new Promise(resolve => {
          release = () => resolve(file.arrayBuffer());
        }) };
      };
      window.__NEXT_FILES__.push([handle]);
      document.getElementById("openBtn").click();
      await tick();
      if (!release) throw new Error("read did not start");
      return { handle, release };
    }
    const first = await startRead("late.md");
    document.querySelector(".document-tab.is-active .document-tab-close").click();
    await tick();
    if (src.readOnly || src.disabled) throw new Error("editor is not writable");
    const input = inputType => src.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true }));
    input("insertText");
    src.value = "draft";
    src.dispatchEvent(new Event("input", { bubbles: true }));
    first.release();
    await tick();
    const values = [src.value];
    input("historyUndo");
    values.push(src.value);
    input("historyRedo");
    values.push(src.value);
    const other = () => document.querySelector(".document-tab:not(.is-active) .document-tab-select");
    if (other()) {
      other().click();
      values.push(src.value);
      other().click();
      values.push(src.value);
    }
    const next = await startRead("restore.md");
    await window.__restoreDraft({ id: "test", fileName: next.handle.name, fileHandle: next.handle, text: "restored" });
    next.release();
    await tick();
    const restored = src.value;
    const same = window.__MAKE_HANDLE__("same.md", "text");
    window.__NEXT_FILES__.push([same], [same]);
    document.getElementById("openBtn").click();
    document.getElementById("openBtn").click();
    await tick();
    const tabs = [...document.querySelectorAll("#documentTabs .document-tab-name")];
    const count = name => tabs.filter(tab => tab.textContent === name).length;
    return [values, restored, count("restore.md"), count("same.md")];
  }, { headScript: mockFileOpenerHeadScript });
  assert.deepEqual(delayed, [["draft", "", "draft", "disk", "draft"], "restored", 1, 1]);

  // Scenario A: Repeated New reuse, typed untitled spawns 2nd, cleared named & 0-byte files spawn new untitled, mid-load New keeps typed text
  const untitledResults = runChromiumScenario(
    "untitled-reuse-and-mid-load",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const newTabBtn = document.getElementById("newDocumentTabBtn");
      const openBtn = document.getElementById("openBtn");
      const src = document.getElementById("source");
      const tabCount = () => document.querySelectorAll("#documentTabs .document-tab").length;
      const activeLabel = () => document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";

      // 1. Click New 3 times on initial empty Untitled -> still 1 tab and editor focused
      newTabBtn.click();
      newTabBtn.click();
      newTabBtn.click();
      await wait(30);
      const countAfterTripleNew = tabCount();
      const focusedSourceOnReuse = document.activeElement === src;

      // 2. Type 1 char -> clicking New now opens a 2nd untitled tab
      src.value = "x";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(25);
      newTabBtn.click();
      await wait(30);
      const countAfterTypedThenNew = tabCount();

      // Close the untouched 2nd untitled so we can test named-empty and 0-byte clearly
      document.querySelector("#documentTabs .document-tab.is-active .document-tab-close").click();
      await wait(30);

      // 3. Open named file, delete all its text, click New -> creates a new untitled tab
      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__("named.md", "hello")]);
      openBtn.click();
      for (let i = 0; i < 40; i++) {
        if (activeLabel() === "named.md") break;
        await wait(25);
      }
      // Switch to Edit mode if needed and clear all text
      const modeToggle = document.getElementById("modeToggle");
      if (!modeToggle.checked) {
        modeToggle.checked = true;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
      }
      src.value = "";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(25);
      const beforeNamedNew = tabCount();
      newTabBtn.click();
      await wait(30);
      const afterNamedClearedNew = tabCount();
      const activeAfterNamedNew = activeLabel();

      // Close that untitled tab
      document.querySelector("#documentTabs .document-tab.is-active .document-tab-close").click();
      await wait(30);

      // 4. Open 0-byte file -> clicking New creates a new untitled tab
      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__("empty.md", "")]);
      openBtn.click();
      for (let i = 0; i < 40; i++) {
        if (activeLabel() === "empty.md") break;
        await wait(25);
      }
      const beforeZeroByteNew = tabCount();
      newTabBtn.click();
      await wait(30);
      const afterZeroByteNew = tabCount();
      const activeAfterZeroByteNew = activeLabel();

      // 5. Start slow file load (250ms), immediately click New and type -> after slow file finishes, active tab is still untitled and typed text remains
      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__("slow.md", "# Slow content\n", 250)]);
      openBtn.click();
      await wait(30);
      newTabBtn.click();
      await wait(25);
      src.value = "typed during slow load";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(350);
      const activeAfterSlowLoadDone = activeLabel();
      const textAfterSlowLoadDone = src.value;
      const slowTabExists = Array.from(document.querySelectorAll("#documentTabs .document-tab-name")).some((el) => el.textContent === "slow.md");

      return {
        countAfterTripleNew,
        focusedSourceOnReuse,
        countAfterTypedThenNew,
        beforeNamedNew,
        afterNamedClearedNew,
        activeAfterNamedNew,
        beforeZeroByteNew,
        afterZeroByteNew,
        activeAfterZeroByteNew,
        activeAfterSlowLoadDone,
        textAfterSlowLoadDone,
        slowTabExists,
      };
    },
    { headScript: mockFileOpenerHeadScript }
  );

  assert.equal(untitledResults.countAfterTripleNew, 1, "triple New keeps 1 untitled tab");
  assert.equal(untitledResults.focusedSourceOnReuse, true, "reusing empty untitled focuses editor");
  assert.equal(untitledResults.countAfterTypedThenNew, 2, "typing 1 char then New creates 2nd untitled");
  assert.equal(untitledResults.afterNamedClearedNew, untitledResults.beforeNamedNew + 1, "cleared named file spawns a new untitled tab");
  assert.notEqual(untitledResults.activeAfterNamedNew, "named.md", "active tab switched to new untitled");
  assert.equal(untitledResults.afterZeroByteNew, untitledResults.beforeZeroByteNew + 1, "0-byte file spawns a new untitled tab");
  assert.notEqual(untitledResults.activeAfterZeroByteNew, "empty.md", "active tab switched to new untitled after 0-byte");
  assert.notEqual(untitledResults.activeAfterSlowLoadDone, "slow.md", "slow file finishing does not steal focus from mid-load untitled tab");
  assert.equal(untitledResults.textAfterSlowLoadDone, "typed during slow load", "mid-load typed text is preserved");
  assert.equal(untitledResults.slowTabExists, true, "slow file still opened in background tab");
  console.log("OK untitled reuse, 0-byte/cleared-named isolation, and mid-load New protection");

  // Scenario B: Close right-then-left neighbor + 16 tabs visible in strip on open, typing, Ctrl+PageDown, and select dropdown
  const stripResults = runChromiumScenario(
    "tab-close-neighbor-and-16-tab-strip",
    async () => {
      const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
      const openBtn = document.getElementById("openBtn");
      const tabsEl = document.getElementById("documentTabs");
      const tabSelect = document.getElementById("documentTabList");
      const src = document.getElementById("source");

      const getNames = () => Array.from(document.querySelectorAll("#documentTabs .document-tab-name")).map((el) => el.textContent);
      const activeName = () => document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";
      const isActiveTabVisible = () => {
        const activeTab = document.querySelector("#documentTabs .document-tab.is-active");
        if (!activeTab) return false;
        const sr = tabsEl.getBoundingClientRect();
        const tr = activeTab.getBoundingClientRect();
        return tr.left >= sr.left - 1.5 && tr.right <= sr.right + 1.5;
      };

      // Open 5 named docs (close initial Untitled first once doc-1 is open)
      for (let i = 1; i <= 5; i++) {
        window.__NEXT_FILES__.push([window.__MAKE_HANDLE__(`doc-${i}.md`, `# Doc ${i}\n`)]);
        openBtn.click();
        for (let k = 0; k < 40; k++) {
          if (activeName() === `doc-${i}.md`) break;
          await wait(20);
        }
      }
      // Close initial Untitled tab
      const firstClose = document.querySelector("#documentTabs .document-tab .document-tab-close");
      if (getNames()[0] !== "doc-1.md") {
        firstClose.click();
        await wait(25);
      }

      // Select 3rd (doc-3.md) and close -> should activate 4th (doc-4.md)
      const selectByName = (name) => {
        const tab = Array.from(document.querySelectorAll("#documentTabs .document-tab")).find(
          (el) => el.querySelector(".document-tab-name")?.textContent === name
        );
        tab.querySelector(".document-tab-select").click();
      };
      const closeByName = (name) => {
        const tab = Array.from(document.querySelectorAll("#documentTabs .document-tab")).find(
          (el) => el.querySelector(".document-tab-name")?.textContent === name
        );
        tab.querySelector(".document-tab-close").click();
      };
      selectByName("doc-3.md");
      await wait(25);
      closeByName("doc-3.md");
      await wait(25);
      const afterClose3rd = activeName();

      // Select last (doc-5.md) and close -> should activate 4th (doc-4.md)
      selectByName("doc-5.md");
      await wait(25);
      closeByName("doc-5.md");
      await wait(25);
      const afterClose5th = activeName();

      // Open enough files to reach 16 tabs total
      for (let i = 6; i <= 18; i++) {
        window.__NEXT_FILES__.push([window.__MAKE_HANDLE__(`chapter-${String(i).padStart(2, "0")}.md`, `# Chapter ${i}\n`)]);
        openBtn.click();
        for (let k = 0; k < 40; k++) {
          if (activeName() === `chapter-${String(i).padStart(2, "0")}.md`) break;
          await wait(20);
        }
      }
      await wait(40);
      const totalTabs = getNames().length;
      const visibleOn16th = isActiveTabVisible();
      const scrollBeforeTyping = tabsEl.scrollLeft;

      // Type in active 16th tab -> strip scrollLeft must NOT reset to 0
      const modeToggle = document.getElementById("modeToggle");
      if (!modeToggle.checked) {
        modeToggle.checked = true;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
      }
      src.value += "\nedited";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(30);
      const scrollAfterTyping = tabsEl.scrollLeft;

      // Switch via Ctrl+PageDown (wraps to 1st tab) -> visible in strip
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(30);
      const visibleAfterCtrlPageDown = isActiveTabVisible();

      // Switch via #documentTabList select dropdown to last tab -> visible in strip & page did not scroll
      const lastOpt = tabSelect.options[tabSelect.options.length - 1];
      tabSelect.value = lastOpt.value;
      tabSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);
      const visibleAfterDropdown = isActiveTabVisible();
      const pageScrollY = window.scrollY;

      return {
        afterClose3rd,
        afterClose5th,
        totalTabs,
        visibleOn16th,
        scrollBeforeTyping,
        scrollAfterTyping,
        visibleAfterCtrlPageDown,
        visibleAfterDropdown,
        pageScrollY,
      };
    },
    { windowSize: "900,700", headScript: mockFileOpenerHeadScript }
  );

  assert.equal(stripResults.afterClose3rd, "doc-4.md", "closing 3rd of 5 moves to 4th");
  assert.equal(stripResults.afterClose5th, "doc-4.md", "closing 5th of 5 moves to 4th");
  assert.ok(stripResults.totalTabs >= 16, `opened >= 16 tabs (${stripResults.totalTabs})`);
  assert.equal(stripResults.visibleOn16th, true, "16th active tab is visible inside tab strip");
  assert.ok(stripResults.scrollBeforeTyping > 0, `tab strip scrolled horizontally (${stripResults.scrollBeforeTyping})`);
  assert.equal(stripResults.scrollAfterTyping, stripResults.scrollBeforeTyping, "typing preserves tab strip scrollLeft");
  assert.equal(stripResults.visibleAfterCtrlPageDown, true, "Ctrl+PageDown keeps active tab visible");
  assert.equal(stripResults.visibleAfterDropdown, true, "tab dropdown selection keeps active tab visible");
  assert.equal(stripResults.pageScrollY, 0, "tab strip scrolling does not scroll window");
  console.log("OK tab close right-then-left neighbor and 16-tab strip visibility");

  // Scenario C: Middle-ellipsis visibility in XL font on inactive unsaved tab and 180px depth-3 file list row
  const longDirHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  window.__NEXT_FILES__ = [];
  window.__MAKE_HANDLE__ = (name, text) => {
    const bytes = new TextEncoder().encode(text);
    const h = {
      kind: "file",
      name,
      async isSameEntry(other) { return other === h; },
      async queryPermission() { return "granted"; },
      async requestPermission() { return "granted"; },
      async getFile() {
        return {
          name,
          size: bytes.length,
          type: "text/markdown",
          lastModified: Date.now(),
          async arrayBuffer() { return bytes.slice().buffer; },
          async text() { return text; },
        };
      },
    };
    return h;
  };
  window.showOpenFilePicker = async () => window.__NEXT_FILES__.shift() || [];
  window.showSaveFilePicker = async () => { throw new Error("unused in test"); };
  const deepName = "2026年度_町内会_議事録_総会資料_第03回_最終版.md";
  const makeDir = (name, children) => ({
    kind: "directory",
    name,
    async requestPermission() { return "granted"; },
    async queryPermission() { return "granted"; },
    async *values() { for (const c of children) yield c; },
  });
  const deepRoot = makeDir("root", [
    makeDir("level1_folder_long_name", [
      makeDir("level2_folder_long_name", [
        window.__MAKE_HANDLE__(deepName, "# Deep\\n"),
      ]),
    ]),
  ]);
  window.showDirectoryPicker = async () => deepRoot;
})();
`;
  const ellipsisResults = runChromiumScenario(
    "middle-ellipsis-visibility",
    async () => {
      const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
      const openBtn = document.getElementById("openBtn");
      const src = document.getElementById("source");
      const fontSelect = document.getElementById("fontSizeSelect");
      const long1 = "2026年度_町内会_議事録_総会資料_第01回_最終版.md";
      const long2 = "2026年度_町内会_議事録_総会資料_第02回_最終版.md";
      const deepName = "2026年度_町内会_議事録_総会資料_第03回_最終版.md";
      const deepPath = `level1_folder_long_name/level2_folder_long_name/${deepName}`;

      const activeName = () => document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";

      // Open two long-named docs
      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__(long1, "# 1\n")]);
      openBtn.click();
      for (let i = 0; i < 40 && activeName() !== long1; i++) await wait(20);

      // Mark long1 unsaved so it displays the ● indicator
      const modeToggle = document.getElementById("modeToggle");
      if (!modeToggle.checked) {
        modeToggle.checked = true;
        modeToggle.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
      }
      src.value = "# 1 edited\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(25);

      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__(long2, "# 2\n")]);
      openBtn.click();
      for (let i = 0; i < 40 && activeName() !== long2; i++) await wait(20);

      // Switch App font size to Extra Large (xlarge)
      fontSelect.value = "xlarge";
      fontSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(40);

      function isLastNGraphemesVisible(nameContainer, count) {
        const tailTextEl = nameContainer.querySelector(".middle-ellipsis-tail-text");
        if (!tailTextEl || !tailTextEl.firstChild) return { ok: false, reason: "missing tail text" };
        const textNode = tailTextEl.firstChild;
        const fullTail = textNode.nodeValue || "";
        const segs = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(fullTail));
        const startOffset = segs.length >= count ? segs[segs.length - count].index : 0;
        const range = document.createRange();
        range.setStart(textNode, startOffset);
        range.setEnd(textNode, fullTail.length);
        const charRect = range.getBoundingClientRect();
        const boxRect = nameContainer.getBoundingClientRect();
        const ok = charRect.width > 0
          && charRect.left >= boxRect.left - 1
          && charRect.right <= boxRect.right + 1;
        return {
          ok,
          tailSlice: fullTail.slice(startOffset),
          charRect: { l: Math.round(charRect.left), r: Math.round(charRect.right), w: Math.round(charRect.width) },
          boxRect: { l: Math.round(boxRect.left), r: Math.round(boxRect.right), w: Math.round(boxRect.width) },
        };
      }

      // Check inactive unsaved tab (long1) under xlarge font
      const tabs = Array.from(document.querySelectorAll("#documentTabs .document-tab"));
      const tab1 = tabs.find((t) => t.querySelector(".document-tab-name")?.textContent === long1);
      const tab2 = tabs.find((t) => t.classList.contains("is-active"));
      const inactiveTabDirty = !!tab1.querySelector(".document-tab-dirty");
      const inactiveTabLast6 = isLastNGraphemesVisible(tab1.querySelector(".document-tab-name"), 6);
      const activeTabMaxWidth = getComputedStyle(tab2).maxWidth;
      const headerFullText = document.getElementById("currentFileName").textContent;
      const tab1Title = tab1.title;
      const option1Text = Array.from(document.getElementById("documentTabList").options).find((o) => o.textContent.includes("第01回"))?.textContent || "";

      // Open nested folder, expand to 3rd tier (depth 2), narrow fileListPanel to 180px
      document.getElementById("folderBtn").click();
      await wait(30);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-dir[data-path="level1_folder_long_name"]'); i++) await wait(25);

      const fileListPanel = document.getElementById("fileListPanel");
      fileListPanel.style.width = "180px";
      fileListPanel.style.minWidth = "180px";
      fileListPanel.style.maxWidth = "180px";
      document.querySelector('.file-list-dir[data-path="level1_folder_long_name"]').click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-dir[data-path="level1_folder_long_name/level2_folder_long_name"]'); i++) await wait(25);
      document.querySelector('.file-list-dir[data-path="level1_folder_long_name/level2_folder_long_name"]').click();
      for (let i = 0; i < 40 && !document.querySelector(`.file-list-item[data-path="${deepPath}"]`); i++) await wait(25);
      await wait(30);

      const deepRow = document.querySelector(`.file-list-item[data-path="${deepPath}"]`);
      const deepRowLast6 = isLastNGraphemesVisible(deepRow.querySelector(".file-list-name"), 6);
      const deepRowTitle = deepRow.title;
      const deepRowFullText = deepRow.querySelector(".file-list-name").textContent;

      return {
        inactiveTabDirty,
        inactiveTabLast6,
        activeTabMaxWidth,
        headerFullText,
        tab1Title,
        option1Text,
        deepRowLast6,
        deepRowTitle,
        deepRowFullText,
        long1,
        long2,
        deepName,
        deepPath,
      };
    },
    { windowSize: "1280,800", headScript: longDirHeadScript }
  );

  assert.equal(ellipsisResults.inactiveTabDirty, true, "inactive tab has unsaved marker");
  assert.equal(ellipsisResults.inactiveTabLast6.ok, true, `XL inactive unsaved tab keeps last 6 chars visible: ${JSON.stringify(ellipsisResults.inactiveTabLast6)}`);
  assert.equal(ellipsisResults.activeTabMaxWidth, "min(380px, 100%)", "active tab max-width widened to min(380px, 100%)");
  assert.equal(ellipsisResults.headerFullText, ellipsisResults.long2, "#currentFileName textContent stays exact full filename");
  assert.equal(ellipsisResults.tab1Title, ellipsisResults.long1, "tab tooltip keeps full filename");
  assert.ok(ellipsisResults.option1Text.includes("…") && ellipsisResults.option1Text.includes("第01回_最終版.md"), `tab dropdown option uses middle ellipsis: ${ellipsisResults.option1Text}`);
  assert.equal(ellipsisResults.deepRowLast6.ok, true, `180px depth-3 XL file-list row keeps last 6 chars visible: ${JSON.stringify(ellipsisResults.deepRowLast6)}`);
  assert.equal(ellipsisResults.deepRowTitle, ellipsisResults.deepPath, "file-list row tooltip keeps full path");
  assert.equal(ellipsisResults.deepRowFullText, ellipsisResults.deepName, "file-list row textContent stays exact full filename");
  console.log("OK middle-ellipsis visibility in XL inactive unsaved tab and 180px depth-3 file list");

  // Scenario D: Narrow 500px viewport active tab clamps width to strip and does not oscillate on re-selection
  const narrowTabResults = runChromiumScenario(
    "narrow-active-tab-clamp",
    async () => {
      const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
      const openBtn = document.getElementById("openBtn");
      const tabsEl = document.getElementById("documentTabs");
      const longName = "2026年度_町内会_議事録_総会資料_非常に長いファイル名テスト_最終版.md";
      window.__NEXT_FILES__.push([window.__MAKE_HANDLE__(longName, "# Narrow\n")]);
      openBtn.click();
      for (let i = 0; i < 40; i++) {
        const cur = document.querySelector("#documentTabs .document-tab.is-active .document-tab-name")?.textContent || "";
        if (cur === longName) break;
        await wait(20);
      }
      await wait(40);
      const activeTab = document.querySelector("#documentTabs .document-tab.is-active");
      const stripRect = tabsEl.getBoundingClientRect();
      const tabRect = activeTab.getBoundingClientRect();
      const scroll1 = tabsEl.scrollLeft;
      activeTab.querySelector(".document-tab-select").click();
      await wait(25);
      const scroll2 = tabsEl.scrollLeft;
      activeTab.querySelector(".document-tab-select").click();
      await wait(25);
      const scroll3 = tabsEl.scrollLeft;
      return {
        tabFitsStrip: tabRect.width <= stripRect.width + 1.5,
        scrollStable: scroll1 === scroll2 && scroll2 === scroll3,
        tabWidth: Math.round(tabRect.width),
        stripWidth: Math.round(stripRect.width),
      };
    },
    { windowSize: "500,700", headScript: mockFileOpenerHeadScript }
  );

  assert.equal(narrowTabResults.tabFitsStrip, true, `narrow active tab fits strip (${narrowTabResults.tabWidth} <= ${narrowTabResults.stripWidth})`);
  assert.equal(narrowTabResults.scrollStable, true, "re-selecting active tab in narrow strip does not oscillate scrollLeft");
  console.log("OK narrow viewport active tab width clamp and stable scroll");
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
