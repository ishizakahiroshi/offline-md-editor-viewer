// Math in the Markdown preview: the $ / $$ tokenizer, the MathJax configuration
// that keeps TeX from loading files, linking out or styling the page, and (with
// --chromium) the rendered preview from both the source HTML with lib/ and an
// HTML with the libraries inlined the way the release build does it.
//
// Usage: node scripts/ci/test-browser-math.mjs [--chromium /path/to/chrome]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../../apps/browser/offline-md-editor-viewer.html");
const BS = String.fromCharCode(92);

// --- Configuration contracts -------------------------------------------------------

const mathScripts = '<script src="lib/mathjax-tex-svg-full.min.js"></script>\n  <script src="lib/mathjax-ui-safe.min.js"></script>';
assert.ok(html.includes(mathScripts), "MathJax loads with the ui/safe extension right after it");
const config = html.slice(html.indexOf("window.MathJax = {"), html.indexOf(mathScripts));
assert.match(config, /inlineMath: \[\],\s*displayMath: \[\]/, "MathJax does not scan the page for delimiters");
assert.match(config, /packages: \{ "\[-\]": \["require"\] \}/, "TeX cannot load more files with require");
assert.match(config, /enableMenu: false/, "the MathJax context menu is off");
assert.match(config, /allow: \{ URLs: "none", classes: "safe", cssIDs: "safe", styles: "none" \}/, "ui/safe drops links, styles and page classes and ids");
assert.match(config, /typeset: false,\s*ready\(\) \{\}/, "startup waits for ui/safe");
assert.match(html, /MathJax\._\.ui\.safe\) \{\s*MathJax\.startup\.defaultReady\(\);/, "startup runs only with ui/safe registered");

const build = read("../../scripts/release/build-browser-single-html.ps1");
for (const name of ["mathjax-tex-svg-full.min.js", "mathjax-ui-safe.min.js"]) {
  assert.ok(build.includes(`'<script src="lib/${name}"></script>' = '${name}'`), `the release build inlines ${name}`);
}

// --- Tokenizer -----------------------------------------------------------------------

const context = vm.createContext({});
vm.runInContext(read("../../apps/browser/lib/marked.min.js"), context);
function functionsBetween(first, next) {
  const start = html.indexOf("      function " + first + "(");
  const end = html.indexOf("      " + next, start);
  assert.ok(start >= 0 && end > start, "production functions exist: " + first);
  vm.runInContext(html.slice(start, end), context);
}
functionsBetween("escapeHtml", "// $...$ and $$...$$");
functionsBetween("createMarkdownMathExtension", "function setupMarkdownCodeHighlight(");
vm.runInContext("marked.use(createMarkdownMathExtension(escapeHtml))", context);
const parse = (markdown) => context.marked.parse(markdown);
const inline = (tex, raw) => `<span class="markdown-math" data-math="inline" data-tex="${tex}">${raw}</span>`;

assert.equal(parse("$x^2$"), `<p>${inline("x^2", "$x^2$")}</p>\n`);
// Markdown escapes and emphasis do not reach into the TeX.
assert.equal(parse("$a*b*c$"), `<p>${inline("a*b*c", "$a*b*c$")}</p>\n`);
assert.equal(parse("$" + BS + "{a" + BS + "}$"), `<p>${inline(BS + "{a" + BS + "}", "$" + BS + "{a" + BS + "}$")}</p>\n`);
assert.equal(
  parse("$$" + BS + "begin{matrix} a & b " + BS + BS + " c & d " + BS + "end{matrix}$$"),
  '<div class="markdown-math" data-math="display" data-tex="' + BS + "begin{matrix} a &amp; b " + BS + BS + " c &amp; d " + BS +
    'end{matrix}">$$' + BS + "begin{matrix} a &amp; b " + BS + BS + " c &amp; d " + BS + "end{matrix}$$</div>\n"
);
assert.match(parse("Text $$x$$ more"), /<p>Text <span class="markdown-math" data-math="display" data-tex="x">\$\$x\$\$<\/span> more<\/p>/);
// Pandoc's dollar rules keep prices and spaced dollars as text; \$ is a literal dollar.
assert.equal(parse("It costs $5 and $10."), "<p>It costs $5 and $10.</p>\n");
assert.equal(parse("Price " + BS + "$5 and " + BS + "$6."), "<p>Price $5 and $6.</p>\n");
assert.equal(parse("$ x $"), "<p>$ x $</p>\n");
// Code stays code; \( and \[ keep their Markdown meaning (literal brackets).
assert.equal(parse("`$x$`"), "<p><code>$x$</code></p>\n");
assert.equal(parse(BS + "[1" + BS + "] " + BS + "(a" + BS + ")"), "<p>[1] (a)</p>\n");
// A display block does not run across a blank line.
assert.doesNotMatch(parse("$$\na\n\nb\n$$"), /data-math="display"/);
// The TeX is escaped in both the attribute and the shown source.
assert.equal(parse('$a<b"$'), `<p>${inline("a&lt;b&quot;", "$a&lt;b&quot;$")}</p>\n`);
const lexed = context.marked.lexer("$$\nx\n$$\n\npara");
assert.deepEqual(Array.from(lexed, (token) => token.type), ["mathBlock", "paragraph"]);
console.log("OK math tokenizer and MathJax configuration");

// --- Definitions (macros, labels) ------------------------------------------------------

// MathJax keeps \newcommand macros and \label names until it is started again. This fake
// keeps them the same way, so the preview has to reset it, must not reuse a formula
// converted under other definitions, and must not convert formulas nothing changed for.
{
  const start = html.indexOf("      // Converted formulas are reused while typing");
  const end = html.indexOf("      function neutralizeRenderedControls(", start);
  assert.ok(start >= 0 && end > start, "typesetting functions exist");
  const macros = new Map();
  const labels = new Map();
  let conversions = 0;
  let elements = [];
  const node = (text) => ({ text, cloneNode: () => node(text) });
  const mathContext = vm.createContext({
    mathTypesettingEnabled: true,
    previewTypesetGeneration: 0,
    previewTypesetQueue: Promise.resolve(),
    preview: { querySelectorAll: () => elements },
    source: {},
    document: { head: { appendChild() {} }, getElementById: () => null },
    performance,
    setTimeout,
    updateScrollSyncAnchors() {},
    syncScroll() {},
    t: () => "",
    setStatus: (message) => assert.fail(message),
    window: {
      MathJax: {
        startup: {
          promise: Promise.resolve(),
          getComponents() { macros.clear(); labels.clear(); },
          makeMethods() {}
        },
        svgStylesheet: () => null,
        tex2svg(tex) {
          conversions += 1;
          const macro = /^\\newcommand\{\\(\w+)\}\{(.+)\}$/.exec(tex);
          if (macro) { macros.set(macro[1], macro[2]); return node(""); }
          const alias = /^\\let\\(\w+)(\\\w+)$/.exec(tex);
          if (alias) { macros.set(alias[1], alias[2]); return node(""); }
          tex = tex.replace(/\\([a-z]+)/g, (all, name) => macros.get(name) ?? all);
          const label = /\\label\{(\w+)\}/.exec(tex);
          if (label && labels.has(label[1])) return node("multiply defined");
          const tag = /\\tag\{(\w+)\}/.exec(tex);
          if (label) labels.set(label[1], tag ? tag[1] : "");
          return node(tex.replace(/\\label\{\w+\}/, "").replace(/\\ref\{(\w+)\}/, (all, name) => labels.get(name) ?? "???"));
        }
      }
    }
  });
  vm.runInContext(html.slice(start, end), mathContext);
  const typeset = async (...formulas) => {
    elements = formulas.map((tex) => ({
      isConnected: true,
      getAttribute: (name) => name === "data-tex" ? tex : "inline",
      steps: [],
      replaceChildren(child) { this.shown = child.text; this.steps.push(child.text); }
    }));
    conversions = 0;
    vm.runInContext("schedulePreviewMathTypesetting()", mathContext);
    await vm.runInContext("previewTypesetQueue", mathContext);
    return elements.map((element) => element.shown);
  };
  const define = (value) => BS + "newcommand{" + BS + "foo}{" + value + "}";
  assert.deepEqual(await typeset(BS + "foo"), [BS + "foo"]);
  assert.deepEqual(await typeset(define("A"), BS + "foo"), ["", "A"], "a definition added above a formula applies to it");
  assert.deepEqual(await typeset(define("B"), BS + "foo"), ["", "B"], "an edited definition applies to later formulas");
  assert.deepEqual(await typeset(BS + "foo", BS + "foo x"), [BS + "foo", BS + "foo x"], "definitions do not stay after they are removed");
  assert.deepEqual(await typeset(BS + "label{eq}x"), ["x"]);
  assert.deepEqual(await typeset(BS + "label{eq}xy"), ["xy"], "a labelled formula can be edited");
  await typeset("a", "b", "c");
  await typeset("a", "b", "d");
  assert.equal(conversions, 1, "a keystroke converts only the formula it changed");

  const many = Array.from({ length: 1200 }, (_, i) => "m" + i);
  await typeset(...many);
  await typeset(...many.with(600, "edited"));
  assert.equal(conversions, 1, "this also holds for a document with more formulas than the cache limit");

  // Numbered formulas are reused like any other formula.
  const tagged = Array.from({ length: 20 }, (_, i) => "x" + i + BS + "tag{" + i + "}");
  const labelled = Array.from({ length: 20 }, (_, i) => "y" + i + BS + "tag{" + i + "}" + BS + "label{e" + i + "}");
  for (const [name, numbered] of [["tag", tagged], ["label", labelled]]) {
    await typeset("p0", ...numbered, "p1");
    await typeset("p0", ...numbered, "p1");
    assert.equal(conversions, 0, name + ": nothing is converted when no formula changed");
    await typeset("p0z" + name, ...numbered, "p1");
    assert.equal(conversions, 1, name + ": editing another formula converts only that one");
    const shown = await typeset("p0", ...numbered.with(10, "z" + numbered[10]), "p1");
    assert.equal(conversions, 1, name + ": editing a numbered formula converts only that one");
    assert.ok(!shown.includes("multiply defined"));
  }
  const reference = BS + "ref{e3}";
  assert.equal((await typeset(...labelled, reference)).at(-1), "3");
  const renumbered = labelled.with(3, labelled[3].replace("tag{3}", "tag{A}"));
  assert.equal((await typeset(...renumbered, reference)).at(-1), "A", "a reference follows an edited number");
  assert.equal((await typeset(...renumbered, reference + "q")).at(-1), "Aq", "an edited reference finds labels that were reused");
  assert.equal((await typeset(...labelled, labelled[3])).at(-1), "multiply defined", "a repeated label is still an error");
  assert.equal((await typeset(labelled[3])).at(-1), "y3" + BS + "tag{3}", "and is fine again when the first one is removed");

  // Definitions that are reused still apply to a formula edited below them.
  await typeset(define("A"), "a", BS + "foo", "p1");
  assert.deepEqual(await typeset(define("A"), "a", BS + "foo", BS + "foo y"), ["", "a", "A", "A y"]);
  assert.equal(conversions, 2, "the definition is repeated once for the edited formula");
  await typeset(define("C"), "a", BS + "foo", "p1");
  assert.deepEqual(elements[2].steps, ["A", "C"], "the last result is shown until the new one is ready, not the TeX source");
  // A macro that sets a label: using it defines something, although the formula does not say so.
  const labelMacro = BS + "newcommand{" + BS + "eqn}{" + BS + "tag{M}" + BS + "label{m}}";
  assert.equal((await typeset(labelMacro, "x" + BS + "eqn", BS + "ref{m}")).at(-1), "M");
  assert.deepEqual((await typeset(labelMacro, "xx" + BS + "eqn", BS + "ref{m} r")).slice(1), ["xx" + BS + "tag{M}", "M r"]);
  assert.equal((await typeset(labelMacro, "xx" + BS + "eqn", BS + "ref{m} s")).at(-1), "M s");
  // The same for another name of \label.
  const alias = BS + "let" + BS + "lb" + BS + "label";
  assert.equal((await typeset(alias, "x" + BS + "tag{1}" + BS + "lb{n}", BS + "ref{n}")).at(-1), "1");
  assert.equal((await typeset(alias, "x" + BS + "tag{2}" + BS + "lb{n}", BS + "ref{n}")).at(-1), "2");
  assert.equal((await typeset(alias, "x" + BS + "tag{2}" + BS + "lb{n}", BS + "ref{n}q")).at(-1), "2q");
  console.log("OK math definitions follow the document");
}

if (process.argv[2] === "--chromium") {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, cpSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const libDir = new URL("../../apps/browser/lib/", import.meta.url);

  // Runs inside the app's script so internal functions (sharingCapture) are in scope.
  const script = async function testMath() {
    const check = (value, message) => { if (!value) throw new Error(message); };
    const violations = [];
    document.addEventListener("securitypolicyviolation", (event) => violations.push(event.violatedDirective + " " + event.blockedURI));
    await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
    check(typeof MathJax.tex2svg === "function", "MathJax started");
    await MathJax.startup.promise;
    const bs = String.fromCharCode(92);
    const cases = {
      inline: "$x^2$",
      hrefJs: "$" + bs + "href{javascript:document.documentElement.dataset.mathXss='1'}{h}$",
      mmlToken: "$" + bs + "mmlToken{mi}[href=\"javascript:void 0\", class=\"modal-overlay\", style=\"color:red\"]{m}$",
      classId: "$" + bs + "class{modal-overlay}{c}" + bs + "cssId{source}{i}$",
      style: "$" + bs + "style{background-image:url(https://example.com/x.png)}{s}" + bs + "bbox[border:5px solid red]{b}$",
      require: "$" + bs + "require{physics}q$",
      matrix: "$$" + bs + "begin{pmatrix} a & b " + bs + bs + " c & d " + bs + "end{pmatrix}$$",
      braces: "$" + bs + "{a, b" + bs + "}$",
      prices: "It costs $5 and $10.",
      escaped: "Price " + bs + "$5 and " + bs + "$6.",
      code: "`$x$`",
      block: "$$\n" + bs + "sum_{i=1}^n i\n$$"
    };
    const keys = Object.keys(cases);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    async function render(markdown, expected) {
      source.value = markdown;
      source.dispatchEvent(new Event("input", { bubbles: true }));
      for (let i = 0; i < 40 && preview.querySelectorAll("mjx-container").length !== expected; i++) await wait(50);
    }
    await render(keys.map((key) => "Case " + key + ":\n\n" + cases[key]).join("\n\n"), 9);
    const caseBlock = (key) => {
      const label = Array.from(preview.children).find((el) => el.textContent === "Case " + key + ":");
      return label && label.nextElementSibling;
    };
    const mathIn = (key) => caseBlock(key).querySelectorAll("mjx-container").length;
    for (const key of ["inline", "hrefJs", "mmlToken", "classId", "style", "require", "matrix", "braces", "block"]) {
      check(mathIn(key) === 1, key + " is typeset");
    }
    for (const key of ["prices", "escaped", "code"]) check(mathIn(key) === 0, key + " stays text");
    check(caseBlock("prices").textContent === "It costs $5 and $10.", "prices keep their dollar signs");
    check(caseBlock("escaped").textContent === "Price $5 and $6.", "escaped dollars stay literal");
    const output = Array.from(preview.querySelectorAll("mjx-container, mjx-container *"));
    check(!output.some((node) => Array.from(node.attributes).some((attr) => /href$/i.test(attr.name) && !attr.value.startsWith("#"))),
      "TeX cannot create links");
    check(!preview.querySelector("mjx-container .modal-overlay, mjx-container #source"), "TeX cannot use the page's classes or ids");
    check(!output.some((node) => /url\(|border|color: ?red/i.test(node.getAttribute("style") || "")), "TeX cannot set styles");
    check(caseBlock("require").textContent.includes("require"), "require is not a TeX command here");
    check(caseBlock("matrix").querySelectorAll("mjx-assistive-mml mtr").length === 2, "the matrix keeps its two rows");
    check(caseBlock("braces").querySelector("mjx-assistive-mml").textContent.includes("{"), "escaped braces reach TeX");
    check(caseBlock("block").tagName === "DIV" && caseBlock("block").querySelector("mjx-container[display='true']"), "display block");
    check(document.querySelectorAll("#MJX-SVG-styles").length === 1, "one MathJax stylesheet");
    check(getComputedStyle(preview.querySelector("mjx-assistive-mml")).position === "absolute", "assistive MathML is visually hidden");
    check(!preview.querySelector("mjx-container[ctxtmenu_counter]"), "no MathJax context menu");
    for (const anchor of preview.querySelectorAll("mjx-container a")) anchor.click();
    check(!document.documentElement.dataset.mathXss, "no script ran from TeX");

    // Copy keeps the TeX source.
    const paragraph = caseBlock("inline");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const copied = sharingCapture(range);
    check(copied && copied.markdown === "$x^2$" && copied.plain === "$x^2$" && copied.html.includes("$x^2$"), "copy keeps the TeX source");

    // Print keeps the SVG sizes MathJax set.
    window.dispatchEvent(new Event("beforeprint"));
    const printed = document.querySelector("#sharingPaper mjx-container svg");
    check(printed && printed.getAttribute("viewBox") && /ex$/.test(printed.getAttribute("width") || ""), "print keeps the formula size");
    window.dispatchEvent(new Event("afterprint"));

    // Macros and labels follow the current text, not what was typed before.
    const allCases = source.value;
    const mathText = () => Array.from(preview.querySelectorAll("mjx-assistive-mml"), (el) => el.textContent);
    async function renderMath(markdown, expected) {
      source.value = "";
      source.dispatchEvent(new Event("input", { bubbles: true }));
      for (let i = 0; i < 40 && preview.querySelector("mjx-container"); i++) await wait(50);
      await render(markdown, expected);
      return mathText();
    }
    const define = (value) => "$" + bs + "newcommand{" + bs + "foo}{" + value + "}$ $" + bs + "foo$";
    await renderMath("$" + bs + "foo$", 1);
    check((await renderMath(define("A"), 2))[1] === "A", "a new macro applies");
    check((await renderMath(define("B"), 2))[1] === "B", "an edited macro applies");
    check((await renderMath("$" + bs + "foo x$", 1))[0].includes(bs + "foo"), "a removed macro is gone");
    check((await renderMath("$$" + bs + "label{eq} x$$", 1))[0] === "x", "label");
    check((await renderMath("$$" + bs + "label{eq} xy$$", 1))[0] === "xy", "a labelled formula can be edited");
    check((await renderMath("$$x" + bs + "tag{1}" + bs + "label{r}$$ $" + bs + "ref{r}$", 2))[1] === "1", "a reference finds its label");
    check((await renderMath("$$x" + bs + "tag{2}" + bs + "label{r}$$ $" + bs + "ref{r}$", 2))[1] === "2", "a reference follows an edited number");
    check((await renderMath("$$x" + bs + "tag{2}" + bs + "label{r}$$ $" + bs + "ref{r}+1$", 2))[1] === "2+1", "an edited reference finds its label");
    // A tag alone changes no other formula, so it needs no restart and is reused.
    check((await renderMath("$$x" + bs + "tag{1}$$\n\n$$y" + bs + "tag{1}$$\n\n$$x" + bs + "tag{1}$$", 3)).every((text) => !/multiply/.test(text)) &&
      !preview.querySelector("[data-mjx-error]"), "a repeated tag");
    check((await renderMath("$" + bs + "newcommand{" + bs + "h}{" + bs + "href{https://example.com/}{h}}" + bs + "h$", 1)).length === 1 &&
      !preview.querySelector("mjx-container [href^='http'], mjx-container a[*|href^='http']"), "links stay blocked after a reset");
    check(document.querySelectorAll("#MJX-SVG-styles").length === 1, "still one MathJax stylesheet");
    await render(allCases, 9);

    // The setting shows the source as text, is remembered, and typesets again.
    const toggle = document.getElementById("mathTypesettingToggle");
    check(toggle.checked, "math typesetting is on by default");
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(100);
    check(!preview.querySelector("mjx-container") && caseBlock("inline").textContent === "$x^2$", "off shows the TeX source");
    check(localStorage.getItem("offline_md_editor_viewer_math_typesetting_enabled") === "false", "the setting is remembered");
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 40 && preview.querySelectorAll("mjx-container").length !== 9; i++) await wait(50);
    check(preview.querySelectorAll("mjx-container").length === 9, "on typesets again");

    check(!performance.getEntriesByType("resource").some((entry) => !/^(file|data|blob):/i.test(entry.name)), "no remote request");
    check(violations.length === 0, "no Content-Security-Policy violation: " + violations.join(", "));
  };

  const anchor = "      if (!supportsFsAccess) {";
  const result = "document.documentElement.dataset.mathTest";
  const invoke = "(" + script + ")().then(() => " + result + '="passed", error => ' + result + "=String(error && error.message || error));\n";
  const inlineLibraries = (page) => page.replace(/<script src="(?:\.\/)?lib\/([^"]+)"><\/script>/g, (tag, name) =>
    "<script>\n" + readFileSync(new URL(name, libDir), "utf8").replace(/<\/script>/g, "<\\/script>") + "\n</script>");

  for (const mode of ["lib", "inlined"]) {
    const temp = mkdtempSync(join(tmpdir(), "md-math-"));
    try {
      let page = mode === "inlined" ? inlineLibraries(html) : html;
      if (mode === "lib") cpSync(libDir, join(temp, "lib"), { recursive: true });
      const insertion = page.lastIndexOf(anchor);
      assert.ok(insertion >= 0);
      page = page.slice(0, insertion) + invoke + page.slice(insertion);
      const fixture = join(temp, "math.html");
      writeFileSync(fixture, page);
      const run = spawnSync(process.argv[3], [
        "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--no-default-browser-check",
        "--window-size=1280,900", "--user-data-dir=" + join(temp, "profile"), "--dump-dom", "--virtual-time-budget=10000",
        pathToFileURL(fixture).href
      ], { encoding: "utf8", maxBuffer: 64_000_000, timeout: 120_000 });
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr.slice(-500));
      assert.equal(/<html\b[^>]*data-math-test="([^"]+)"/.exec(run.stdout)?.[1], "passed", mode);
      console.log(`OK Chromium math preview (${mode})`);
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  }
}
