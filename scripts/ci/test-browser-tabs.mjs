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

console.log("OK static & VM tab neighbor, untitled numbering, and reuse contracts");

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
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
