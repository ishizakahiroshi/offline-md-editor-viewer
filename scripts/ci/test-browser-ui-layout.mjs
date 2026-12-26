import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const html = readFileSync(new URL("../../apps/browser/offline-md-editor-viewer.html", import.meta.url), "utf8");

// Top-level functions of the page's script are indented by six spaces.
function extractFunction(name) {
  const source = new RegExp(`^ {6}function ${name}\\([\\s\\S]*?^ {6}\\}$`, "m").exec(html)?.[0];
  assert.ok(source, `${name} not found`);
  return source;
}

assert.match(html, /\.document-tabs\s*\{[^}]*overflow-y:\s*hidden;/s, "tab strip hides unnecessary vertical scrolling");
assert.match(html, /\.icon-btn\.document-tab-add\s*\{[^}]*height:\s*var\(--control-height\);/s, "new-tab button has a square control height");
assert.match(html, /\.editor-body\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\);/s, "editor body reserves a docked top row for find/replace");
assert.match(html, /\.find-replace-bar\s*\{[^}]*grid-row:\s*1;[^}]*background:\s*var\(--bg-elev\);/s, "find/replace bar is a docked opaque row above the editor");
assert.doesNotMatch(html, /\.find-replace-bar\s*\{[^}]*position:\s*absolute;/s, "find/replace bar does not float over editor text");
assert.match(html, /\.editor-main-row\s*\{[^}]*grid-row:\s*2;/s, "editor main row is pinned to row 2 so hiding find bar keeps full height");
assert.match(html, /\.app-menu\s*\{[^}]*overflow-y:\s*auto;/s, "app menu allows vertical scrolling");
assert.doesNotMatch(html, /\.app-menu\s*\{[^}]*overflow:\s*hidden;/s, "app menu does not clip overflow items");
assert.match(html, /@media\s*\(max-height:\s*600px\)/, "compact height media query exists");
assert.match(html, /<button id="versionHistoryBtn"[^>]*>[\s\S]*?class="app-menu-action-icon"[\s\S]*?id="versionHistoryText"/,
  "save history action includes the standard icon and text layout");
assert.ok(!html.includes('document.getElementById("versionHistoryBtn").textContent'), "history text targets its content span");

// Static check: every non-print UI font-size declaration must use --app-font-scale, --pane-font-scale, --source-font-size, em, or inherit.
{
  const styleStart = html.indexOf("<style>");
  const styleEnd = html.indexOf("</style>", styleStart);
  assert.ok(styleStart >= 0 && styleEnd > styleStart, "<style> block exists");
  const lines = html.slice(styleStart, styleEnd).split("\n");
  let inPrint = false;
  let braceDepth = 0;
  let printDepth = -1;
  const unscaled = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/@media\s+print/.test(line)) { inPrint = true; printDepth = braceDepth; }
    if (line.includes("{")) braceDepth += (line.match(/\{/g) || []).length;
    for (const m of line.matchAll(/font-size\s*:\s*([^;}]+)/g)) {
      const val = m[1].trim();
      if (inPrint || line.includes("sharing-print") || line.includes("#sharingPaper")) continue;
      const isScaled = /--app-font-scale|--pane-font-scale|--source-font-size|--sharing-print-scale/.test(val);
      const isRelativeEm = /(?:^|[\s(])\d*\.?\d+em\b/.test(val);
      const isInherit = /^inherit\b/.test(val);
      if (!isScaled && !isRelativeEm && !isInherit) unscaled.push(line.trim());
    }
    if (line.includes("}")) {
      braceDepth -= (line.match(/\}/g) || []).length;
      if (inPrint && braceDepth <= printDepth) { inPrint = false; printDepth = -1; }
    }
  }
  assert.deepEqual(unscaled, [], `unscaled UI font-size rules found: ${unscaled.join(" | ")}`);
}

// Verify positionAnchoredPopover clamps all 4 edges inside the viewport for every width/height combination.
{
  const ctx = vm.createContext({ Number, Math, window: { innerWidth: 0, innerHeight: 0 }, document: { documentElement: {} } });
  vm.runInContext(extractFunction("positionAnchoredPopover"), ctx);
  for (const vw of [390, 720, 1101, 1440]) {
    for (const vh of [325, 450, 650]) {
      ctx.window.innerWidth = vw;
      ctx.window.innerHeight = vh;
      const pop = {
        style: {},
        offsetWidth: Math.min(320, vw - 16),
        offsetHeight: 740,
        scrollHeight: 740,
        getBoundingClientRect() { return { width: this.offsetWidth, height: this.offsetHeight }; },
      };
      const anchor = { getBoundingClientRect: () => ({ left: vw - 52, right: vw - 12, top: 8, bottom: 44 }) };
      ctx.positionAnchoredPopover(pop, anchor, { align: "right", gap: 8, margin: 8 });
      const left = parseFloat(pop.style.left);
      const top = parseFloat(pop.style.top);
      const maxH = parseFloat(pop.style.maxHeight);
      const renderedH = Math.min(pop.scrollHeight, maxH);
      assert.ok(left >= 8, `left >= 8 at ${vw}x${vh} (got ${left})`);
      assert.ok(left + pop.offsetWidth <= vw - 8 + 1, `right <= vw-8 at ${vw}x${vh}`);
      assert.ok(top >= 8, `top >= 8 at ${vw}x${vh} (got ${top})`);
      assert.ok(top + renderedH <= vh - 8 + 1, `bottom <= vh-8 at ${vw}x${vh}`);
      assert.equal(pop.style.overflowY, "auto", `scrollable at ${vw}x${vh}`);
    }
  }
  // Bottom-anchored popover on a short 325px viewport flips above instead of clipping below.
  ctx.window.innerWidth = 390;
  ctx.window.innerHeight = 325;
  const bottomPop = {
    style: {},
    offsetWidth: 180,
    offsetHeight: 90,
    scrollHeight: 90,
    getBoundingClientRect() { return { width: 180, height: 90 }; },
  };
  ctx.positionAnchoredPopover(bottomPop, { getBoundingClientRect: () => ({ left: 320, right: 356, top: 256, bottom: 290 }) }, { align: "right", gap: 6, margin: 8 });
  const bTop = parseFloat(bottomPop.style.top);
  const bMaxH = parseFloat(bottomPop.style.maxHeight);
  assert.ok(bTop >= 8, `bottom-anchor top >= 8 (got ${bTop})`);
  assert.ok(bTop + Math.min(90, bMaxH) <= 325 - 8 + 1, `bottom-anchor stays inside 325px viewport (top=${bTop})`);
  assert.ok(bTop + 90 <= 256, "bottom-anchor flips above its trigger button");
}
console.log("OK UI layout structure");

if (process.argv[2] === "--chromium") {
  const temp = mkdtempSync(join(tmpdir(), "md-ui-layout-"));
  try {
    // One file in memory behind the browser's save dialog, so that the page really saves. Neither the
    // file nor the save history touches the disk: Chrome's virtual time does not wait for that.
    const fakeFile = `
      <script>
        window.showOpenFilePicker = async () => [];
        Object.defineProperty(window, "indexedDB", { value: { open() {
          const request = { error: new Error("no database in this test") };
          setTimeout(() => request.onerror(), 0);
          return request;
        } } });
        window.showSaveFilePicker = async () => {
          let data = new Uint8Array(0);
          const handle = {
            kind: "file", name: "note.md", isSameEntry: async other => other === handle, requestPermission: async () => "granted",
            getFile: async () => ({ name: "note.md", size: data.length, arrayBuffer: async () => data.slice().buffer }),
            createWritable: async () => ({ write: async next => { data = new Uint8Array(next).slice(); }, close: async () => {}, abort: async () => {} })
          };
          return handle;
        };
      </script>
    `;
    const saveSteps = `
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      const byId = id => document.getElementById(id);
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const layout = document.querySelector(".layout");
      const fileStatusBar = byId("fileStatusBar");
      ${extractFunction("isSaveStateVisible")}
      const type = () => {
        byId("source").focus();
        document.execCommand("insertText", false, "x");
        check(!byId("saveStateGroup").hidden && byId("saveStateText").textContent.startsWith("●"), "typing is shown as unsaved");
      };
      const save = async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
        for (let i = 0; i < 40 && !byId("saveStateText").textContent.startsWith("✓"); i += 1) {
          await wait(25);
          // The page asks for a click before it opens the dialog, as no real key was pressed, and says
          // that the save history cannot be written.
          if (!byId("confirmOverlay").hidden) byId("confirmOkBtn").click();
        }
        check(byId("saveStateText").textContent.startsWith("✓"), "the save is shown: " + byId("saveStateText").textContent);
      };
    `;
    const report = `.then(() => "passed", error => String(error.message || error))
      .then(result => { document.documentElement.dataset.uiLayoutTest = result; });`;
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
            const sourceEl = document.getElementById("source");
            const sourceHeightClosedBefore = sourceEl.getBoundingClientRect().height;
            check(sourceHeightClosedBefore > 100, "editor has full height with find bar hidden");
            findBar.classList.remove("hidden");
            const findRect = findBar.getBoundingClientRect();
            const sourceRectWithFind = sourceEl.getBoundingClientRect();
            check(Math.abs(findRect.top - editorBody.getBoundingClientRect().top) < 2,
              "find bar docks flush at the top of the editor");
            check(sourceRectWithFind.top >= findRect.bottom - 1,
              "editor text starts below the find bar (no overlap on line 1)");
            check(sourceRectWithFind.height > 100, "editor keeps positive height with find bar open");
            const bgColor = getComputedStyle(findBar).backgroundColor;
            check(bgColor.startsWith("rgb(") && !bgColor.startsWith("rgba(0, 0, 0, 0)"),
              "find bar has an opaque background: " + bgColor);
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
            const findWithReplaceRect = findBar.getBoundingClientRect();
            const sourceRectWithReplace = sourceEl.getBoundingClientRect();
            check(sourceRectWithReplace.top >= findWithReplaceRect.bottom - 1,
              "editor text stays below the expanded find/replace bar");
            check(sourceRectWithReplace.height > 100, "editor keeps positive height with replace row open");
            for (const id of ["replaceOneBtn", "replaceAllBtn"]) {
              const button = document.getElementById(id);
              const rect = button.getBoundingClientRect();
              check(button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
                id + " is covered by the editor text");
            }
            findBar.classList.add("hidden");
            document.getElementById("replaceRow").classList.add("hidden");
            check(Math.abs(sourceEl.getBoundingClientRect().height - sourceHeightClosedBefore) < 2,
              "closing find bar restores full editor height without collapsing");
            document.getElementById("appMenuBtn").click();
            const menu = document.getElementById("appMenuPanel");
            check(!menu.classList.contains("hidden"), "app menu opens");
            for (const id of ["langSelect", "fontSizeSelect", "densitySelect", "themeSelect"]) {
              const control = document.getElementById(id);
              check(control.parentElement.classList.contains("app-menu-row"),
                id + " has no decorative wrapper");
            }
            for (const id of ["fileTreeShowAllToggle", "externalLinksToggle", "mathTypesettingToggle", "keepWorkToggle"]) {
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
    // Side by side: the state of the save is in the status bar.
    const saveChecks = `
      <script>
        window.addEventListener("load", () => setTimeout(() => { (async () => {
          ${saveSteps}
          const group = byId("saveStateGroup"), undo = byId("undoSaveBtn");
          type();
          check(isSaveStateVisible(), "the status bar is on screen next to the preview");
          // The bar keeps its height when the document is opened, edited and saved, whatever its width:
          // otherwise the last lines of the text move at every save.
          const heights = async () => {
            const result = {};
            for (const lang of ["en", "ja", "de", "ru"]) {
              byId("langSelect").value = lang;
              byId("langSelect").dispatchEvent(new Event("change", { bubbles: true }));
              for (let width = 340; width <= 900; width += 20) {
                fileStatusBar.style.width = width + "px";
                result[lang + " " + width] = fileStatusBar.getBoundingClientRect().height;
                check(fileStatusBar.scrollWidth <= fileStatusBar.clientWidth, "nothing is cut off in " + lang + " at " + width);
              }
            }
            fileStatusBar.style.width = "";
            return result;
          };
          const steps = { unsaved: await heights() };
          group.hidden = true;
          steps.opened = await heights();
          await save();
          check(undo.hidden, "a new file has nothing to go back to");
          type();
          await save();
          check(!undo.hidden && getComputedStyle(undo).visibility === "visible", "the second save can be undone");
          steps.saved = await heights();
          type();
          check(!undo.hidden, "and still can while typing goes on");
          steps.edited = await heights();
          for (const [step, result] of Object.entries(steps)) for (const [place, height] of Object.entries(result)) {
            check(height === steps.saved[place], place + "px: " + step + " " + height + ", saved " + steps.saved[place]);
          }
          // After a save, Tab stays in the text. Esc and then Tab leaves it, and must not land on the
          // button that rewrites the file: Space would press it.
          const pressInText = key => {
            const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
            byId("source").dispatchEvent(event);
            return event.defaultPrevented;
          };
          await save();
          const saved = byId("source").value;
          byId("source").setSelectionRange(saved.length, saved.length);
          check(pressInText("Tab") && byId("source").value === saved + "  ", "Tab goes into the text");
          // Esc closing the find bar must not arm Esc->Tab escape out of the editor.
          byId("openFindBtn").click();
          byId("source").focus();
          byId("source").setSelectionRange(byId("source").value.length, byId("source").value.length);
          pressInText("Escape");
          check(byId("findReplaceBar").classList.contains("hidden"), "Esc closes the find bar");
          const beforeFindTab = byId("source").value;
          check(pressInText("Tab") && byId("source").value === beforeFindTab + "  ", "Tab after closing find bar still indents");
          pressInText("Escape");
          check(!pressInText("Tab") && byId("source").value === beforeFindTab + "  ", "Tab after plain Esc is left to the browser");
          const stops = [...document.querySelectorAll("textarea, button, select, input, a[href], [tabindex]")]
            .filter(item => item.tabIndex >= 0 && !item.disabled && item.checkVisibility({ visibilityProperty: true }));
          check(stops[stops.indexOf(byId("source")) + 1] === byId("encodingSelect"), "Tab from the text goes to the encoding first");
          check(group.getBoundingClientRect().left <= byId("encodingSelect").getBoundingClientRect().left, "the state is at the left end");
          // Text on the bar and in a red notice stays readable in every theme.
          const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          const luminance = (...layers) => {
            canvas.clearRect(0, 0, 1, 1);
            for (const layer of layers) { canvas.fillStyle = layer; canvas.fillRect(0, 0, 1, 1); }
            const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map(value => {
              value /= 255;
              return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          const notice = document.createElement("div");
          notice.className = "notice is-error";
          notice.innerHTML = '<p class="notice-details">QuotaExceededError</p>';
          byId("noticeArea").append(notice);
          const colorOf = (element, name) => getComputedStyle(element)[name];
          for (const theme of ["dark", "blue", "light"]) {
            document.documentElement.dataset.theme = theme;
            const tint = /rgba\\([^)]*\\)/.exec(colorOf(notice, "backgroundImage"))[0];
            for (const [name, ratio] of [
              ["unsaved mark", contrast(luminance(colorOf(byId("saveStateText"), "color")), luminance(colorOf(fileStatusBar, "backgroundColor")))],
              ["notice details", contrast(luminance(colorOf(notice.firstChild, "color")), luminance(colorOf(notice, "backgroundColor"), tint))],
            ]) check(ratio >= 4.5, name + " in " + theme + ": " + ratio.toFixed(2));
          }
          notice.remove();
          // Without the source panel, nothing of the status bar is on screen: the notice takes over.
          byId("toggleSourceBtn").querySelector("input").click();
          check(!isSaveStateVisible(), "the status bar is gone with the source panel");
          check(document.querySelectorAll("#noticeArea .notice").length === 0, "no notice is needed while the bar is on screen");
        })()${report} }, 100));
      </script>
    `;
    // Small window: the panels are stacked and the status bar is below the visible part.
    const stackedChecks = `
      <script>
        window.addEventListener("load", () => setTimeout(() => { (async () => {
          ${saveSteps}
          type();
          const rect = fileStatusBar.getBoundingClientRect();
          check(rect.height > 0 && rect.top >= layout.getBoundingClientRect().bottom, "the status bar is below the visible part");
          check(!isSaveStateVisible(), "and does not count as visible");
          await save();
          type();
          await save();
          const titles = () => [...document.querySelectorAll("#noticeArea .notice strong")].map(item => item.textContent[0]).join();
          check(titles() === "✓", "a notice says that the text was saved: " + titles());
          type();
          check(titles() === "●", "and stops saying so as soon as typing goes on: " + titles());
        })()${report} }, 100));
      </script>
    `;
    // Table editor: 30x8 table keeps OK visible on desktop and mobile widths, and Esc asks before discarding edits.
    const tableChecks = `
      <script>
        window.addEventListener("load", () => setTimeout(() => { (async () => {
          const check = (condition, message) => { if (!condition) throw new Error(message); };
          const byId = id => document.getElementById(id);
          const cols = Array.from({ length: 8 }, (_, i) => "Col" + (i + 1));
          const header = "| " + cols.join(" | ") + " |";
          const sep = "| " + cols.map(() => "---").join(" | ") + " |";
          const rows = Array.from({ length: 29 }, (_, r) => "| " + cols.map((_, c) => "R" + (r + 1) + "C" + (c + 1)).join(" | ") + " |");
          const md = [header, sep, ...rows].join("\\n");
          const source = byId("source");
          source.focus();
          document.execCommand("insertText", false, md);
          source.setSelectionRange(2, 2);
          const openTable = async () => {
            byId("commandPaletteBtn").click();
            const input = byId("commandPaletteInput");
            input.value = "table";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            const item = document.querySelector("#commandPaletteList .command-palette-item");
            check(!!item, "table command found in palette");
            item.click();
            await new Promise(resolve => setTimeout(resolve, 0));
            const dialog = document.querySelector("dialog.editing-dialog[open]");
            check(!!dialog, "table dialog opened");
            return dialog;
          };
          const okButtonOf = dialog => [...dialog.querySelectorAll(".editing-actions button")].at(-2);
          const checkOkVisible = (dialog, label) => {
            const ok = okButtonOf(dialog);
            const rect = ok.getBoundingClientRect();
            check(rect.width > 0 && rect.height > 0, label + ": OK has size");
            check(rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth,
              label + ": OK is inside the viewport (" + Math.round(rect.bottom) + " <= " + innerHeight + ")");
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            check(ok.contains(hit), label + ": OK is reachable at its center");
          };
          const dialog = await openTable();
          checkOkVisible(dialog, "initial");
          const body = dialog.querySelector(".editing-body");
          check(!!body && body.scrollHeight > body.clientHeight, "table body scrolls vertically");
          body.scrollTop = body.scrollHeight;
          checkOkVisible(dialog, "after scroll");
          // Unedited table closes immediately on Esc.
          const uneditedEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
          dialog.dispatchEvent(uneditedEsc);
          if (dialog.open) {
            const cancel = new Event("cancel", { cancelable: true });
            if (dialog.dispatchEvent(cancel)) dialog.close();
          }
          check(!dialog.open, "unedited table closes on first Esc");
          // Reopen, edit one cell, and press Esc twice: dialog must stay open with edits intact.
          const edited = await openTable();
          const firstCell = edited.querySelector("table input");
          firstCell.value = "ChangedCell";
          firstCell.dispatchEvent(new Event("input", { bubbles: true }));
          // IME Escape (compositionstart -> input -> keydown(isComposing) -> cancel -> compositionend) must neither show confirm nor close.
          edited.dispatchEvent(new Event("compositionstart", { bubbles: true }));
          edited.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
          const imeCancel = new Event("cancel", { cancelable: true });
          edited.dispatchEvent(imeCancel);
          edited.dispatchEvent(new Event("compositionend", { bubbles: true }));
          check(edited.open && imeCancel.defaultPrevented && edited.querySelector(".editing-confirm")?.hidden !== false, "IME Esc leaves dialog alone");
          const pressEsc = () => {
            const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
            edited.dispatchEvent(ev);
            if (!ev.defaultPrevented && edited.open) {
              const cancel = new Event("cancel", { cancelable: true });
              if (edited.dispatchEvent(cancel)) edited.close();
            }
          };
          pressEsc();
          const confirmBox = edited.querySelector(".editing-confirm");
          check(edited.open && confirmBox && !confirmBox.hidden, "first Esc shows inline discard confirm");
          const confirmBtns = [...confirmBox.querySelectorAll("button")];
          check(confirmBtns.length === 2 && document.activeElement === confirmBtns[1], "focus moves to Continue editing");
          pressEsc();
          check(edited.open && edited.querySelector("table input").value === "ChangedCell", "second Esc keeps the edited table open");
          // Continuing returns to editing; OK saves the change.
          confirmBtns[1].click();
          check(confirmBox.hidden && edited.querySelector("table input").value === "ChangedCell", "Continue hides confirm and keeps edit");
          okButtonOf(edited).click();
          check(!edited.open && source.value.includes("ChangedCell"), "OK applies the edited cell");
          // Reopen, edit, press Cancel -> Discard -> closes without saving.
          const discardDlg = await openTable();
          const cell2 = discardDlg.querySelector("table input");
          cell2.value = "ThrownAway";
          cell2.dispatchEvent(new Event("input", { bubbles: true }));
          [...discardDlg.querySelectorAll(".editing-actions button")].at(-1).click();
          const confirm2 = discardDlg.querySelector(".editing-confirm");
          check(discardDlg.open && confirm2 && !confirm2.hidden, "Cancel on edited table asks before discarding");
          confirm2.querySelectorAll("button")[0].click();
          check(!discardDlg.open && !source.value.includes("ThrownAway"), "Discard closes without changing source");
          // A closed dialog must stay hidden (display only on [open]).
          const closedDlg = document.createElement("dialog");
          closedDlg.className = "editing-dialog";
          document.body.append(closedDlg);
          check(getComputedStyle(closedDlg).display === "none", "closed editing-dialog stays hidden");
          closedDlg.remove();
        })()${report} }, 100));
      </script>
    `;
    const makeViewportCheck = ({ minLines, checkFindBar = false, checkSingleRows = false }) => {
      const fn = async function(opts) {
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const byId = (id) => document.getElementById(id);
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));

        // 1) App menu stays strictly inside viewport on all 4 edges and scrolls to bottom items.
        byId("appMenuBtn").click();
        await wait(60);
        const menu = byId("appMenuPanel");
        check(!menu.classList.contains("hidden"), "app menu opens");
        const mRect = menu.getBoundingClientRect();
        check(mRect.left >= 7, "app menu left inside viewport: " + mRect.left);
        check(mRect.top >= 7, "app menu top inside viewport: " + mRect.top);
        check(mRect.right <= window.innerWidth - 7, "app menu right inside viewport: " + mRect.right + " / " + window.innerWidth);
        check(mRect.bottom <= window.innerHeight - 7, "app menu bottom inside viewport: " + mRect.bottom + " / " + window.innerHeight);
        menu.scrollTop = menu.scrollHeight;
        await wait(40);
        const resetRect = byId("resetSettingsBtn").getBoundingClientRect();
        check(resetRect.bottom <= mRect.bottom + 2 && resetRect.top >= mRect.top - 2, "bottom reset button reachable by scrolling");
        byId("appMenuBtn").click();
        await wait(40);

        // 2) Load a document with multiple lines so status bar & editor metrics activate.
        const source = byId("source");
        source.value = Array.from({ length: 30 }, (_, i) => "Line " + (i + 1) + " sample content").join("\n");
        source.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(250);

        if (opts.checkSingleRows) {
          const toolbar = document.querySelector(".toolbar");
          const newBtnRect = byId("newBtn").getBoundingClientRect();
          const gearRect = byId("appMenuBtn").getBoundingClientRect();
          check(Math.abs(newBtnRect.top - gearRect.top) < 8, "toolbar gear stays on row 1 (" + newBtnRect.top + " vs " + gearRect.top + ")");
          check(toolbar.getBoundingClientRect().height <= 56, "toolbar is single row (" + toolbar.getBoundingClientRect().height + "px)");
          const statusBar = byId("fileStatusBar");
          check(statusBar.getBoundingClientRect().height <= 38, "status bar is single row (" + statusBar.getBoundingClientRect().height + "px)");
        }

        if (opts.minLines > 0) {
          const srcRect = source.getBoundingClientRect();
          const srcStyle = getComputedStyle(source);
          const padTop = parseFloat(srcStyle.paddingTop) || 0;
          const padBottom = parseFloat(srcStyle.paddingBottom) || 0;
          const lineH = parseFloat(srcStyle.lineHeight) || 24;
          const visibleTop = Math.max(srcRect.top + padTop, 0);
          const visibleBottom = Math.min(srcRect.bottom - padBottom, window.innerHeight);
          const visibleLines = (visibleBottom - visibleTop) / lineH;
          check(visibleLines >= opts.minLines, "visible editor lines " + visibleLines.toFixed(2) + " < " + opts.minLines);

          if (opts.checkFindBar) {
            byId("openFindBtn").click();
            await wait(100);
            const srcRectFind = source.getBoundingClientRect();
            const visFindTop = Math.max(srcRectFind.top + padTop, 0);
            const visFindBottom = Math.min(srcRectFind.bottom - padBottom, window.innerHeight);
            const visFindLines = (visFindBottom - visFindTop) / lineH;
            check(visFindLines >= 1, "visible editor lines with find bar " + visFindLines.toFixed(2) + " < 1");
            byId("findCloseBtn").click();
          }
        }
      };
      return `<script>window.addEventListener("load", () => setTimeout(() => { (${fn.toString()})(${JSON.stringify({ minLines, checkFindBar, checkSingleRows })})${report} }, 100));</script>`;
    };
    cpSync(new URL("../../apps/browser/lib/", import.meta.url), join(temp, "lib"), { recursive: true });
    for (const [index, [name, size, page]] of [
      ["tab and app-menu layout", "1280,900", html.replace("</body>", checks + "</body>")],
      ["status bar while editing and saving", "1280,900", html.replace("<head>", "<head>" + fakeFile).replace("</body>", saveChecks + "</body>")],
      ["save notice where the status bar is out of sight", "600,400", html.replace("<head>", "<head>" + fakeFile).replace("</body>", stackedChecks + "</body>")],
      ["table editor on desktop width", "1440,900", html.replace("</body>", tableChecks + "</body>")],
      ["table editor on narrow width", "390,844", html.replace("</body>", tableChecks + "</body>")],
      ["viewport menu & bounds 390x325", "390,325", html.replace("</body>", makeViewportCheck({ minLines: 0 }) + "</body>")],
      ["viewport menu & lines 720x450", "720,450", html.replace("</body>", makeViewportCheck({ minLines: 5 }) + "</body>")],
      ["viewport menu 1101x650", "1101,650", html.replace("</body>", makeViewportCheck({ minLines: 0 }) + "</body>")],
      ["viewport menu 1440x650", "1440,650", html.replace("</body>", makeViewportCheck({ minLines: 0 }) + "</body>")],
      ["200% zoom 683x384 single-row bars & 5+ lines", "683,384", html.replace("</body>", makeViewportCheck({ minLines: 5, checkSingleRows: true }) + "</body>")],
      ["200% zoom 683x325 3+ lines & find bar 1+ line", "683,325", html.replace("</body>", makeViewportCheck({ minLines: 3, checkFindBar: true, checkSingleRows: true }) + "</body>")],
      ...[720, 1101, 1152, 1280, 1440].map((w) => {
        const headerFn = async function() {
          const check = (condition, message) => { if (!condition) throw new Error(message); };
          const byId = (id) => document.getElementById(id);
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const source = byId("source");
          source.value = "# Heading\n\nSample text for toggle layout.";
          source.dispatchEvent(new Event("input", { bubbles: true }));
          await wait(200);
          for (const lang of ["ja", "de", "ru"]) {
            byId("langSelect").value = lang;
            byId("langSelect").dispatchEvent(new Event("change", { bubbles: true }));
            await wait(40);
            const wrapWrap = byId("wrapToggleWrap");
            const statusBar = byId("fileStatusBar");
            check(wrapWrap.parentElement === statusBar, lang + ": wrap toggle is inside #fileStatusBar");
            const wrapRect = wrapWrap.getBoundingClientRect();
            check(wrapRect.width > 40 && wrapRect.height > 10, lang + ": wrap toggle has clickable size");
            check(byId("wrapOffLabel").textContent !== "W:OFF", lang + ": wrap label is not abbreviated");

            const modeWrap = byId("modeToggleWrap");
            const moreBtn = byId("sourceHeaderMoreBtn");
            const modeVisible = !modeWrap.classList.contains("is-overflowed");
            const moreVisible = !moreBtn.hidden;
            check(modeVisible !== moreVisible, lang + ": exactly one of modeToggle or overflow button is visible");
            if (modeVisible) {
              check(byId("readModeLabel").textContent !== "R" && byId("editModeLabel").textContent !== "E", lang + ": mode labels are not abbreviated");
              const mRect = modeWrap.getBoundingClientRect();
              const headerRect = byId("sourceHeaderLeft").getBoundingClientRect();
              check(mRect.width > 40 && mRect.right <= headerRect.right + 2, lang + ": inline mode toggle fits inside header");
            } else {
              const bRect = moreBtn.getBoundingClientRect();
              check(bRect.width > 16 && bRect.height > 16, lang + ": overflow button is clickable");
              moreBtn.click();
              await wait(30);
              const menu = byId("sourceHeaderMoreMenu");
              check(!menu.classList.contains("hidden"), lang + ": overflow menu opens");
              const menuRect = menu.getBoundingClientRect();
              check(menuRect.right <= window.innerWidth - 7 && menuRect.left >= 7, lang + ": overflow menu stays inside viewport");
              moreBtn.click();
              await wait(20);
            }
          }
          // Focus mode exit button shows non-empty text within its button frame.
          byId("langSelect").value = "ja";
          byId("langSelect").dispatchEvent(new Event("change", { bubbles: true }));
          await wait(30);
          byId("zenModeBtn").click();
          await wait(60);
          const exitBtn = byId("zenExitBtn");
          const exitLabel = byId("zenExitLabel");
          check(document.body.classList.contains("zen-mode"), "focus mode entered");
          check(getComputedStyle(exitLabel).display !== "none" && exitLabel.textContent.trim().length > 0, "focus exit label is visible and non-empty");
          const btnRect = exitBtn.getBoundingClientRect();
          const lblRect = exitLabel.getBoundingClientRect();
          check(lblRect.width > 20 && lblRect.left >= btnRect.left - 1 && lblRect.right <= btnRect.right + 1, "focus exit label fits inside button");
          exitBtn.click();
          await wait(40);
          check(!document.body.classList.contains("zen-mode"), "clicking focus exit returns to normal view");
        };
        return [
          `header toggles & focus exit at ${w}px (ja/de/ru)`,
          `${w},760`,
          html.replace("</body>", `<script>window.addEventListener("load", () => setTimeout(() => { (${headerFn.toString()})()${report} }, 100));</script></body>`),
        ];
      }),
      (() => {
        const themeScaleFontFn = async function() {
          const check = (condition, message) => { if (!condition) throw new Error(message); };
          const byId = (id) => document.getElementById(id);
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const source = byId("source");
          source.value = "# Heading\n\n日本語の本文テスト。\n\nLine 2\nLine 3\n";
          source.dispatchEvent(new Event("input", { bubbles: true }));
          await wait(200);

          // 1. Compare medium (1.0) vs xlarge (1.3) computed font sizes across visible chrome elements
          byId("fontSizeSelect").value = "medium";
          byId("fontSizeSelect").dispatchEvent(new Event("change", { bubbles: true }));
          await wait(40);
          byId("appMenuBtn").click();
          await wait(30);
          const sampleSelectors = [
            "#appTitle",
            "#openBtn",
            "#langSelect",
            "#themeSelect",
            "#fontSizeSelect",
            "#densitySelect",
            "#sourceZoomIndicator",
            "#previewZoomIndicator",
            "#encodingSelect",
            "#lineEndingSelect",
            "#fileStatusBar .status-metric",
            "#fileStatusBar",
          ];
          const mediumSizes = sampleSelectors.map((sel) => {
            const el = document.querySelector(sel);
            check(el, "missing element: " + sel);
            return [sel, parseFloat(getComputedStyle(el).fontSize)];
          });
          byId("fontSizeSelect").value = "xlarge";
          byId("fontSizeSelect").dispatchEvent(new Event("change", { bubbles: true }));
          await wait(40);
          for (const [sel, medPx] of mediumSizes) {
            const el = document.querySelector(sel);
            const xlPx = parseFloat(getComputedStyle(el).fontSize);
            const expected = medPx * 1.3;
            check(Math.abs(xlPx - expected) <= 0.55, `${sel}: medium=${medPx}px xlarge=${xlPx}px expected=${expected.toFixed(2)}px`);
          }
          // Verify no text clipping on xlarge selects & status metrics
          for (const sel of ["#langSelect", "#themeSelect", "#fontSizeSelect", "#densitySelect", "#encodingSelect", "#fileStatusBar .status-metric"]) {
            const el = document.querySelector(sel);
            const r = el.getBoundingClientRect();
            const fs = parseFloat(getComputedStyle(el).fontSize);
            check(r.height >= fs + 2, `${sel}: height (${r.height.toFixed(1)}) clips font-size (${fs.toFixed(1)})`);
          }
          byId("appMenuBtn").click();
          await wait(20);

          // 2. Verify >= 4.5:1 WCAG contrast across dark, blue, and light themes
          function parseRgba(str) {
            const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/.exec(str);
            if (!m) return [0, 0, 0, 1];
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
          }
          function composite(fg, bg) {
            const a = fg[3];
            return [
              Math.round(fg[0] * a + bg[0] * (1 - a)),
              Math.round(fg[1] * a + bg[1] * (1 - a)),
              Math.round(fg[2] * a + bg[2] * (1 - a)),
              1,
            ];
          }
          function relLum([r, g, b]) {
            const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
          }
          function contrastRatio(fg, bg) {
            const l1 = relLum(fg), l2 = relLum(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          }

          // Open find bar with invalid regex so .find-count.error is active, and click line 1 so .line-number.is-selected is active
          source.focus();
          source.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
          await wait(30);
          byId("findRegexToggle").checked = true;
          byId("findRegexToggle").dispatchEvent(new Event("change", { bubbles: true }));
          byId("findInput").value = "[";
          byId("findInput").dispatchEvent(new Event("input", { bubbles: true }));
          await wait(50);
          const firstLineNum = document.querySelector(".line-number");
          if (firstLineNum) {
            firstLineNum.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
            window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
          }
          await wait(30);

          const findBar = byId("findReplaceBar");
          const findCount = byId("findCount");
          const gutter = document.querySelector(".line-number-gutter");
          const dropZone = byId("dropZone");
          dropZone.style.transition = "none";

          for (const theme of ["dark", "blue", "light"]) {
            byId("themeSelect").value = theme;
            byId("themeSelect").dispatchEvent(new Event("change", { bubbles: true }));
            await wait(30);
            const panelBg = parseRgba(getComputedStyle(findBar).backgroundColor);
            const findBarBg = parseRgba(getComputedStyle(findBar).backgroundColor);
            const errFg = parseRgba(getComputedStyle(findCount).color);
            const errRatio = contrastRatio(errFg, findBarBg);
            check(errRatio >= 4.5, `${theme} .find-count.error contrast ${errRatio.toFixed(2)} < 4.5`);

            const selLine = document.querySelector(".line-number.is-selected");
            check(selLine, `${theme} missing .line-number.is-selected`);
            const gutterRaw = parseRgba(getComputedStyle(gutter).backgroundColor);
            const gutterEff = composite(gutterRaw, panelBg);
            const selLineBg = composite(parseRgba(getComputedStyle(selLine).backgroundColor), gutterEff);
            const selLineFg = parseRgba(getComputedStyle(selLine).color);
            const lineRatio = contrastRatio(selLineFg, selLineBg);
            check(lineRatio >= 4.5, `${theme} .line-number.is-selected contrast ${lineRatio.toFixed(2)} < 4.5`);

            dropZone.classList.add("active");
            const actBg = composite(parseRgba(getComputedStyle(dropZone).backgroundColor), findBarBg);
            const actFg = parseRgba(getComputedStyle(dropZone).color);
            const actRatio = contrastRatio(actFg, actBg);
            dropZone.classList.remove("active");
            check(actRatio >= 4.5, `${theme} .drop.active contrast ${actRatio.toFixed(2)} < 4.5`);

            dropZone.classList.add("reject");
            const rejBg = composite(parseRgba(getComputedStyle(dropZone).backgroundColor), findBarBg);
            const rejFg = parseRgba(getComputedStyle(dropZone).color);
            const rejRatio = contrastRatio(rejFg, rejBg);
            dropZone.classList.remove("reject");
            check(rejRatio >= 4.5, `${theme} .drop.reject contrast ${rejRatio.toFixed(2)} < 4.5`);
          }
          dropZone.style.transition = "";
          byId("findCloseBtn").click();
          await wait(20);

          // 3. Language-specific --ui-font changes while document font (--doc-font on #preview and .readme-body) stays identical
          const preview = byId("preview");
          const readmeBody = byId("readmeBody");
          const langFontChecks = [
            ["ja", "BIZ UDGothic"],
            ["en", "Segoe UI"],
            ["ru", "Segoe UI"],
            ["zh-CN", "Microsoft YaHei"],
            ["zh-TW", "Microsoft JhengHei"],
            ["ko", "Malgun Gothic"],
          ];
          let baselinePreviewFont = "";
          let baselineReadmeFont = "";
          for (const [lang, expectedUiPrefix] of langFontChecks) {
            byId("langSelect").value = lang;
            byId("langSelect").dispatchEvent(new Event("change", { bubbles: true }));
            await wait(30);
            const uiFont = getComputedStyle(document.body).fontFamily;
            check(uiFont.includes(expectedUiPrefix), `${lang}: body font-family (${uiFont}) should include ${expectedUiPrefix}`);
            const pFont = getComputedStyle(preview).fontFamily;
            const rFont = getComputedStyle(readmeBody).fontFamily;
            if (!baselinePreviewFont) {
              baselinePreviewFont = pFont;
              baselineReadmeFont = rFont;
            } else {
              check(pFont === baselinePreviewFont, `${lang}: #preview font-family changed (${pFont} !== ${baselinePreviewFont})`);
              check(rFont === baselineReadmeFont, `${lang}: .readme-body font-family changed (${rFont} !== ${baselineReadmeFont})`);
            }
          }

          // 4. Russian + medium at 1440x900 keeps toolbar single-row; Russian + xlarge preserves menu/header/focus-exit layout
          byId("langSelect").value = "ru";
          byId("langSelect").dispatchEvent(new Event("change", { bubbles: true }));
          byId("fontSizeSelect").value = "medium";
          byId("fontSizeSelect").dispatchEvent(new Event("change", { bubbles: true }));
          await wait(50);
          const toolbar = document.querySelector(".toolbar");
          check(toolbar.getBoundingClientRect().height <= 80, `ru+medium toolbar wrapped (${toolbar.getBoundingClientRect().height}px)`);

          byId("fontSizeSelect").value = "xlarge";
          byId("fontSizeSelect").dispatchEvent(new Event("change", { bubbles: true }));
          await wait(50);
          const modeVisible = !byId("modeToggleWrap").classList.contains("is-overflowed");
          const moreVisible = !byId("sourceHeaderMoreBtn").hidden;
          check(modeVisible !== moreVisible, "ru+xlarge: exactly one of modeToggle or overflow button is visible");
          check(byId("wrapToggleWrap").parentElement === byId("fileStatusBar"), "ru+xlarge: wrap toggle stays in status bar");
          byId("appMenuBtn").click();
          await wait(30);
          const mRect = byId("appMenuPanel").getBoundingClientRect();
          check(mRect.bottom <= window.innerHeight - 6 && mRect.right <= window.innerWidth - 6, "ru+xlarge: app menu stays within viewport");
          byId("appMenuBtn").click();
          await wait(20);
        };
        return [
          "contrast (>=4.5:1), 1.3x xlarge scaling, and per-language UI vs doc fonts",
          "1440,900",
          html.replace("</body>", `<script>window.addEventListener("load", () => setTimeout(() => { (${themeScaleFontFn.toString()})()${report} }, 100));</script></body>`),
        ];
      })(),
    ].entries()) {
      const fixture = join(temp, "ui-layout.html");
      writeFileSync(fixture, page);
      const run = spawnSync(process.argv[3], [
        "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run",
        "--no-default-browser-check", "--window-size=" + size,
        "--user-data-dir=" + join(temp, "profile-" + index), "--dump-dom", "--virtual-time-budget=5000",
        pathToFileURL(fixture).href
      ], { encoding: "utf8", maxBuffer: 8_000_000, timeout: 90_000 });
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr.slice(-500));
      assert.equal(/<html\b[^>]*data-ui-layout-test="([^"]+)"/.exec(run.stdout)?.[1], "passed", name);
      console.log("OK Chromium " + name);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
