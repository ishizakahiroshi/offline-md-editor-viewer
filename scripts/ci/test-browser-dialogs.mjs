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

// --- 1. Static structural contracts ---
assert.match(html, /function openModalOverlay\(/, "openModalOverlay helper exists");
assert.match(html, /function closeModalOverlay\(/, "closeModalOverlay helper exists");
assert.match(html, /function syncModalInertState\(/, "syncModalInertState helper exists");
assert.match(html, /function resolveModalReturnFocusTarget\(/, "resolveModalReturnFocusTarget helper exists");
assert.match(html, /for \(const child of Array\.from\(appRoot\.children\)\)/, "inert state iterates direct children of .app dynamically");
assert.doesNotMatch(html, /aboutBtn\.focus\(\)/, "closeAboutDialog no longer focuses hidden aboutBtn");
assert.doesNotMatch(html, /readmeBtn\.focus\(\)/, "closeReadmeDialog no longer focuses hidden readmeBtn");
assert.match(html, /\.context-menu button\[hidden\]\s*\{\s*display:\s*none;/, "all context menus hide [hidden] buttons");
assert.doesNotMatch(html, /setUiTooltip\(outlineCloseBtn,\s*t\("ui",\s*"closeSource"\)\)/, "outline close button must not say closeSource");
assert.doesNotMatch(html, /setUiTooltip\(diffCloseBtn,\s*t\("ui",\s*"findClose"\)\)/, "diff close button must not say findClose");
assert.doesNotMatch(html, /setUiTooltip\(recentCloseBtn,\s*t\("ui",\s*"findClose"\)\)/, "recent close button must not say findClose");
assert.match(html, /id="statusLivePolite" class="visually-hidden" role="status" aria-live="polite" aria-atomic="true"/, "polite aria-live region exists");
assert.match(html, /id="statusLiveAssertive" class="visually-hidden" role="alert" aria-live="assertive" aria-atomic="true"/, "assertive aria-live region exists");

// VM unit test for length-based status duration
{
  const start = html.indexOf("      function computeStatusDuration(");
  assert.notEqual(start, -1, "computeStatusDuration found");
  const end = html.indexOf("\n      }\n", start);
  const fnSrc = html.slice(start, end + "\n      }\n".length);
  const ctx = vm.createContext({ Math, String });
  vm.runInContext(`${fnSrc}\nthis.computeStatusDuration = computeStatusDuration;`, ctx);
  assert.equal(ctx.computeStatusDuration("Saved", false), 4000, "short normal message floors at 4000ms");
  const undoMsg = "The file is back to how it was before the save. The text on screen was kept.";
  const undoMs = ctx.computeStatusDuration(undoMsg, false);
  assert.ok(undoMs > 4000 && undoMs < 12000, `medium normal message scales by length (${undoMs}ms)`);
  assert.equal(ctx.computeStatusDuration("x".repeat(150), false), 12000, "long normal message caps at 12000ms");
  assert.equal(ctx.computeStatusDuration("Failed", true), 10000, "short error floors at 10000ms");
  assert.equal(ctx.computeStatusDuration("Warning", "warning"), 10000, "short warning floors at 10000ms");
  assert.equal(ctx.computeStatusDuration("x".repeat(120), true), 12000, "long error scales up to 12000ms");
}

// Static contract: single KEYBOARD_SHORTCUTS table matches README.md, README.ja.md, embedded README_EN, and embedded README_JA
{
  const start = html.indexOf("      const KEYBOARD_SHORTCUTS = [");
  assert.notEqual(start, -1, "KEYBOARD_SHORTCUTS table exists");
  const end = html.indexOf("      ];", start);
  const tableSrc = html.slice(start, end + "      ];".length);
  const ctx = vm.createContext({});
  const shortcuts = vm.runInContext(`${tableSrc}\nKEYBOARD_SHORTCUTS;`, ctx);
  assert.ok(Array.isArray(shortcuts) && shortcuts.length >= 20, "KEYBOARD_SHORTCUTS has entries");
  const expectedKeys = Array.from(shortcuts, (item) => String(item.keys));
  assert.equal(new Set(expectedKeys).size, expectedKeys.length, "KEYBOARD_SHORTCUTS keys are unique");

  const extractReadmeShortcutKeys = (mdText, heading) => {
    const idx = mdText.indexOf(heading);
    assert.notEqual(idx, -1, `missing heading ${heading}`);
    const sectionEnd = mdText.indexOf("\n## ", idx + heading.length);
    const section = sectionEnd === -1 ? mdText.slice(idx) : mdText.slice(idx, sectionEnd);
    return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
  };
  const readmeEnDisk = fs.readFileSync(new URL("../../README.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const readmeJaDisk = fs.readFileSync(new URL("../../README.ja.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const sliceEmbeddedReadme = (marker) => {
    const s = html.indexOf(marker);
    assert.notEqual(s, -1, `missing embedded readme marker ${marker}`);
    const e = html.indexOf("`;\n", s + marker.length);
    assert.notEqual(e, -1, `unterminated embedded readme ${marker}`);
    return html.slice(s + marker.length, e).replace(/\\`/g, "`");
  };
  const readmeEnInline = sliceEmbeddedReadme("      const README_EN = `");
  const readmeJaInline = sliceEmbeddedReadme("      const README_JA = `");

  assert.deepEqual(extractReadmeShortcutKeys(readmeEnDisk, "## Keyboard Shortcuts"), expectedKeys, "README.md shortcut keys match KEYBOARD_SHORTCUTS");
  assert.deepEqual(extractReadmeShortcutKeys(readmeJaDisk, "## キーボードショートカット"), expectedKeys, "README.ja.md shortcut keys match KEYBOARD_SHORTCUTS");
  assert.deepEqual(extractReadmeShortcutKeys(readmeEnInline, "## Keyboard Shortcuts"), expectedKeys, "embedded README_EN shortcut keys match KEYBOARD_SHORTCUTS");
  assert.deepEqual(extractReadmeShortcutKeys(readmeJaInline, "## キーボードショートカット"), expectedKeys, "embedded README_JA shortcut keys match KEYBOARD_SHORTCUTS");
}

console.log("OK static modal overlay, context menu, close label, status duration & 5-way shortcut table contracts");

// --- 2. Optional headless Chromium behavioral tests ---
function parseChromiumArg() {
  const idx = process.argv.indexOf("--chromium");
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env.CHROMIUM_BIN || "";
}

const chromiumBin = parseChromiumArg();
if (!chromiumBin) {
  console.log("SKIP Chromium dialog tests (pass --chromium <path> to run)");
  process.exit(0);
}

const browserDir = dirname(resolve(htmlPath.pathname));
const tmpDir = mkdtempSync(join(tmpdir(), "md-dialogs-test-"));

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
    out.id = "__DIALOG_TEST_RESULT__";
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

  const match = stdout.match(/<pre id="__DIALOG_TEST_RESULT__">([\s\S]*?)<\/pre>/);
  assert.ok(match, `[${name}] missing __DIALOG_TEST_RESULT__ in DOM dump`);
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

const mockDirPickerHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  const filesMap = new Map([
    ["alpha.md", "# Alpha\\n\\nAlpha beta gamma delta\\n"],
    ["beta.md", "# Beta\\n"],
    ["gamma.md", "# Gamma\\n"],
  ]);
  function makeFileHandle(name) {
    return {
      kind: "file",
      name,
      async isSameEntry(other) { return !!other && other.kind === "file" && other.name === name; },
      async getFile() {
        const text = filesMap.get(name) || "";
        return new File([text], name, { type: "text/markdown", lastModified: Date.now() });
      },
      async createWritable() {
        let buf = "";
        return {
          async write(chunk) {
            if (chunk instanceof Uint8Array) buf += new TextDecoder().decode(chunk);
            else if (typeof chunk === "string") buf += chunk;
            else if (chunk && typeof chunk.text === "function") buf += await chunk.text();
          },
          async close() { filesMap.set(name, buf); },
        };
      },
    };
  }
  const subDirHandle = {
    kind: "directory",
    name: "sub",
    async requestPermission() { return "granted"; },
    async queryPermission() { return "granted"; },
    async *values() {
      yield makeFileHandle("child.md");
    },
    async getFileHandle(name, opts = {}) {
      if (filesMap.has(name)) return makeFileHandle(name);
      if (opts && opts.create) {
        filesMap.set(name, "");
        return makeFileHandle(name);
      }
      const err = new Error("NotFoundError");
      err.name = "NotFoundError";
      throw err;
    },
    async getDirectoryHandle() {
      const err = new Error("NotFoundError");
      err.name = "NotFoundError";
      throw err;
    },
    async removeEntry(name) {
      filesMap.delete(name);
    },
  };
  const rootDirHandle = {
    kind: "directory",
    name: "demo",
    async isSameEntry(other) { return other === rootDirHandle; },
    async requestPermission() { return "granted"; },
    async queryPermission() { return "granted"; },
    async *values() {
      yield subDirHandle;
      for (const name of Array.from(filesMap.keys())) {
        yield makeFileHandle(name);
      }
    },
    async getFileHandle(name, opts = {}) {
      if (filesMap.has(name)) return makeFileHandle(name);
      if (opts && opts.create) {
        filesMap.set(name, "");
        return makeFileHandle(name);
      }
      const err = new Error("NotFoundError");
      err.name = "NotFoundError";
      throw err;
    },
    async getDirectoryHandle() {
      const err = new Error("NotFoundError");
      err.name = "NotFoundError";
      throw err;
    },
    async removeEntry(name) {
      filesMap.delete(name);
    },
  };
  window.showDirectoryPicker = async () => rootDirHandle;
})();
`;

try {
  // Scenario A: All 9 modal overlays open, set inert on .app siblings only, trap Tab, block background shortcuts, and restore focus + selection
  const modalResults = runChromiumScenario(
    "all-9-modals",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const appRoot = document.querySelector(".app");
      const statusTextEl = document.getElementById("statusText");
      const readingDialog = document.getElementById("readingSearch");
      const findBar = document.getElementById("findReplaceBar");
      const src = document.getElementById("source");

      // Open mocked folder so promptOverlay can also be triggered via new-file button
      document.getElementById("folderBtn").click();
      await wait(40);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      let firstRow = null;
      for (let i = 0; i < 40; i++) {
        firstRow = document.querySelector('.file-list-item[data-path="alpha.md"]');
        if (firstRow) break;
        await wait(25);
      }
      if (firstRow) {
        firstRow.click();
        for (let i = 0; i < 40; i++) {
          if (src.value.includes("Alpha")) break;
          await wait(25);
        }
      }
      // Mark edited so documentCloseOverlay triggers on Ctrl+W and diffOverlay has content
      src.value = "# Alpha\n\nAlpha beta gamma delta edited\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(40);

      function checkInertState(openOverlayId) {
        const children = Array.from(appRoot.children);
        const wrongInert = [];
        for (const child of children) {
          const expected = openOverlayId ? (child.id !== openOverlayId) : false;
          if (Boolean(child.inert) !== expected) {
            wrongInert.push(`${child.id || child.className}:expected=${expected},actual=${child.inert}`);
          }
        }
        if (statusTextEl && statusTextEl.inert) wrongInert.push("statusText:inert");
        if (readingDialog && readingDialog.inert) wrongInert.push("readingSearch:inert");
        return wrongInert;
      }

      function dispatchKey(target, key, opts = {}) {
        const ev = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ctrlKey: !!opts.ctrlKey,
          shiftKey: !!opts.shiftKey,
          metaKey: !!opts.metaKey,
          altKey: !!opts.altKey,
        });
        target.dispatchEvent(ev);
        return ev;
      }

      function getFocusables(container) {
        return Array.from(
          container.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")
        ).filter((el) => {
          if (el.closest("[hidden], [inert], .hidden, .panel-hidden")) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 || r.height > 0;
        });
      }

      const cases = [
        {
          id: "readmeOverlay",
          open: () => {
            document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
            document.getElementById("appMenuBtn").click();
            document.getElementById("readmeBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "aboutOverlay",
          open: () => {
            document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
            document.getElementById("appMenuBtn").click();
            document.getElementById("aboutBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "licenseTextsOverlay",
          open: () => {
            document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
            document.getElementById("appMenuBtn").click();
            document.getElementById("aboutBtn").click();
            document.getElementById("aboutShowLicensesBtn").click();
          },
          close: () => {
            dispatchKey(document.activeElement || window, "Escape");
            dispatchKey(document.activeElement || window, "Escape");
          },
        },
        {
          id: "promptOverlay",
          open: () => {
            document.getElementById("newBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "confirmOverlay",
          open: () => {
            document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
            document.getElementById("appMenuBtn").click();
            document.getElementById("resetSettingsBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "documentCloseOverlay",
          open: () => {
            dispatchKey(src, "w", { ctrlKey: true });
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "commandPaletteOverlay",
          open: () => {
            dispatchKey(src, "k", { ctrlKey: true });
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "diffOverlay",
          open: () => {
            document.getElementById("diffBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
        {
          id: "recentOverlay",
          open: () => {
            document.getElementById("recentFilesBtn").click();
          },
          close: () => dispatchKey(document.activeElement || window, "Escape"),
        },
      ];

      const summary = [];
      for (const c of cases) {
        src.focus();
        src.setSelectionRange(4, 9);
        c.open();
        await wait(40);

        const overlay = document.getElementById(c.id);
        const hiddenWhileOpen = overlay.hidden;
        const focusInside = overlay.contains(document.activeElement);
        const inertWhileOpen = checkInertState(c.id);

        // Verify Ctrl+R is prevented and Ctrl+F does not open find bar while modal is open
        const ctrlR = dispatchKey(document.activeElement || window, "r", { ctrlKey: true });
        dispatchKey(document.activeElement || window, "f", { ctrlKey: true });
        const findOpenedWhileModal = !findBar.classList.contains("hidden");

        // Verify Tab wrap stays inside the modal
        const focusables = getFocusables(overlay);
        if (focusables.length > 0) {
          focusables[focusables.length - 1].focus();
          dispatchKey(focusables[focusables.length - 1], "Tab");
        }
        const focusAfterTabWrap = overlay.contains(document.activeElement);

        c.close();
        await wait(40);

        const hiddenAfterClose = overlay.hidden;
        const inertAfterClose = checkInertState(null);
        const restoredToSource = document.activeElement === src;
        const selStart = src.selectionStart;
        const selEnd = src.selectionEnd;

        summary.push({
          id: c.id,
          hiddenWhileOpen,
          focusInside,
          inertWhileOpen,
          ctrlRPrevented: ctrlR.defaultPrevented,
          findOpenedWhileModal,
          focusAfterTabWrap,
          hiddenAfterClose,
          inertAfterClose,
          restoredToSource,
          selStart,
          selEnd,
        });
      }
      return summary;
    },
    { headScript: mockDirPickerHeadScript }
  );

  for (const row of modalResults) {
    assert.equal(row.hiddenWhileOpen, false, `${row.id} should be visible when opened`);
    assert.equal(row.focusInside, true, `${row.id} should receive focus on open`);
    assert.deepEqual(row.inertWhileOpen, [], `${row.id} inert mismatch while open`);
    assert.equal(row.ctrlRPrevented, true, `${row.id} should block Ctrl+R reload`);
    assert.equal(row.findOpenedWhileModal, false, `${row.id} should block Ctrl+F`);
    assert.equal(row.focusAfterTabWrap, true, `${row.id} should trap Tab inside modal`);
    assert.equal(row.hiddenAfterClose, true, `${row.id} should hide on close`);
    assert.deepEqual(row.inertAfterClose, [], `${row.id} inert mismatch after close`);
    assert.equal(row.restoredToSource, true, `${row.id} should restore focus to #source`);
    assert.equal(row.selStart, 4, `${row.id} should preserve selectionStart`);
    assert.equal(row.selEnd, 9, `${row.id} should preserve selectionEnd`);
  }
  console.log("OK all 9 modal overlays (inert, Tab wrap, shortcut block, focus & selection restore)");

  // Scenario B: Settings menu opener, nested About->Licenses, recentClearBtn, language switch while modal open, and single-layer Escape
  const stackResults = runChromiumScenario("modal-stack-and-escape", async () => {
    const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
    const appRoot = document.querySelector(".app");
    const findBar = document.getElementById("findReplaceBar");
    const src = document.getElementById("source");
    src.value = "# Title\n\nHello world\n";
    src.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(40);

    const anyInert = () => Array.from(appRoot.children).some((c) => c.inert);
    const isFindOpen = () => !findBar.classList.contains("hidden");
    const dispatchKey = (target, key, opts = {}) => {
      const ev = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ctrlKey: !!opts.ctrlKey,
      });
      target.dispatchEvent(ev);
      return ev;
    };

    // 1. Settings menu -> About -> Esc returns to #source (not hidden #aboutBtn)
    src.focus();
    src.setSelectionRange(2, 6);
    document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    document.getElementById("appMenuBtn").click();
    await wait(20);
    document.getElementById("aboutBtn").click();
    await wait(20);
    dispatchKey(document.activeElement, "Escape");
    await wait(20);
    const settingsAboutReturnedToSource = document.activeElement === src && src.selectionStart === 2 && src.selectionEnd === 6;

    // 2. Nested About -> License texts -> 1 Esc returns to #aboutShowLicensesBtn; 2nd Esc returns to #source
    document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    document.getElementById("appMenuBtn").click();
    document.getElementById("aboutBtn").click();
    await wait(20);
    const showLicensesBtn = document.getElementById("aboutShowLicensesBtn");
    showLicensesBtn.focus();
    showLicensesBtn.click();
    await wait(20);
    const licenseOpenAboutInert = document.getElementById("aboutOverlay").inert === true && document.getElementById("licenseTextsOverlay").inert === false;
    dispatchKey(document.activeElement, "Escape");
    await wait(20);
    const afterFirstEscOnLicenses = document.getElementById("licenseTextsOverlay").hidden === true
      && document.getElementById("aboutOverlay").hidden === false
      && document.getElementById("aboutOverlay").inert === false
      && document.activeElement === document.getElementById("aboutShowLicensesBtn");
    dispatchKey(document.activeElement, "Escape");
    await wait(20);
    const afterSecondEscOnAbout = document.getElementById("aboutOverlay").hidden === true
      && !anyInert()
      && document.activeElement === src;

    // 3. recentClearBtn click while recentOverlay is open, then close -> background stays clickable (no inert left)
    document.getElementById("recentFilesBtn").click();
    await wait(40);
    document.getElementById("recentClearBtn").click();
    await wait(60);
    document.getElementById("recentCloseBtn").click();
    await wait(30);
    const afterRecentClearNoInert = document.getElementById("recentOverlay").hidden === true && !anyInert();

    // 4. Language switch while diffOverlay and recentOverlay are open -> close leaves no inert
    const langSelect = document.getElementById("langSelect");
    document.getElementById("diffBtn").click();
    await wait(30);
    langSelect.value = "ja";
    langSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(30);
    langSelect.value = "en";
    langSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(30);
    document.getElementById("diffCloseBtn").click();
    await wait(30);
    const afterDiffLangSwitchNoInert = document.getElementById("diffOverlay").hidden === true && !anyInert();

    document.getElementById("recentFilesBtn").click();
    await wait(40);
    langSelect.value = "ja";
    langSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(40);
    langSelect.value = "en";
    langSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(40);
    document.getElementById("recentCloseBtn").click();
    await wait(30);
    const afterRecentLangSwitchNoInert = document.getElementById("recentOverlay").hidden === true && !anyInert();

    // 5. Find bar open + Ctrl+K + 1 Esc -> command palette closes, find bar stays open
    dispatchKey(src, "f", { ctrlKey: true });
    await wait(25);
    dispatchKey(document.getElementById("findInput"), "k", { ctrlKey: true });
    await wait(25);
    const paletteOpenedOverFind = !document.getElementById("commandPaletteOverlay").hidden;
    dispatchKey(document.getElementById("commandPaletteInput"), "Escape");
    await wait(25);
    const findStayedOpenAfterPaletteEsc = document.getElementById("commandPaletteOverlay").hidden === true && isFindOpen();

    // 6. Find bar open + About dialog + 1 Esc -> About closes, find bar stays open
    document.getElementById("appMenuBtn").click();
    document.getElementById("aboutBtn").click();
    await wait(25);
    dispatchKey(document.activeElement, "Escape");
    await wait(25);
    const findStayedOpenAfterAboutEsc = document.getElementById("aboutOverlay").hidden === true && isFindOpen();
    dispatchKey(document.getElementById("findInput"), "Escape");
    await wait(25);

    // 7. Focus/Zen mode + Ctrl+K + 1 Esc -> command palette closes, Focus mode stays active
    document.getElementById("zenModeBtn").click();
    await wait(25);
    dispatchKey(window, "k", { ctrlKey: true });
    await wait(25);
    dispatchKey(document.getElementById("commandPaletteInput"), "Escape");
    await wait(25);
    const zenStayedActiveAfterPaletteEsc = document.getElementById("commandPaletteOverlay").hidden === true
      && document.body.classList.contains("zen-mode");
    document.getElementById("zenExitBtn").click();
    await wait(25);

    return {
      settingsAboutReturnedToSource,
      licenseOpenAboutInert,
      afterFirstEscOnLicenses,
      afterSecondEscOnAbout,
      afterRecentClearNoInert,
      afterDiffLangSwitchNoInert,
      afterRecentLangSwitchNoInert,
      paletteOpenedOverFind,
      findStayedOpenAfterPaletteEsc,
      findStayedOpenAfterAboutEsc,
      zenStayedActiveAfterPaletteEsc,
    };
  });

  for (const [k, v] of Object.entries(stackResults)) {
    assert.equal(v, true, `stack/escape check failed: ${k}`);
  }
  console.log("OK settings-menu return, nested dialogs, reopen cleanup, and single-layer Escape");

  // Scenario C: File list F2 rename -> immediate F2 reopens rename prompt on the renamed row
  const fileListResult = runChromiumScenario(
    "filelist-f2-rename",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      document.getElementById("folderBtn").click();
      await wait(40);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      let alphaRow = null;
      for (let i = 0; i < 40; i++) {
        alphaRow = document.querySelector('.file-list-item[data-path="alpha.md"]');
        if (alphaRow) break;
        await wait(25);
      }
      if (!alphaRow) throw new Error("alpha.md row did not render; fileList HTML: " + document.getElementById("fileList").innerHTML + " | status: " + document.getElementById("statusMessage").textContent);
      alphaRow.focus();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
      await wait(40);
      const firstPromptOpen = !document.getElementById("promptOverlay").hidden
        && document.getElementById("promptInput").value === "alpha.md";

      // Submit rename to alpha-renamed.md
      document.getElementById("promptInput").value = "alpha-renamed.md";
      document.getElementById("promptForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.file-list-item[data-path="alpha-renamed.md"]')) break;
        await wait(25);
      }
      await wait(40);

      const activeAfterRename = document.activeElement?.dataset?.path || "";

      // Immediately press F2 again
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
      await wait(40);
      const secondPromptOpen = !document.getElementById("promptOverlay").hidden
        && document.getElementById("promptInput").value === "alpha-renamed.md";
      document.getElementById("promptCancelBtn").click();
      await wait(25);

      return { firstPromptOpen, activeAfterRename, secondPromptOpen };
    },
    { headScript: mockDirPickerHeadScript }
  );

  assert.equal(fileListResult.firstPromptOpen, true, "first F2 opens rename prompt for alpha.md");
  assert.equal(fileListResult.activeAfterRename, "alpha-renamed.md", "focus moves to renamed file-list row");
  assert.equal(fileListResult.secondPromptOpen, true, "second F2 immediately reopens rename prompt on renamed row");
  console.log("OK file-list F2 rename focus continuation");

  // Scenario D: Context menu visual visibility (5 cases) + localized descriptive close labels (ja / en / de)
  const menuAndCloseResults = runChromiumScenario(
    "context-menu-and-close-labels",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const menu = document.getElementById("fileContextMenu");
      const visibleMenuIds = () => {
        if (menu.classList.contains("hidden")) return [];
        return Array.from(menu.querySelectorAll("button"))
          .filter((btn) => {
            const st = getComputedStyle(btn);
            const rect = btn.getBoundingClientRect();
            return st.display !== "none" && st.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          })
          .map((btn) => btn.id);
      };
      const rightClick = (el) => {
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
      };

      // Open handle-backed folder
      document.getElementById("folderBtn").click();
      await wait(40);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.file-list-item[data-path="alpha.md"]')) break;
        await wait(25);
      }

      // 1. Single file right-click
      const alphaRow = document.querySelector('.file-list-item[data-path="alpha.md"]');
      rightClick(alphaRow);
      await wait(20);
      const fileMenuIds = visibleMenuIds();

      // Copy entry then right-click file again -> paste should also appear
      document.getElementById("copyEntryMenuBtn").click();
      await wait(20);
      rightClick(alphaRow);
      await wait(20);
      const fileMenuWithClipboardIds = visibleMenuIds();

      // 2. Single folder right-click (Browser edition hides rename for dirs)
      const subRow = document.querySelector('.file-list-dir[data-path="sub"]');
      rightClick(subRow);
      await wait(20);
      const dirMenuIds = visibleMenuIds();

      // 3. Empty space right-click inside fileList
      const fileListEl = document.getElementById("fileList");
      rightClick(fileListEl);
      await wait(20);
      const emptyMenuIds = visibleMenuIds();

      // 4. Multi-select right-click
      document.querySelector('.file-list-item[data-path="alpha.md"]').dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
      await wait(15);
      document.querySelector('.file-list-item[data-path="beta.md"]').dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
      await wait(20);
      rightClick(document.querySelector('.file-list-item[data-path="alpha.md"]'));
      await wait(20);
      const multiMenuIds = visibleMenuIds();

      // 5. Handle-less dropped folder (via webkitGetAsEntry without getAsFileSystemHandle)
      const makeFileEntry = (name, text) => ({
        isFile: true,
        isDirectory: false,
        name,
        file: (cb) => cb(new File([text], name, { type: "text/markdown", lastModified: Date.now() })),
      });
      const makeDirEntry = (name, children) => ({
        isFile: false,
        isDirectory: true,
        name,
        createReader: () => {
          let read = false;
          return {
            readEntries: (cb) => {
              if (!read) { read = true; cb(children); }
              else cb([]);
            },
          };
        },
      });
      const rootEntry = makeDirEntry("dropped-folder", [
        makeDirEntry("docs", [makeFileEntry("nested.md", "# Nested\n")]),
        makeFileEntry("readme.md", "# Dropped\n"),
        makeFileEntry("notes.md", "# Notes\n"),
      ]);
      const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(dropEvent, "dataTransfer", {
        value: {
          items: [{ webkitGetAsEntry: () => rootEntry }],
          files: [],
        },
      });
      document.getElementById("dropZone").dispatchEvent(dropEvent);
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('.file-list-item[data-path="dropped-folder/readme.md"]')) break;
        await wait(25);
      }

      const droppedFileRow = document.querySelector('.file-list-item[data-path="dropped-folder/readme.md"]');
      const droppedDirRow = document.querySelector('.file-list-dir[data-path="dropped-folder/docs"]');
      rightClick(droppedFileRow);
      await wait(20);
      const droppedFileMenuIds = visibleMenuIds();

      rightClick(droppedDirRow);
      await wait(20);
      const droppedDirMenuIds = visibleMenuIds();

      // Multi-select in handle-less folder -> zero actions -> menu stays hidden
      document.querySelector('.file-list-item[data-path="dropped-folder/readme.md"]').dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
      await wait(15);
      document.querySelector('.file-list-item[data-path="dropped-folder/notes.md"]').dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
      await wait(20);
      rightClick(document.querySelector('.file-list-item[data-path="dropped-folder/readme.md"]'));
      await wait(20);
      const droppedMultiMenuHidden = menu.classList.contains("hidden");
      const droppedMultiMenuIds = visibleMenuIds();

      // 6. Descriptive close button labels across ja / en / de
      const langSelect = document.getElementById("langSelect");
      const closeLabelsByLang = {};
      for (const lang of ["ja", "en", "de"]) {
        langSelect.value = lang;
        langSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(25);
        const outlineTitle = document.getElementById("outlineHeaderLabel").textContent.trim();
        const diffTitle = document.getElementById("diffBtn").getAttribute("aria-label") || "";
        const recentTitle = document.getElementById("recentFilesBtn").getAttribute("aria-label") || "";
        const aboutClose = document.getElementById("aboutCloseBtn").getAttribute("aria-label") || "";
        closeLabelsByLang[lang] = {
          outlineTitle,
          outlineClose: document.getElementById("outlineCloseBtn").getAttribute("aria-label") || "",
          diffTitle,
          diffClose: document.getElementById("diffCloseBtn").getAttribute("aria-label") || "",
          recentTitle,
          recentClose: document.getElementById("recentCloseBtn").getAttribute("aria-label") || "",
          aboutClose,
          readmeClose: document.getElementById("readmeCloseBtn").getAttribute("aria-label") || "",
          statusClose: document.getElementById("statusCloseBtn").getAttribute("aria-label") || "",
        };
      }

      return {
        fileMenuIds,
        fileMenuWithClipboardIds,
        dirMenuIds,
        emptyMenuIds,
        multiMenuIds,
        droppedFileMenuIds,
        droppedDirMenuIds,
        droppedMultiMenuHidden,
        droppedMultiMenuIds,
        closeLabelsByLang,
      };
    },
    { headScript: mockDirPickerHeadScript }
  );

  assert.deepEqual(
    menuAndCloseResults.fileMenuIds,
    ["renameFileMenuBtn", "copyFileNameMenuBtn", "copyEntryMenuBtn", "deleteFileMenuBtn"],
    "file context menu shows only file actions"
  );
  assert.deepEqual(
    menuAndCloseResults.fileMenuWithClipboardIds,
    ["renameFileMenuBtn", "copyFileNameMenuBtn", "copyEntryMenuBtn", "pasteEntryMenuBtn", "deleteFileMenuBtn"],
    "file context menu adds paste when clipboard has an entry"
  );
  assert.deepEqual(
    menuAndCloseResults.dirMenuIds,
    ["newMarkdownFileMenuBtn", "newFolderMenuBtn", "copyFileNameMenuBtn", "copyEntryMenuBtn", "pasteEntryMenuBtn", "toggleFavoriteMenuBtn", "deleteFileMenuBtn"],
    "directory context menu shows only valid browser directory actions"
  );
  assert.deepEqual(
    menuAndCloseResults.emptyMenuIds,
    ["newMarkdownFileMenuBtn", "newFolderMenuBtn", "pasteEntryMenuBtn"],
    "empty space context menu shows only creation/paste actions"
  );
  assert.deepEqual(
    menuAndCloseResults.multiMenuIds,
    ["deleteFileMenuBtn"],
    "multi-select context menu shows only delete"
  );
  assert.deepEqual(
    menuAndCloseResults.droppedFileMenuIds,
    ["copyFileNameMenuBtn"],
    "handle-less dropped folder hides unavailable mutating actions on files"
  );
  assert.deepEqual(
    menuAndCloseResults.droppedDirMenuIds,
    ["copyFileNameMenuBtn", "toggleFavoriteMenuBtn"],
    "handle-less dropped folder hides unavailable mutating actions on folders"
  );
  assert.equal(menuAndCloseResults.droppedMultiMenuHidden, true, "menu does not open when zero actions are available");
  assert.deepEqual(menuAndCloseResults.droppedMultiMenuIds, [], "zero visible items when menu stays hidden");

  for (const lang of ["ja", "en", "de"]) {
    const row = menuAndCloseResults.closeLabelsByLang[lang];
    assert.ok(row.outlineClose.includes(row.outlineTitle), `[${lang}] outlineClose includes outline title: ${row.outlineClose}`);
    assert.ok(row.diffClose.includes(row.diffTitle), `[${lang}] diffClose includes diff title: ${row.diffClose}`);
    assert.ok(row.recentClose.includes(row.recentTitle), `[${lang}] recentClose includes recent title: ${row.recentClose}`);
    assert.equal(row.readmeClose, row.aboutClose, `[${lang}] readmeClose localized to about.close`);
    assert.equal(row.statusClose, row.aboutClose, `[${lang}] statusClose localized to about.close`);
  }
  assert.notEqual(menuAndCloseResults.closeLabelsByLang.ja.readmeClose, "Close", "ja readmeClose is localized");
  assert.notEqual(menuAndCloseResults.closeLabelsByLang.ja.statusClose, "Close", "ja statusClose is localized");
  console.log("OK context menu visual visibility (5 cases) and localized descriptive close labels (ja/en/de)");

  // Scenario E: Status toast duration, positioning above #fileStatusBar, non-tabbable hidden close btn, typing dismissal, dual aria-live & notice isolation
  const failingSaveHeadScript = `
(() => {
  try { Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }); } catch {}
  const failingFileHandle = {
    kind: "file",
    name: "fail.md",
    async isSameEntry(other) { return other === failingFileHandle; },
    async queryPermission() { return "granted"; },
    async requestPermission() { return "granted"; },
    async getFile() { return new File(["# Fail\\n\\n[ext](https://example.com)\\n"], "fail.md", { type: "text/markdown", lastModified: Date.now() }); },
    async createWritable() { throw new Error("Disk full"); },
  };
  window.showOpenFilePicker = async () => [failingFileHandle];
  window.showSaveFilePicker = async () => failingFileHandle;
})();
`;
  const statusResults = runChromiumScenario(
    "status-toast-and-live-regions",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const statusTextEl = document.getElementById("statusText");
      const statusCloseEl = document.getElementById("statusCloseBtn");
      const fileStatusBarEl = document.getElementById("fileStatusBar");
      const politeEl = document.getElementById("statusLivePolite");
      const assertiveEl = document.getElementById("statusLiveAssertive");
      const src = document.getElementById("source");

      const liveRegionsDirectUnderBody = politeEl.parentElement === document.body
        && assertiveEl.parentElement === document.body
        && politeEl.classList.contains("visually-hidden")
        && assertiveEl.classList.contains("visually-hidden");

      // Open file via mocked showOpenFilePicker -> shows normal status and makes #fileStatusBar visible
      document.getElementById("openBtn").click();
      for (let i = 0; i < 40; i++) {
        if (src.value.includes("example.com")) break;
        await wait(25);
      }
      await wait(40);

      // Verify toast is shown, positioned above #fileStatusBar, and polite live region received message
      const barRect = fileStatusBarEl.getBoundingClientRect();
      const toastRect = statusTextEl.getBoundingClientRect();
      const toastAboveBar = statusTextEl.classList.contains("show")
        && barRect.height > 0
        && toastRect.bottom <= barRect.top + 0.5;
      const openDuration = Number(statusTextEl.dataset.lastDuration || "0");
      const politeTextAfterOpen = politeEl.textContent.trim();

      // Typing in #source immediately dismisses normal status and makes #statusCloseBtn untabbable
      src.value += "typed";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(30);
      const normalDismissedOnTyping = !statusTextEl.classList.contains("show");
      const closeUntabbableWhenHidden = statusCloseEl.tabIndex === -1
        && statusTextEl.getAttribute("aria-hidden") === "true";

      // Trigger the same error message twice via blocked external link in preview; observe assertive live region
      const assertiveInsertions = [];
      const observer = new MutationObserver(() => {
        const txt = assertiveEl.textContent.trim();
        if (txt) assertiveInsertions.push(txt);
      });
      observer.observe(assertiveEl, { childList: true, characterData: true, subtree: true });

      const extLink = document.querySelector('#preview a[href="https://example.com"]');
      if (!extLink) throw new Error("expected external link in preview");
      extLink.click();
      await wait(40);
      const firstErrDuration = Number(statusTextEl.dataset.lastDuration || "0");
      extLink.click();
      await wait(40);
      observer.disconnect();

      // Typing into #source must NOT dismiss error status
      src.value += " more";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(30);
      const errorKeptOnTyping = statusTextEl.classList.contains("show") && statusTextEl.classList.contains("error");

      // Clear live regions, then trigger a save-failure notice (#noticeArea) and verify neither live region receives notice text
      statusCloseEl.click();
      await wait(25);
      politeEl.textContent = "";
      assertiveEl.textContent = "";
      document.getElementById("saveBtn").click();
      for (let i = 0; i < 40; i++) {
        if (!document.getElementById("confirmOverlay").hidden) {
          document.getElementById("confirmOkBtn").click();
        }
        if (document.querySelector("#noticeArea .notice.is-error")) break;
        await wait(25);
      }
      await wait(40);
      const noticeAppeared = !!document.querySelector("#noticeArea .notice.is-error");
      const livePoliteEmptyOnNotice = politeEl.textContent.trim() === "";
      const liveAssertiveEmptyOnNotice = assertiveEl.textContent.trim() === "";

      return {
        liveRegionsDirectUnderBody,
        toastAboveBar,
        openDuration,
        politeTextAfterOpen,
        normalDismissedOnTyping,
        closeUntabbableWhenHidden,
        firstErrDuration,
        assertiveInsertionsCount: assertiveInsertions.length,
        errorKeptOnTyping,
        noticeAppeared,
        livePoliteEmptyOnNotice,
        liveAssertiveEmptyOnNotice,
      };
    },
    { headScript: failingSaveHeadScript }
  );

  assert.equal(statusResults.liveRegionsDirectUnderBody, true, "live regions live directly under body with .visually-hidden");
  assert.equal(statusResults.toastAboveBar, true, "status toast bottom sits above #fileStatusBar top");
  assert.ok(statusResults.openDuration >= 4000 && statusResults.openDuration <= 12000, `open status duration in [4000,12000]: ${statusResults.openDuration}`);
  assert.ok(statusResults.politeTextAfterOpen.length > 0, "normal status announced to polite live region");
  assert.equal(statusResults.normalDismissedOnTyping, true, "normal status dismisses immediately when typing");
  assert.equal(statusResults.closeUntabbableWhenHidden, true, "hidden status close button has tabindex=-1 and aria-hidden=true");
  assert.ok(statusResults.firstErrDuration >= 10000, `error status duration >= 10000ms: ${statusResults.firstErrDuration}`);
  assert.equal(statusResults.assertiveInsertionsCount, 2, "repeated error messages trigger two fresh assertive announcements");
  assert.equal(statusResults.errorKeptOnTyping, true, "error status remains visible while typing");
  assert.equal(statusResults.noticeAppeared, true, "save failure notice appeared");
  assert.equal(statusResults.livePoliteEmptyOnNotice, true, "save failure notice does not duplicate into polite live region");
  assert.equal(statusResults.liveAssertiveEmptyOnNotice, true, "save failure notice does not duplicate into assertive live region");
  console.log("OK status toast duration, positioning, typing dismissal, aria-live & notice isolation");

  // Scenario F: Regression checks (stacked z-index, body popovers, find+contextmenu Escape, cancelled pointerdown, printSettingsClose tooltip, statusClose focus, narrow stacked toast bounds)
  const regressionResults = runChromiumScenario(
    "dialog-and-toast-regressions",
    async () => {
      const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));
      const src = document.getElementById("source");
      const findBar = document.getElementById("findReplaceBar");
      const findInput = document.getElementById("findInput");
      const paneZoomBtn = document.getElementById("previewZoomIndicator");
      const paneZoomMenu = document.getElementById("paneZoomMenu");
      const fileContextMenu = document.getElementById("fileContextMenu");
      const statusTextEl = document.getElementById("statusText");
      const statusCloseEl = document.getElementById("statusCloseBtn");
      src.value = "# Demo\n\nHello world\n";
      src.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(30);

      // 1. Prompt/confirm/documentClose z-indexes sit above 1200-level modals
      const zPalette = parseInt(getComputedStyle(document.getElementById("commandPaletteOverlay")).zIndex || "0", 10);
      const zPrompt = parseInt(getComputedStyle(document.getElementById("promptOverlay")).zIndex || "0", 10);
      const zConfirm = parseInt(getComputedStyle(document.getElementById("confirmOverlay")).zIndex || "0", 10);
      const zDocClose = parseInt(getComputedStyle(document.getElementById("documentCloseOverlay")).zIndex || "0", 10);
      const modalZHierarchyOk = zPrompt > zPalette && zConfirm >= zPrompt && zDocClose >= zConfirm;

      // Also verify stacked dynamic z-index on nested About -> License Texts
      document.getElementById("appMenuBtn").click();
      document.getElementById("aboutBtn").click();
      await wait(25);
      document.getElementById("aboutShowLicensesBtn").click();
      await wait(25);
      const zAboutStacked = parseInt(getComputedStyle(document.getElementById("aboutOverlay")).zIndex || "0", 10);
      const zLicenseStacked = parseInt(getComputedStyle(document.getElementById("licenseTextsOverlay")).zIndex || "0", 10);
      const stackedTopHigher = zLicenseStacked > zAboutStacked;
      document.getElementById("licenseTextsCloseBtn").click();
      await wait(20);
      document.getElementById("aboutCloseBtn").click();
      await wait(20);

      // 2. Body-level #paneZoomMenu closes & becomes inert when a modal opens, then un-inerts on close
      paneZoomBtn.click();
      await wait(20);
      const zoomOpenBeforeModal = !paneZoomMenu.hidden;
      document.getElementById("appMenuBtn").click();
      document.getElementById("aboutBtn").click();
      await wait(25);
      const zoomClosedAndInertDuringModal = paneZoomMenu.hidden && paneZoomMenu.inert === true;
      document.getElementById("aboutCloseBtn").click();
      await wait(25);
      const zoomUninertAfterModal = paneZoomMenu.inert === false;

      // 3. Find bar + open #fileContextMenu: Escape from #findInput closes #fileContextMenu first, leaving #findReplaceBar open
      document.getElementById("folderBtn").click();
      await wait(40);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && !ackBtn.closest("[hidden]")) ackBtn.click();
      for (let i = 0; i < 40 && !document.querySelector('.file-list-item[data-path="alpha.md"]'); i++) await wait(25);

      src.focus();
      src.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(25);
      const alphaRow = document.querySelector('.file-list-item[data-path="alpha.md"]');
      alphaRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
      await wait(20);
      const bothFindAndMenuOpen = !findBar.classList.contains("hidden") && !fileContextMenu.classList.contains("hidden");
      findInput.focus();
      findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(25);
      const menuClosedFindKept = fileContextMenu.classList.contains("hidden") && !findBar.classList.contains("hidden");
      findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(20);

      // 4. Cancelled pointerdown on #appMenuBtn does not leak stale opener focus
      const openBtn = document.getElementById("openBtn");
      src.focus();
      document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      document.getElementById("appMenuBtn").dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
      await wait(25);
      openBtn.focus();
      document.getElementById("appMenuBtn").click();
      await wait(20);
      document.getElementById("aboutBtn").click();
      await wait(25);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(25);
      const cancelledPointerdownNoLeak = document.activeElement === openBtn;

      // 5. #printSettingsClose has localized descriptive tooltip including Print settings title
      const langSelect = document.getElementById("langSelect");
      const printCloseOk = {};
      for (const lang of ["ja", "en", "de"]) {
        langSelect.value = lang;
        langSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(20);
        const pTitle = document.getElementById("printSettingsTitle").textContent.trim();
        const pClose = document.getElementById("printSettingsClose").getAttribute("aria-label") || "";
        printCloseOk[lang] = pTitle.length > 0 && pClose.includes(pTitle);
      }
      langSelect.value = "en";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(20);

      // 6. Clicking #statusCloseBtn moves focus out of #statusText before aria-hidden="true"
      document.getElementById("diffBtn").click();
      await wait(20);
      document.getElementById("diffCloseBtn").click();
      await wait(20);
      // Trigger a normal status toast via opening alpha.md
      alphaRow.click();
      for (let i = 0; i < 40 && !statusTextEl.classList.contains("show"); i++) await wait(25);
      statusCloseEl.focus();
      statusCloseEl.click();
      await wait(20);
      const statusFocusMovedOut = !statusTextEl.contains(document.activeElement)
        && statusTextEl.getAttribute("aria-hidden") === "true";

      // 7. In <= 1100px stacked layout, #statusText stays clamped inside viewport even if #fileStatusBar is high up
      alphaRow.click();
      await wait(40);
      const toastRect = statusTextEl.getBoundingClientRect();
      const toastInViewportBounds = toastRect.top >= 11 && toastRect.bottom <= window.innerHeight + 1;

      return {
        modalZHierarchyOk,
        stackedTopHigher,
        zoomOpenBeforeModal,
        zoomClosedAndInertDuringModal,
        zoomUninertAfterModal,
        bothFindAndMenuOpen,
        menuClosedFindKept,
        cancelledPointerdownNoLeak,
        printCloseOk,
        statusFocusMovedOut,
        toastInViewportBounds,
      };
    },
    { windowSize: "900,600", headScript: mockDirPickerHeadScript }
  );

  assert.equal(regressionResults.modalZHierarchyOk, true, "prompt/confirm/documentClose z-indexes sit above 1200-level modals");
  assert.equal(regressionResults.stackedTopHigher, true, "stacked topmost modal gets dynamically higher z-index");
  assert.equal(regressionResults.zoomOpenBeforeModal, true, "paneZoomMenu opened before modal");
  assert.equal(regressionResults.zoomClosedAndInertDuringModal, true, "paneZoomMenu closes and becomes inert when modal opens");
  assert.equal(regressionResults.zoomUninertAfterModal, true, "paneZoomMenu un-inerts when modal closes");
  assert.equal(regressionResults.bothFindAndMenuOpen, true, "find bar and file context menu both open");
  assert.equal(regressionResults.menuClosedFindKept, true, "Escape from findInput closes context menu first and keeps find bar open");
  assert.equal(regressionResults.cancelledPointerdownNoLeak, true, "cancelled pointerdown on appMenuBtn does not leak stale return focus");
  assert.deepEqual(regressionResults.printCloseOk, { ja: true, en: true, de: true }, "printSettingsCloseBtn has localized descriptive tooltip");
  assert.equal(regressionResults.statusFocusMovedOut, true, "statusCloseBtn moves focus out of statusText before aria-hidden=true");
  assert.equal(regressionResults.toastInViewportBounds, true, "status toast remains inside viewport bounds in <=1100px stacked layout");
  console.log("OK dialog and toast regression checks (modal stacking, body popovers, Escape layering, toast clamping)");

  // Scenario G: F1 keyboard shortcuts modal, single-table UI/palette sync, and F6/Shift+F6 pane cycling
  const shortcutResults = runChromiumScenario(
    "shortcuts-f1-f6",
    async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const langSelect = document.getElementById("langSelect");
      langSelect.value = "en";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);

      // Open folder & alpha.md so all 3 panes are populated
      document.getElementById("folderBtn").click();
      await wait(30);
      const ackBtn = document.getElementById("statusAckBtn");
      if (ackBtn && ackBtn.offsetParent !== null) {
        ackBtn.click();
        await wait(30);
      }
      for (let i = 0; i < 40 && !document.querySelector(".file-list-item"); i++) await wait(25);
      const alphaRow = document.querySelector('.file-list-item[data-path="alpha.md"]');
      alphaRow.click();
      await wait(60);

      const sourceEl = document.getElementById("source");
      const previewEl = document.getElementById("preview");
      const fileListPanel = document.getElementById("fileListPanel");
      const editorPanel = document.getElementById("editorPanel");
      const previewPanel = document.getElementById("previewPanel");
      const shortcutsOverlay = document.getElementById("shortcutsOverlay");

      const pressKey = (key, opts = {}) => {
        const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      const activePane = () => {
        const a = document.activeElement;
        if (fileListPanel.contains(a)) return "fileList";
        if (editorPanel.contains(a)) return "source";
        if (previewPanel.contains(a)) return "preview";
        return "other";
      };

      // 1. F6 from outside panes lands in source, then preview, then fileList (active row), then source
      document.body.focus();
      const f6FromBodyPrevented = pressKey("F6");
      const step1 = activePane();
      const step1IsSource = document.activeElement === sourceEl;
      pressKey("F6");
      const step2 = activePane();
      pressKey("F6");
      const step3 = activePane();
      const step3IsActiveRow = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.path === "alpha.md";
      pressKey("F6");
      const step4 = activePane();

      // 2. Shift+F6 cycles in reverse: source -> fileList -> preview -> source
      pressKey("F6", { shiftKey: true });
      const rev1 = activePane();
      pressKey("F6", { shiftKey: true });
      const rev2 = activePane();
      pressKey("F6", { shiftKey: true });
      const rev3 = activePane();

      // 3. F6 from inside find bar (docked in source) treats it as source and advances to preview
      sourceEl.focus();
      pressKey("f", { ctrlKey: true });
      await wait(25);
      const findInput = document.getElementById("findInput");
      findInput.focus();
      pressKey("F6");
      const fromFindBar = activePane();
      pressKey("Escape");
      await wait(20);

      // 4. F6 with IME composition (isComposing / keyCode 229) is ignored
      sourceEl.focus();
      const imeEv = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true, isComposing: true });
      window.dispatchEvent(imeEv);
      const imeIgnored = !imeEv.defaultPrevented && document.activeElement === sourceEl;

      // 5. F6 with source hidden cycles only fileList <-> preview
      const sourceCheckbox = document.querySelector("#toggleSourceBtn input[type=checkbox]");
      sourceCheckbox.checked = false;
      sourceCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);
      document.body.focus();
      pressKey("F6");
      const hiddenSrc1 = activePane();
      pressKey("F6");
      const hiddenSrc2 = activePane();
      pressKey("F6");
      const hiddenSrc3 = activePane();
      sourceCheckbox.checked = true;
      sourceCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);

      // 6. F6 with fileList hidden cycles only source <-> preview
      const fileListCheckbox = document.querySelector("#toggleFileListBtn input[type=checkbox]");
      fileListCheckbox.checked = false;
      fileListCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);
      sourceEl.focus();
      pressKey("F6");
      const hiddenList1 = activePane();
      pressKey("F6");
      const hiddenList2 = activePane();
      fileListCheckbox.checked = true;
      fileListCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(30);

      // 7. F1 opens shortcuts modal with all keys, desktop-only badges, updates on language switch, and Esc restores cursor in source
      sourceEl.focus();
      sourceEl.setSelectionRange(2, 5);
      const f1Prevented = pressKey("F1");
      await wait(30);
      const modalOpened = !shortcutsOverlay.hidden;
      const renderedKeys = Array.from(document.querySelectorAll("#shortcutsTableBody .shortcuts-kbd")).map((el) => el.textContent.trim());
      const desktopOnlyIds = Array.from(document.querySelectorAll('#shortcutsTableBody tr:has([data-desktop-only="true"])')).map((tr) => tr.dataset.shortcutId);
      const enTitle = document.getElementById("shortcutsTitle").textContent.trim();
      const f6BlockedInModal = pressKey("F6") && !shortcutsOverlay.hidden && shortcutsOverlay.contains(document.activeElement);

      langSelect.value = "ja";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(20);
      const jaTitle = document.getElementById("shortcutsTitle").textContent.trim();
      langSelect.value = "de";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(20);
      const deTitle = document.getElementById("shortcutsTitle").textContent.trim();
      langSelect.value = "en";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(20);

      pressKey("Escape");
      await wait(25);
      const modalClosed = shortcutsOverlay.hidden;
      const restoredToSource = document.activeElement === sourceEl && sourceEl.selectionStart === 2 && sourceEl.selectionEnd === 5;

      // 8. Command palette shows shortcuts driven from single table and opens shortcuts dialog
      pressKey("k", { ctrlKey: true });
      await wait(25);
      const paletteShortcuts = Array.from(document.querySelectorAll("#commandPaletteList .cmd-shortcut")).map((el) => el.textContent.trim());
      const shortcutsCmdBtn = Array.from(document.querySelectorAll("#commandPaletteList .command-palette-item")).find((b) => b.textContent.includes("Keyboard shortcuts"));
      let openedFromPalette = false;
      if (shortcutsCmdBtn) {
        shortcutsCmdBtn.click();
        await wait(25);
        openedFromPalette = !shortcutsOverlay.hidden;
        pressKey("Escape");
      }

      return {
        f6FromBodyPrevented,
        forwardCycle: [step1, step2, step3, step4],
        step1IsSource,
        step3IsActiveRow,
        reverseCycle: [rev1, rev2, rev3],
        fromFindBar,
        imeIgnored,
        hiddenSrcCycle: [hiddenSrc1, hiddenSrc2, hiddenSrc3],
        hiddenListCycle: [hiddenList1, hiddenList2],
        f1Prevented,
        modalOpened,
        renderedKeys,
        desktopOnlyIds,
        titles: { en: enTitle, ja: jaTitle, de: deTitle },
        f6BlockedInModal,
        modalClosed,
        restoredToSource,
        paletteShortcuts,
        openedFromPalette,
      };
    },
    { windowSize: "1280,800", headScript: mockDirPickerHeadScript }
  );

  assert.equal(shortcutResults.f6FromBodyPrevented, true, "F6 calls preventDefault()");
  assert.deepEqual(shortcutResults.forwardCycle, ["source", "preview", "fileList", "source"], "F6 cycles source -> preview -> fileList -> source");
  assert.equal(shortcutResults.step1IsSource, true, "first F6 focuses #source");
  assert.equal(shortcutResults.step3IsActiveRow, true, "F6 into fileList focuses active document row");
  assert.deepEqual(shortcutResults.reverseCycle, ["fileList", "preview", "source"], "Shift+F6 cycles in reverse");
  assert.equal(shortcutResults.fromFindBar, "preview", "F6 from find bar inside source advances to preview");
  assert.equal(shortcutResults.imeIgnored, true, "F6 is ignored during IME composition");
  assert.deepEqual(shortcutResults.hiddenSrcCycle, ["fileList", "preview", "fileList"], "F6 skips hidden source pane");
  assert.deepEqual(shortcutResults.hiddenListCycle, ["preview", "source"], "F6 skips hidden fileList pane");
  assert.equal(shortcutResults.f1Prevented, true, "F1 calls preventDefault()");
  assert.equal(shortcutResults.modalOpened, true, "F1 opens #shortcutsOverlay");
  assert.ok(shortcutResults.renderedKeys.length >= 20 && shortcutResults.renderedKeys.includes("F1") && shortcutResults.renderedKeys.includes("F6"), "shortcuts modal renders full KEYBOARD_SHORTCUTS table");
  assert.deepEqual(shortcutResults.desktopOnlyIds, ["closeTab", "switchTabs"], "Ctrl/Cmd+W and Ctrl/Cmd+PageUp/PageDown carry desktop-only badge");
  assert.equal(shortcutResults.titles.en, "Keyboard shortcuts");
  assert.equal(shortcutResults.titles.ja, "キーボードショートカット");
  assert.equal(shortcutResults.titles.de, "Tastenkombinationen");
  assert.equal(shortcutResults.f6BlockedInModal, true, "F6 is blocked while modal is open");
  assert.equal(shortcutResults.modalClosed, true, "Esc closes #shortcutsOverlay");
  assert.equal(shortcutResults.restoredToSource, true, "Esc restores focus and selection in #source");
  assert.ok(shortcutResults.paletteShortcuts.includes("Ctrl+S") && shortcutResults.paletteShortcuts.includes("Ctrl+P") && shortcutResults.paletteShortcuts.includes("F1"), `command palette badges come from KEYBOARD_SHORTCUTS: ${JSON.stringify(shortcutResults.paletteShortcuts)}`);
  assert.equal(shortcutResults.openedFromPalette, true, "command palette opens #shortcutsOverlay");
  console.log("OK Chromium F1 shortcuts modal, 13-language update, desktop-only badges, palette sync, and F6/Shift+F6 pane cycling");

  // Scenario H: Concise 5-topic user guide in all 13 languages, Detailed guide <-> Back toggle, and download-only Save copy
  const guideResults = runChromiumScenario(
    "concise-guide-13langs",
    async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const langSelect = document.getElementById("langSelect");
      const readmeBtn = document.getElementById("readmeBtn");
      const readmeButtonText = document.getElementById("readmeButtonText");
      const readmeOverlay = document.getElementById("readmeOverlay");
      const readmeTitle = document.getElementById("readmeTitle");
      const readmeBody = document.getElementById("readmeBody");
      const readmeShortcutsBtn = document.getElementById("readmeShortcutsBtn");
      const readmeDetailedBtn = document.getElementById("readmeDetailedBtn");
      const readmeBackBtn = document.getElementById("readmeBackBtn");
      const shortcutsOverlay = document.getElementById("shortcutsOverlay");

      const langs = Array.from(langSelect.options).map((o) => o.value);
      const perLang = {};
      for (const lang of langs) {
        langSelect.value = lang;
        langSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(10);
        const btnText = readmeButtonText.textContent.trim();
        readmeBtn.click();
        await wait(15);
        const h2s = Array.from(readmeBody.querySelectorAll("h2")).map((h) => h.textContent.trim());
        const bodyText = readmeBody.textContent || "";
        const titleQuick = readmeTitle.textContent.trim();
        const hasNpm = /\bnpm\b/i.test(bodyText);
        const hasReadmeSuffixOnBtn = /\(README\)|（README）|\(EN\)/.test(btnText);
        const hasEnBadgeOnQuick = /\(EN\)/.test(titleQuick);

        // Toggle to Detailed guide and back
        readmeDetailedBtn.click();
        await wait(15);
        const titleDetailed = readmeTitle.textContent.trim();
        const detailedText = readmeBody.textContent || "";
        const detailedHasBack = !readmeBackBtn.hidden && readmeDetailedBtn.hidden;
        readmeBackBtn.click();
        await wait(15);
        const backH2s = Array.from(readmeBody.querySelectorAll("h2")).map((h) => h.textContent.trim());
        const backRestoredQuick = backH2s.length === 5 && !/\bnpm\b/i.test(readmeBody.textContent || "") && !readmeDetailedBtn.hidden && readmeBackBtn.hidden;

        perLang[lang] = {
          h2Count: h2s.length,
          h2s,
          hasNpm,
          hasReadmeSuffixOnBtn,
          hasEnBadgeOnQuick,
          titleDetailedHasEn: /\(EN\)/.test(titleDetailed),
          detailedLooksLikeReadme: detailedText.length > bodyText.length,
          detailedHasBack,
          backRestoredQuick,
        };
        document.getElementById("readmeCloseBtn").click();
        await wait(10);
      }

      // Open shortcuts modal from quick guide via F1 key and close via F1, then via button and Esc
      langSelect.value = "en";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(15);
      readmeBtn.click();
      await wait(15);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", bubbles: true, cancelable: true }));
      await wait(15);
      const f1StackedOverGuide = !shortcutsOverlay.hidden && !readmeOverlay.hidden;
      const kbdEl = shortcutsOverlay.querySelector(".shortcuts-kbd");
      const kbdFont = kbdEl ? getComputedStyle(kbdEl).fontFamily.toLowerCase() : "";
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", bubbles: true, cancelable: true }));
      await wait(15);
      const f1ClosedShortcutsOnly = shortcutsOverlay.hidden && !readmeOverlay.hidden;

      readmeShortcutsBtn.click();
      await wait(15);
      const shortcutsStackedOverGuide = !shortcutsOverlay.hidden && !readmeOverlay.hidden;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(15);
      const escClosedShortcutsOnly = shortcutsOverlay.hidden && !readmeOverlay.hidden;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await wait(15);
      const escClosedGuide = readmeOverlay.hidden;

      // Verify F6 does not steal focus from open non-modal #appMenuPanel
      const appMenuBtnEl = document.getElementById("appMenuBtn");
      appMenuBtnEl.focus();
      appMenuBtnEl.click();
      await wait(15);
      const appMenuOpen = !document.getElementById("appMenuPanel").classList.contains("hidden");
      const activeBeforeF6 = document.activeElement;
      const f6BehindMenuEv = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
      window.dispatchEvent(f6BehindMenuEv);
      await wait(15);
      const f6BlockedBehindAppMenu = f6BehindMenuEv.defaultPrevented
        && document.activeElement === activeBeforeF6
        && document.activeElement !== document.getElementById("source")
        && document.activeElement !== document.getElementById("preview");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

      return {
        langs,
        perLang,
        f1StackedOverGuide,
        kbdFont,
        f1ClosedShortcutsOnly,
        shortcutsStackedOverGuide,
        escClosedShortcutsOnly,
        escClosedGuide,
        appMenuOpen,
        f6BlockedBehindAppMenu,
      };
    },
    { windowSize: "1280,800", headScript: mockDirPickerHeadScript }
  );

  assert.equal(guideResults.langs.length, 13, "tested all 13 languages");
  const enHeadings = guideResults.perLang.en.h2s;
  assert.deepEqual(enHeadings, ["Open", "Write", "Save", "Find", "Print"], "English quick guide has 5 expected headings");
  for (const lang of guideResults.langs) {
    const info = guideResults.perLang[lang];
    assert.equal(info.h2Count, 5, `${lang}: quick guide has 5 headings`);
    assert.equal(info.hasNpm, false, `${lang}: quick guide must not mention npm`);
    assert.equal(info.hasReadmeSuffixOnBtn, false, `${lang}: menu button has no (README) or (EN) suffix`);
    assert.equal(info.hasEnBadgeOnQuick, false, `${lang}: quick guide title has no (EN) badge`);
    assert.equal(info.titleDetailedHasEn, lang !== "en" && lang !== "ja", `${lang}: detailed guide (EN) badge only for non-en/ja`);
    assert.equal(info.detailedLooksLikeReadme, true, `${lang}: detailed guide loads full README`);
    assert.equal(info.detailedHasBack, true, `${lang}: detailed guide shows Back button`);
    assert.equal(info.backRestoredQuick, true, `${lang}: Back button returns to concise guide`);
    if (lang !== "en") {
      assert.notDeepEqual(info.h2s, enHeadings, `${lang}: 5 headings are localized`);
    }
  }
  assert.equal(guideResults.f1StackedOverGuide, true, "F1 inside quick guide stacks shortcuts modal on top");
  assert.ok(guideResults.kbdFont.includes("mono") || guideResults.kbdFont.includes("consolas") || guideResults.kbdFont.includes("cascadia"), `.shortcuts-kbd uses monospace font (got ${guideResults.kbdFont})`);
  assert.equal(guideResults.f1ClosedShortcutsOnly, true, "second F1 closes shortcuts modal and leaves quick guide open");
  assert.equal(guideResults.shortcutsStackedOverGuide, true, "Keyboard shortcuts button inside quick guide opens shortcuts modal on top");
  assert.equal(guideResults.escClosedShortcutsOnly, true, "Esc closes shortcuts modal first and leaves quick guide open");
  assert.equal(guideResults.escClosedGuide, true, "second Esc closes quick guide");
  assert.equal(guideResults.appMenuOpen, true, "app menu opened");
  assert.equal(guideResults.f6BlockedBehindAppMenu, true, "F6 is blocked when non-modal app menu is open");

  // Scenario H2: Download-only browser environment (no showSaveFilePicker / showOpenFilePicker) shows Download save guidance
  const downloadGuideRes = runChromiumScenario(
    "concise-guide-download-env",
    async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const langSelect = document.getElementById("langSelect");
      langSelect.value = "en";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(15);
      document.getElementById("readmeBtn").click();
      await wait(20);
      const enText = document.getElementById("readmeBody").textContent || "";
      langSelect.value = "ja";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(15);
      const jaText = document.getElementById("readmeBody").textContent || "";
      return { enText, jaText };
    },
    {
      windowSize: "1280,800",
      headScript: `try { delete window.showOpenFilePicker; delete window.showSaveFilePicker; delete window.showDirectoryPicker; } catch {} Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true }); Object.defineProperty(window, "showSaveFilePicker", { value: undefined, configurable: true });`,
    }
  );
  assert.match(downloadGuideRes.enText, /Download/i, "download-only browser shows Download save explanation in English");
  assert.match(downloadGuideRes.jaText, /ダウンロード/, "download-only browser shows Download save explanation in Japanese");
  console.log("OK Chromium concise 5-topic user guide across 13 languages, detailed toggle, shortcuts stack, and download-only save text");
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
