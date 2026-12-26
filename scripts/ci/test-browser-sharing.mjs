import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { inflateSync } from "node:zlib";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../../apps/browser/offline-md-editor-viewer.html");
assert.ok(html.includes("openSharingPrint(true)"), "Ctrl/Cmd+P invokes clean Markdown printing");
assert.ok(html.includes("#sharingPaper pre {"), "print stylesheet styles code blocks");
assert.match(html, /#sharingPaper tr\s*\{\s*break-inside:\s*avoid;\s*page-break-inside:\s*avoid;\s*\}/, "print stylesheet prevents splitting table rows across pages");
assert.match(html, /@page sharingDark\s*\{[^}]*background:#111827/);
assert.match(html, /body\.sharing-print-dark > #sharingPaper\s*\{[^}]*page:sharingDark; min-height:297mm/);
const context = vm.createContext({});
vm.runInContext(read("../../apps/browser/lib/marked.min.js"), context);

function functionsBetween(first, next) {
  const start = html.indexOf("      function " + first + "(");
  const end = html.indexOf("      " + next, start);
  assert.ok(start >= 0 && end > start, "production functions exist");
  vm.runInContext(html.slice(start, end), context);
}

functionsBetween("sharingChildren", "function sharingRecordPreview(");
functionsBetween("sharingReferences", "async function openSharingLinks(");

const lines = [
  "# 同じ見出し", "# 同じ見出し", "## 同じ見出し-1", "",
  "[same](a.md) [same](b.md#section)", "",
  "> line 1", "> [same](c.md)", "",
  "| left | right |", "| --- | --- |", "| ![image](image.png) | [file][ref] |", "",
  "[ref]: d.md", "",
  "Inline \`[ignored](one)\`.", "~~~", "[ignored](two)", "~~~", "",
  "- [nested](e.md)", "  - [nested](f.md)", "", "[外部](https://example.invalid)"
];
const source = lines.join("\n");
const tokens = context.marked.lexer(source);
assert.deepEqual(Array.from(context.sharingHeadingNames(tokens)), ["同じ見出し", "同じ見出し-1", "同じ見出し-1-1"]);
const results = Array.from(context.sharingReferences(tokens, source));
const collidingHeadings = ["Status", "Status-1", "Status", "Status-2", "Status", "Status-1"];
assert.deepEqual(Array.from(context.sharingHeadingNames(collidingHeadings.map(text => ({type:"heading", text})))),
  ["status", "status-1", "status-2", "status-2-1", "status-3", "status-1-1"]);
assert.deepEqual(results.map(item => [item.href, item.line]), [
  ["a.md",5], ["b.md#section",5], ["c.md",8], ["image.png",12],
  ["d.md",12], ["e.md",21], ["f.md",22], ["https://example.invalid",24]
]);
for (const ref of results) assert.match(source.slice(ref.offset), /^(?:!\[|\[)/);

// A lexed reference contributes once even if the same label and target occur
// repeatedly. The source offsets must identify each actual occurrence.
const repeated = "[a](x) [a](x)\n\n> [a](x)\n";
assert.deepEqual(Array.from(context.sharingReferences(context.marked.lexer(repeated), repeated), ref => ref.offset), [0, 7, 17]);
console.log("OK sharing link positions and rendered heading names");

// Partial-selection Markdown copy rebuilds text nodes. Literal < and & in the
// displayed text must stay literal after pasting into a Markdown renderer.
{
  const start = html.indexOf("      function sharingMarkdown(");
  const end = html.indexOf("\n      function ", start + 1);
  assert.ok(start >= 0 && end > start, "sharingMarkdown exists");
  vm.runInContext("var Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };\n" + html.slice(start, end), context);
  const displayed = "Use <br> or &copy; in text";
  const copied = context.sharingMarkdown({ nodeType: 3, data: displayed });
  assert.equal(copied, "Use \\<br> or \\&copy; in text");
  assert.equal(context.marked.parse(copied).trim(), "<p>Use &lt;br&gt; or &amp;copy; in text</p>",
    "pasted Markdown renders the same text that was selected");
  console.log("OK sharing Markdown copy keeps literal < and &");
}

// Ctrl/Cmd+P right after opening a document must print the formulas, not their TeX, and
// the browser's own print command must leave the paper in the print dialog.
{
  let finishTypesetting;
  let typeset = false;
  const printed = [];
  const makeButton = () => ({ disabled: true });
  const dialog = {
    open: true,
    children: [],
    insertBefore(node) { node.parentNode = dialog; dialog.children.push(node); },
    close() { dialog.open = false; }
  };
  const body = { classList: { remove() {} } };
  const paper = {
    parentNode: dialog,
    hidden: false,
    querySelectorAll: () => [],
    replaceChildren() {},
    remove() { paper.parentNode = null; }
  };
  const printContext = vm.createContext({
    sharingTask: 0,
    sharingDialog: dialog,
    sharingPaper: paper,
    sharingMessage: {},
    sharingPrintButton: makeButton(),
    sharingPrintCloseDialog: false,
    sharingPrintGeneratedPaper: false,
    sharingPrintPaperWasHidden: true,
    sharingPrintOriginalTitle: null,
    sharingOpenDialog: () => ({}),
    sharingFresh: () => true,
    sharingPopulatePaper() { printed.push(typeset ? "formula" : "TeX"); },
    sharingPrintCurrent() { printed.push("print"); },
    pendingLocalPreviewImages: Promise.resolve(),
    previewTypesetQueue: new Promise((resolve) => { finishTypesetting = () => { typeset = true; resolve(); }; }),
    document: { body, title: "" },
    t: () => ""
  });
  const load = (first, next) => {
    let start = html.indexOf("      function " + first + "(");
    if (start < 0) start = html.indexOf("      async function " + first + "(");
    const end = html.indexOf("      " + next, start);
    assert.ok(start >= 0 && end > start, "production function exists: " + first);
    vm.runInContext(html.slice(start, end), printContext);
  };
  load("openSharingPrint", "function sharingPreparePrint(");
  load("sharingFinishPrint", "function sharingPrintCurrent(");

  const opening = vm.runInContext("openSharingPrint(true)", printContext);
  await new Promise((resolve) => setTimeout(resolve, 0));
  finishTypesetting();
  await opening;
  assert.deepEqual(printed, ["formula", "print"], "printing waits for the formulas");

  dialog.open = false;
  paper.parentNode = body;
  vm.runInContext("sharingFinishPrint()", printContext);
  assert.equal(paper.parentNode, dialog, "the paper returns to the print dialog after the browser's own print");
  console.log("OK printing waits for math and keeps the print dialog's paper");
}

// Real Range boundaries, including sub-character selection in formatted text,
// require a browser DOM. Run with --chromium /path/to/chrome when available.
if (process.argv[2] === "--chromium") {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, cpSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve, dirname } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const base = resolve(tmpdir());
  const temp = mkdtempSync(join(base, "md-sharing-"));
  try {
    const script = async function testSharing() {
      const check = (value, message) => { if (!value) throw new Error(message); };
      function select(a, from, b, to) {
        const range = document.createRange();
        range.setStart(a, from);
        range.setEnd(b, to);
        return range;
      }
      const md ="# Heading Title\n\n__repeat__ [same](a.md) [same](b.md)\n\nplain\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst answer = 42;\n```";
      source.value = md;
      renderMarkdown(md.replace(/\n/g, "\r\n"));
      check(sharingFresh(sharingRender), "fresh preview");
      const para = preview.querySelector("p");
      const bold = para.querySelector("strong").firstChild;
      const letter = sharingCapture(select(bold, 1, bold, 2));
      check(letter.markdown === "**e**" && letter.plain === "e" && letter.html.includes("<strong>e</strong>"), "one bold letter");
      const second = para.querySelectorAll("a")[1].firstChild;
      check(sharingCapture(select(second,0,second,4)).markdown === "[same](b.md)", "repeated label");
      const full = document.createRange();
      full.selectNodeContents(para);
      check(sharingCapture(full).markdown === "__repeat__ [same](a.md) [same](b.md)", "original source spelling");
      const next = para.nextElementSibling.firstChild;
      const multi = sharingCapture(select(second,0,next,2));
      check(multi.markdown === "[same](b.md)\n\npl" && multi.plain === "same\npl", "multiple blocks");
      const cell = preview.querySelectorAll("td")[1].firstChild;
      const table = sharingCapture(select(cell,0,cell,1));
      check(table.plain === "2" && table.html.includes("<td>2</td>") && !table.html.includes("button"), "partial table");
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(select(second,0,second,4));
      const elsewhere = new MouseEvent("contextmenu", { bubbles:true, cancelable:true, clientX:-10, clientY:-10 });
      preview.dispatchEvent(elsewhere);
      check(!elsewhere.defaultPrevented && sharingMenu.hidden, "native menu outside selection");
      const keyboard = new KeyboardEvent("keydown", {bubbles:true, cancelable:true, key:"F10", shiftKey:true});
      preview.dispatchEvent(keyboard);
      check(keyboard.defaultPrevented && !sharingMenu.hidden, "keyboard menu");
      sharingMenu.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"Escape"}));
      check(sharingMenu.hidden, "dismiss menu");
      await openSharingPrint();
      check(!sharingPrintButton.disabled && sharingPaper.textContent.includes("Heading") && !sharingPaper.querySelector("button"), "clean print paper");
      sharingDialog.close();
      const previewPrintButton = document.getElementById("printPreviewBtn");
      check(previewPrintButton.getAttribute("aria-label") === sharingPrintButton.textContent, "preview print button has a localized accessible label");
      check(document.getElementById("printPreviewLabel").textContent.trim().length > 0 &&
        previewPrintButton.parentElement.parentElement.classList.contains("preview-header-actions"), "preview header shows Print beside the zoom control");
      check(previewPrintButton.getBoundingClientRect().width > 48 &&
        previewPrintButton.querySelector("svg").getBoundingClientRect().width > 0, "Print button keeps enough width for its icon and label");
      const colorToggle = document.getElementById("printColorToggle");
      const darkToggle = document.getElementById("printDarkToggle");
      const printScale = document.getElementById("printScaleInput");
      const printSettingsPopover = document.getElementById("printSettingsPopover");
      const printSettingsButton = document.getElementById("printSettingsBtn");
      check(colorToggle.parentElement.classList.contains("toggle-switch") &&
        colorToggle.nextElementSibling.classList.contains("toggle-slider") &&
        darkToggle.parentElement.classList.contains("toggle-switch") &&
        darkToggle.nextElementSibling.classList.contains("toggle-slider"),
      "print options use the app's shared toggle switches");
      check(!document.getElementById("printSettingsDone"), "print settings have no redundant bottom close button");
      const syntaxToken = sharingPaper.querySelector("code.hljs .hljs-keyword");
      check(colorToggle.checked && !darkToggle.checked && syntaxToken &&
        getComputedStyle(syntaxToken).color === "rgb(207, 34, 46)",
        "color printing and syntax colors are enabled by default");
      check(previewPrintButton.parentElement === printSettingsButton.parentElement &&
        previewPrintButton.nextElementSibling === printSettingsButton &&
        previewPrintButton.parentElement.classList.contains("preview-print-group"),
      "Print and settings controls are joined");
      printSettingsButton.click();
      const settingsRect = printSettingsPopover.getBoundingClientRect();
      check(!printSettingsPopover.classList.contains("hidden"), "print settings popover opens");
      check(printSettingsButton.getAttribute("aria-expanded") === "true" &&
        printSettingsPopover.getAttribute("aria-modal") === "false", "print settings remain non-modal");
      check(settingsRect.top >= printSettingsButton.getBoundingClientRect().bottom,
        "print settings open below the gear button (" + settingsRect.top + " / " + printSettingsButton.getBoundingClientRect().bottom + ")");
      window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}));
      check(printSettingsPopover.classList.contains("hidden") &&
        printSettingsButton.getAttribute("aria-expanded") === "false", "Escape dismisses print settings");
      printSettingsButton.click();
      check(printScale.value === "100" &&
        printScale.style.getPropertyValue("--range-progress") === "37.5%",
      "print settings open at 100% with a positioned slider fill");
      colorToggle.checked = false;
      colorToggle.dispatchEvent(new Event("change", {bubbles:true}));
      darkToggle.checked = true;
      darkToggle.dispatchEvent(new Event("change", {bubbles:true}));
      printScale.value = "125";
      printScale.dispatchEvent(new Event("input", {bubbles:true}));
      check(document.getElementById("printScaleOutput").textContent === "125%" &&
        printScale.style.getPropertyValue("--range-progress") === "68.75%",
      "print scale control updates its percentage and slider fill");
      document.getElementById("printSettingsClose").click();
      check(printSettingsPopover.classList.contains("hidden") &&
        printSettingsButton.getAttribute("aria-expanded") === "false", "Done dismisses print settings");
      const originalDocumentTitle = document.title;
      window.dispatchEvent(new Event("beforeprint"));
      check(document.body.classList.contains("sharing-print") && sharingPaper.parentNode === document.body &&
        sharingPaper.querySelector(".paper-title").textContent === getPathFileName(getDocumentTabLabel(fileState)) &&
        document.title === "heading-title" && document.body.classList.contains("sharing-print-grayscale") &&
        document.body.classList.contains("sharing-print-dark") &&
        sharingPaper.style.getPropertyValue("--sharing-print-scale") === "1.25",
      "file name heading, H1 PDF title, grayscale, dark background, and custom scale are applied to print");
      window.dispatchEvent(new Event("afterprint"));
      check(!document.body.classList.contains("sharing-print") && sharingPaper.parentNode === sharingDialog &&
        sharingPaper.childElementCount === 0 && document.title === originalDocumentTitle, "native print restores document state");
      await openSharingPrint();
      check(sharingDialog.contains(sharingPaper) && sharingPaper.textContent.includes("Heading"),
        "the print dialog still shows the paper after a native print");
      sharingDialog.close();
      printSettingsButton.click();
      colorToggle.checked = true;
      colorToggle.dispatchEvent(new Event("change", {bubbles:true}));
      darkToggle.checked = false;
      darkToggle.dispatchEvent(new Event("change", {bubbles:true}));
      printScale.value = "100";
      printScale.dispatchEvent(new Event("input", {bubbles:true}));
      document.getElementById("printSettingsClose").click();
      let printCalls = 0;
      window.print = () => {
        printCalls++;
        window.dispatchEvent(new Event("beforeprint"));
        window.dispatchEvent(new Event("afterprint"));
      };
      const printShortcut = new KeyboardEvent("keydown", {bubbles:true, cancelable:true, key:"p", ctrlKey:true});
      window.dispatchEvent(printShortcut);
      check(printShortcut.defaultPrevented, "Ctrl+P is handled by Markdown print");
      await new Promise(resolve => setTimeout(resolve, 0));
      check(printCalls === 1 && !sharingDialog.open, "Ctrl+P opens the native print dialog for the clean document");
      check(!document.body.classList.contains("sharing-print") && sharingPaper.parentNode === sharingDialog, "print state is cleaned up");
      previewPrintButton.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      check(printCalls === 2 && !sharingDialog.open, "preview print button opens the native print dialog");
      source.value = "10. first\n11. second\n\nprefix # literal\n\n- [x] done\n- [ ] pending";
      renderMarkdown(source.value);
      const item = preview.querySelectorAll("ol li")[1].firstChild;
      check(sharingCapture(select(item,0,item,6)).markdown === "11. second", "ordered list numbering");
      const literal = preview.querySelector("p").firstChild;
      check(sharingCapture(select(literal,7,literal,16)).markdown === "\\# literal", "literal start after selection");
      await openSharingPrint();
      check(sharingPaper.textContent.includes("☑") && sharingPaper.textContent.includes("☐"), "printed task state");
      sharingDialog.close();
      const held = letter.snapshot;
      source.value = "x".repeat(PREVIEW_RENDER_SOFT_LIMIT_CHARS + 1);
      renderMarkdown(source.value);
      check(!sharingFresh(held) && !sharingRender, "paused render invalidates copy and print");
      findReplaceBar.classList.remove("hidden");
      findInput.value = "test";
      findInput.dispatchEvent(new Event("input", {bubbles:true}));
      for (const text of ["t", "te", "tes", "test"]) {
        source.value = text;
        source.setSelectionRange(text.length, text.length);
        source.dispatchEvent(new Event("input", {bubbles:true}));
      }
      check(source.value === "test" && source.selectionStart === 4 && source.selectionEnd === 4,
        "typing a word that matches the active search preserves the text and caret");
      source.focus();
      const sourceStyle = getComputedStyle(source);
      check(sourceStyle.opacity === "1" && sourceStyle.zIndex === "9" &&
        sourceStyle.caretColor !== "transparent", "active search keeps the editor caret visible");
      findInput.value = "";
      findInput.dispatchEvent(new Event("input", {bubbles:true}));
      findReplaceBar.classList.add("hidden");
    };
    const anchor = '      if (!supportsFsAccess) {';
    const insertion = html.lastIndexOf(anchor);
    assert.ok(insertion >= 0);
    const result = 'document.documentElement.dataset.sharingTest';
    const invoke = '(' + script + ')().then(() => ' + result + '="passed", error => ' + result + '=String(error));\n';
    cpSync(new URL("../../apps/browser/lib/", import.meta.url), join(temp, "lib"), {recursive:true});
    const fixture = join(temp, "test.html");
    writeFileSync(fixture, html.slice(0, insertion) + invoke + html.slice(insertion));
    const run = spawnSync(process.argv[3], ["--headless", "--disable-gpu", "--disable-extensions",
      "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + join(temp,"profile"),
      "--dump-dom", "--virtual-time-budget=3000", pathToFileURL(fixture).href],
      { encoding:"utf8", maxBuffer:8_000_000, timeout:40_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr.slice(-500));
    assert.equal(/<html\b[^>]*data-sharing-test="([^"]+)"/.exec(run.stdout)?.[1], "passed");
    console.log("OK Chromium selection, print preview, find editing and stale document guards");

    // Verify 8-column 30-row Markdown table prints across multiple PDF pages without splitting any row
    const pdfFixture = join(temp, "table-print.html");
    const pdfOut = join(temp, "table-print.pdf");
    const pdfScript = () => {
      const header = "| " + Array.from({ length: 8 }, (_, c) => `Col${c + 1}`).join(" | ") + " |";
      const sep = "| " + Array.from({ length: 8 }, () => "---").join(" | ") + " |";
      const rows = Array.from({ length: 30 }, (_, r) => {
        const tag = `R${String(r + 1).padStart(2, "0")}`;
        return "| " + Array.from({ length: 8 }, (_, c) => `${tag}C${c + 1}<br>Detail line A<br>${tag}END`).join(" | ") + " |";
      });
      source.value = "# Table Print Test\n\n" + [header, sep, ...rows].join("\n") + "\n";
      renderMarkdown(source.value);
      sharingPopulatePaper(sharingRender);
      document.body.classList.add("sharing-print");
      document.body.appendChild(sharingPaper);
      sharingPaper.hidden = false;
    };
    const pdfInvoke = `(${pdfScript})();\n`;
    writeFileSync(pdfFixture, html.slice(0, insertion) + pdfInvoke + html.slice(insertion));
    const pdfRun = spawnSync(process.argv[3], ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-extensions",
      "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + join(temp, "profile-pdf"),
      "--print-to-pdf=" + pdfOut, "--print-to-pdf-no-header", "--virtual-time-budget=3000", pathToFileURL(pdfFixture).href],
      { encoding: "utf8", maxBuffer: 8_000_000, timeout: 40_000 });
    assert.ifError(pdfRun.error);
    assert.equal(pdfRun.status, 0, pdfRun.stderr.slice(-500));
    const pdfBuf = readFileSync(pdfOut);
    const pdfLatin = pdfBuf.toString("latin1");
    const pdfObjs = new Map();
    for (const m of pdfLatin.matchAll(/(\d+) 0 obj\b([\s\S]*?)endobj/g)) {
      const id = Number(m[1]);
      const body = m[2];
      const sm = /stream\r?\n/.exec(body);
      let stream = null;
      if (sm) {
        const start = m.index + m[0].indexOf(sm[0]) + sm[0].length;
        const end = pdfLatin.indexOf("endstream", start);
        const raw = pdfBuf.subarray(start, end);
        stream = body.includes("/FlateDecode") ? inflateSync(raw).toString("latin1") : raw.toString("latin1");
      }
      pdfObjs.set(id, { body, stream });
    }
    const parseCMap = (stream) => {
      const map = new Map();
      if (!stream || !stream.includes("begincmap")) return map;
      for (const b of stream.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const m of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
          map.set(m[1].toUpperCase(), String.fromCharCode(parseInt(m[2], 16)));
        }
      }
      for (const b of stream.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const m of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
          const s = parseInt(m[1], 16), e = parseInt(m[2], 16), u = parseInt(m[3], 16);
          for (let k = s; k <= e; k++) {
            map.set(k.toString(16).toUpperCase().padStart(m[1].length, "0"), String.fromCharCode(u + (k - s)));
          }
        }
      }
      return map;
    };
    const fontCmaps = new Map();
    for (const [id, { body }] of pdfObjs) {
      const tu = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(body);
      if (tu && pdfObjs.has(Number(tu[1]))) {
        fontCmaps.set(id, parseCMap(pdfObjs.get(Number(tu[1])).stream));
      }
    }
    const fallbackCmap = new Map();
    for (const m of fontCmaps.values()) for (const [k, v] of m) fallbackCmap.set(k, v);
    const pageIds = [];
    for (const [id, { body }] of pdfObjs) {
      if (/\/Type\s*\/Page\b/.test(body) && !/\/Type\s*\/Pages\b/.test(body)) pageIds.push(id);
    }
    const pageTexts = pageIds.map((pid) => {
      const body = pdfObjs.get(pid).body;
      const pageFonts = new Map();
      const resRef = /\/Resources\s+(\d+)\s+0\s+R/.exec(body);
      const resBody = resRef && pdfObjs.has(Number(resRef[1])) ? pdfObjs.get(Number(resRef[1])).body : body;
      const fontDictRef = /\/Font\s+(\d+)\s+0\s+R/.exec(resBody);
      const fontDictBody = fontDictRef && pdfObjs.has(Number(fontDictRef[1])) ? pdfObjs.get(Number(fontDictRef[1])).body : resBody;
      for (const fm of fontDictBody.matchAll(/\/(F\d+)\s+(\d+)\s+0\s+R/g)) {
        const cm = fontCmaps.get(Number(fm[2]));
        if (cm) pageFonts.set(fm[1], cm);
      }
      const cm = /\/Contents\s+(\d+)\s+0\s+R/.exec(body);
      const s = cm ? pdfObjs.get(Number(cm[1])).stream : "";
      let activeCmap = fallbackCmap;
      let txt = "";
      for (const tok of s.matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]+)>/g)) {
        if (tok[1]) {
          activeCmap = pageFonts.get(tok[1]) || fallbackCmap;
        } else if (tok[2]) {
          const hex = tok[2].toUpperCase();
          for (let i = 0; i < hex.length; i += 4) txt += activeCmap.get(hex.slice(i, i + 4)) || "";
        }
      }
      return txt;
    });
    assert.ok(pageTexts.length >= 2, `8x30 table PDF spans multiple pages (got ${pageTexts.length})`);
    for (let r = 1; r <= 30; r++) {
      const topTag = `R${String(r).padStart(2, "0")}C`;
      const endTag = `R${String(r).padStart(2, "0")}END`;
      const pagesWithTop = pageTexts.map((t, idx) => (t.includes(topTag) ? idx : -1)).filter((x) => x >= 0);
      const pagesWithEnd = pageTexts.map((t, idx) => (t.includes(endTag) ? idx : -1)).filter((x) => x >= 0);
      assert.equal(pagesWithTop.length, 1, `table row ${topTag} top must stay on a single PDF page (found on pages ${JSON.stringify(pagesWithTop)})`);
      assert.equal(pagesWithEnd.length, 1, `table row ${endTag} bottom must stay on a single PDF page (found on pages ${JSON.stringify(pagesWithEnd)})`);
      assert.equal(pagesWithTop[0], pagesWithEnd[0], `table row R${String(r).padStart(2, "0")} must not split across pages (top on ${pagesWithTop[0]}, bottom on ${pagesWithEnd[0]})`);
    }
    console.log(`OK Chromium PDF print keeps all 30 rows (top+bottom) of 8-column table unbroken across ${pageTexts.length} pages`);
  } finally {
    if (dirname(temp) === base) rmSync(temp, {recursive:true, force:true, maxRetries:3, retryDelay:300});
  }
}
