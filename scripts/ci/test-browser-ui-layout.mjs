import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const html = readFileSync(new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url), "utf8");

// Top-level functions of the page's script are indented by six spaces.
function extractFunction(name) {
  const source = new RegExp(`^ {6}function ${name}\\([\\s\\S]*?^ {6}\\}$`, "m").exec(html)?.[0];
  assert.ok(source, `${name} not found`);
  return source;
}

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
        window.addEventListener("load", () => setTimeout(() => {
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
            const notices = document.getElementById("noticeArea");
            check(notices.getBoundingClientRect().height === 0, "the notice area takes no space while it is empty");
            const layoutTop = document.querySelector(".layout").getBoundingClientRect().top;
            const t = (_group, key) => key;
            const setUiTooltip = () => {};
            ${extractFunction("createNoticeElement")}
            for (let i = 0; i < 5; i += 1) {
              notices.append(createNoticeElement({
                kind: "saveFailed", title: () => "note.md has not been saved.", text: () => "There is not enough free space.",
                details: "QuotaExceededError", actions: [{ label: () => "Save again" }, { label: () => "Save As" }]
              }, () => {}));
            }
            const row = notices.firstElementChild.getBoundingClientRect().height;
            const noticesHeight = notices.getBoundingClientRect().height;
            check(noticesHeight <= row * 3 + 1 && noticesHeight <= innerHeight / 4 + 1,
              "five notices are " + noticesHeight + "px high, one is " + row + "px");
            check(noticesHeight > row * 2, "more than two notices are visible at once");
            check(notices.scrollHeight > notices.clientHeight, "the other notices can be reached by scrolling");
            check(document.querySelector(".layout").getBoundingClientRect().top - layoutTop <= noticesHeight + 6,
              "the text moves down by the height of the notices only");
            check(document.getElementById("source").getBoundingClientRect().height > innerHeight / 3,
              "the text stays visible below five notices");
            notices.replaceChildren();
            check(document.querySelector(".layout").getBoundingClientRect().top === layoutTop, "the text moves back up");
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
