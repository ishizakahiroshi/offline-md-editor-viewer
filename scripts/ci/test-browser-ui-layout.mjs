import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const html = readFileSync(new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url), "utf8");

assert.match(html, /\.document-tabs\s*\{[^}]*overflow-y:\s*hidden;/s, "tab strip hides unnecessary vertical scrolling");
assert.match(html, /\.icon-btn\.document-tab-add\s*\{[^}]*height:\s*var\(--control-height\);/s, "new-tab button has a square control height");
assert.match(html, /\.find-replace-bar\s*\{[^}]*z-index:\s*20;/s, "find and replace controls stack above the editor text");
assert.match(html, /<button id="versionHistoryBtn"[^>]*>[\s\S]*?class="app-menu-action-icon"[\s\S]*?id="versionHistoryText"/,
  "save history action includes the standard icon and text layout");
assert.ok(!html.includes('document.getElementById("versionHistoryBtn").textContent'), "history text targets its content span");
console.log("OK UI layout structure");

if (process.argv[2] === "--chromium") {
  const temp = mkdtempSync(join(tmpdir(), "md-ui-layout-"));
  try {
    const checks = `
      <script>
        window.addEventListener("load", () => setTimeout(async () => {
          try {
            const check = (condition, message) => { if (!condition) throw new Error(message); };
            const bar = document.getElementById("currentDocumentBar");
            const tabs = document.getElementById("documentTabs");
            const activeTab = tabs.querySelector(".document-tab.is-active");
            const addButton = document.getElementById("newDocumentTabBtn");
            const barRect = bar.getBoundingClientRect();
            const tabRect = activeTab.getBoundingClientRect();
            const addRect = addButton.getBoundingClientRect();
            check(getComputedStyle(tabs).overflowY === "hidden", "single-tab strip has no vertical scrollbar");
            check(Math.abs(addRect.width - addRect.height) < 1, "new-tab button is square");
            check(Math.abs(tabRect.bottom - (barRect.bottom - 1)) < 2,
              "active tab meets the document bar bottom border");
            check(getComputedStyle(activeTab).borderTopStyle === "solid" && tabRect.top >= tabs.getBoundingClientRect().top,
              "active tab top border is not clipped");
            const findBar = document.getElementById("findReplaceBar");
            const editorBody = document.querySelector(".editor-body");
            findBar.classList.remove("hidden");
            check(Math.abs(findBar.getBoundingClientRect().top -
              (editorBody.getBoundingClientRect().top + 10)) < 2,
            "find bar is anchored near the top of the editor");
            for (const id of ["findNextBtn", "showReplaceBtn"]) {
              const button = document.getElementById(id);
              const rect = button.getBoundingClientRect();
              const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              const hitLabel = hit
                ? hit.tagName + "#" + hit.id + "." + (typeof hit.className === "string" ? hit.className : "")
                : "nothing";
              check(button.contains(hit), id + " is covered by " + hitLabel);
            }
            document.getElementById("replaceRow").classList.remove("hidden");
            for (const id of ["replaceOneBtn", "replaceAllBtn"]) {
              const button = document.getElementById(id);
              const rect = button.getBoundingClientRect();
              check(button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
                id + " is covered by the editor text");
            }
            findBar.classList.add("hidden");
            document.getElementById("replaceRow").classList.add("hidden");
            document.getElementById("appMenuBtn").click();
            const menu = document.getElementById("appMenuPanel");
            check(!menu.classList.contains("hidden"), "app menu opens");
            for (const id of ["langSelect", "fontSizeSelect", "densitySelect", "themeSelect"]) {
              const control = document.getElementById(id);
              check(control.parentElement.classList.contains("app-menu-row"),
                id + " has no decorative wrapper");
            }
            for (const id of ["fileTreeShowAllToggle", "externalLinksToggle", "mathTypesettingToggle"]) {
              const toggle = document.getElementById(id);
              check(toggle.closest(".app-menu-control-stack") && !toggle.closest(".lang-wrap"),
                id + " has no decorative wrapper");
            }
            const historyText = document.getElementById("versionHistoryText");
            check(historyText.getBoundingClientRect().height <=
              parseFloat(getComputedStyle(historyText).lineHeight) + 1,
              "save history stays on one line");
            await window.MathJax.startup.promise;
            const source = document.getElementById("source");
            source.value = [
              "Inline: $x^2$",
              "",
              "$$" + String.fromCharCode(92) + "frac{a}{b}$$",
              "",
              String.fromCharCode(96, 96, 96) + "tex",
              "$x^2$",
              String.fromCharCode(96, 96, 96)
            ].join(String.fromCharCode(10));
            source.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 700));
            const preview = document.getElementById("preview");
            check(preview.querySelectorAll("mjx-container").length >= 2,
              "Markdown rendering did not typeset inline and display TeX");
            check(!preview.querySelector("pre mjx-container"), "MathJax changed code-block text");
            const mathToggle = document.getElementById("mathTypesettingToggle");
            check(mathToggle.checked, "MathJax preview is not enabled by default");
            mathToggle.checked = false;
            mathToggle.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 200));
            check(!preview.querySelector("mjx-container"), "disabling MathJax did not restore plain TeX text");
            check(localStorage.getItem("offline_md_editor_viewer_math_typesetting_enabled") === "false",
              "MathJax preference was not persisted");
            mathToggle.checked = true;
            mathToggle.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 700));
            check(preview.querySelectorAll("mjx-container").length >= 2, "enabling MathJax did not re-typeset the preview");
            check(!performance.getEntriesByType("resource").some(({ name }) => /^https?:/i.test(name)),
              "MathJax requested a remote resource");
            document.documentElement.dataset.uiLayoutTest = "passed";
          } catch (error) {
            document.documentElement.dataset.uiLayoutTest = String(error.message || error);
          }
        }, 100));
      </script>
    `;
    const fixture = join(temp, "ui-layout.html");
    cpSync(new URL("../../apps/browser/lib/", import.meta.url), join(temp, "lib"), { recursive: true });
    writeFileSync(fixture, html.replace("</body>", checks + "</body>"));
    const run = spawnSync(process.argv[3], [
      "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run",
      "--no-default-browser-check", "--window-size=1280,900",
      "--user-data-dir=" + join(temp, "profile"), "--dump-dom", "--virtual-time-budget=3000",
      pathToFileURL(fixture).href
    ], { encoding: "utf8", maxBuffer: 8_000_000, timeout: 40_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr.slice(-500));
    assert.equal(/<html\b[^>]*data-ui-layout-test="([^"]+)"/.exec(run.stdout)?.[1], "passed");
    console.log("OK Chromium tab and app-menu layout");
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
