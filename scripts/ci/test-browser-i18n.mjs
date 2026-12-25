// Translation contracts for the browser HTML.
//
// An entry that was never translated holds the English text in the other columns, so
// the app shows English and nothing warns about it. Every entry of STR must have a text
// for each of the 13 languages, keep the same {placeholders}, and must not repeat the
// English text. German and Brazilian Portuguese are also checked for words written
// without their special letters.
//
// The tables below only ever get shorter. An entry that is no longer needed fails the
// test too, so that a later regression of the same key is not let through.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const htmlPath = path.join(repoRoot, "apps", "browser", "offline-md-editor-viewer.html");
const html = fs.readFileSync(htmlPath, "utf8").replace(/\r\n/g, "\n");

const EXPECTED_LANGS = ["en", "ja", "zh-TW", "zh-CN", "es", "de", "ko", "pt-BR", "ru", "vi", "fr", "it", "id"];
const OTHER_LANGS = EXPECTED_LANGS.filter((lang) => lang !== "en");
const NOT_JAPANESE = OTHER_LANGS.filter((lang) => lang !== "ja");

// Keys whose text is correct even though it equals the English one, per language.
const SAME_AS_ENGLISH = {
  // Names, symbols and format codes.
  "ui.appTitle": OTHER_LANGS,
  "ui.githubVersion": OTHER_LANGS,
  "ui.findCase": OTHER_LANGS,
  "ui.findRegex": OTHER_LANGS,
  "ui.findNoMatches": OTHER_LANGS,
  "ui.diffSummary": OTHER_LANGS,
  "ui.lineEndingLf": OTHER_LANGS,
  "ui.lineEndingCrlf": OTHER_LANGS,
  "ui.lineEndingCr": OTHER_LANGS,
  "ui.bomLabel": OTHER_LANGS,
  "about.linksHeading": OTHER_LANGS,
  // Not translated yet. Remove these three together with their translation.
  "ui.cmdThemeDark": NOT_JAPANESE,
  "ui.cmdThemeBlue": NOT_JAPANESE,
  "ui.cmdThemeLight": NOT_JAPANESE,
  // The same word is correct in these languages.
  "ui.ok": ["ja", "de", "pt-BR", "vi", "fr", "it", "id"],
  "ui.folderBtn": ["id"],
  "ui.totalBytes": ["es", "de", "pt-BR"],
  "ui.readingDefault": ["de", "fr", "it"],
  "ui.fileListTitle": ["id"],
  "ui.sortNameAsc": ["de"],
  "ui.sortNameDesc": ["de"],
  "ui.viewFileList": ["id"],
  "ui.viewSource": ["fr"],
  "ui.densityStandard": ["de", "fr", "it"],
  "ui.densityCompact": ["fr"],
  "about.version": ["de", "fr"],
  "about.repoLink": ["de", "vi", "it"],
  "about.releaseLink": ["de"]
};

// Keys that still contain a misspelled word. Take a key out when its text is corrected.
const MISSPELLED_LEFT = {
  "de": [
    "ui.githubTitle", "ui.openBtn", "ui.folderTitle", "ui.folderTitleDesktop", "ui.resetSettingsTitle",
    "ui.resetSettingsConfirm", "ui.resetSettingsFailed", "ui.saveOverwrite", "ui.savePick", "ui.saveDirtyTitle",
    "ui.dropZoneTitle", "ui.findPrevious", "ui.findCaseTitle", "ui.findRegexTitle", "ui.findClose",
    "ui.findRegexError", "ui.lineCopyTitle", "ui.allCopyTitle", "ui.closeFileList", "ui.closeSource",
    "ui.closePreview", "ui.sortUpdatedAsc", "ui.deleteFile", "ui.pasteEntry", "ui.fontSizeLarge",
    "ui.fontSizeXLarge", "ui.aboutTitle", "ui.appMenuButtonTitle", "about.description", "about.noticesText",
    "about.featherIconsLicense", "about.appIconNote", "about.close", "status.loadReadyOverwrite",
    "status.loadReadyPickTarget", "status.loadReadOnlyDone", "status.noFsOpen", "status.noFsSave",
    "status.askPickTarget", "status.openFsSuccess", "status.saveDone", "status.noFsBrowseOnly",
    "status.fsOpenFailed", "status.chooseMdOnly", "status.unsupportedFile", "status.saveHint",
    "status.encodingLossWarning", "status.unsavedNavigationConfirm", "status.unsavedCloseConfirm",
    "status.closeFailed", "status.closeGuardSetupFailed", "status.externalLinkBlocked",
    "status.externalLinkFirstBlocked", "status.externalLinkOpenFailed", "status.linkMd", "status.newCreated",
    "status.noDirectoryAccess", "status.folderSelectHint", "status.folderSensitiveBlocked",
    "status.folderOpenFailed", "status.folderListingPartial", "status.launchFileOpenFailed",
    "status.folderLoaded", "status.folderRestorePermission", "status.folderCreateUnsupported",
    "status.folderNameInvalid", "status.fileCreateUnsupported", "status.fileNameInvalid",
    "status.moveUnsupported", "status.renameUnsupported", "status.renameInvalid", "status.deleteUnsupported",
    "status.deleteConfirm", "status.deleteDone", "status.deleteFailed", "status.deleteFolderConfirm",
    "status.deleteFolderDone", "status.deleteSelectedConfirm", "status.deleteSelectedDone",
    "status.deleteSelectedPartial", "status.pasteEntryDone", "status.pasteEntryFailed",
    "status.pasteEntryUnsupported", "status.pasteSelf", "status.noFiles", "status.encodingChanging",
    "preview.noPreviewForType", "preview.largeFilePaused"
  ],
  "pt-BR": [
    "ui.githubLink", "ui.githubTitle", "ui.dontShowAgain", "ui.resetSettingsTitle", "ui.resetSettingsConfirm",
    "ui.resetSettingsFailed", "ui.saveDirtyTitle", "ui.editMode", "ui.findNext", "ui.findCaseTitle",
    "ui.findRegexTitle", "ui.findRegexError", "ui.copyCodeTitle", "ui.previewHeader", "ui.sourcePlaceholder",
    "ui.closePreview", "ui.showFileTools", "ui.hideFileTools", "ui.viewPreview", "ui.fileTreeFilterLabel",
    "ui.fileTreeShowAllTitle", "ui.fileTreeFilterHelp", "ui.externalLinksHelp", "ui.fontSizeMedium",
    "ui.densityStandard", "ui.cardVisibilityAria", "ui.aboutButtonTitle", "about.version", "about.description",
    "about.appLicenseHeading", "about.appLicenseText", "about.thirdPartyHeading", "about.noticesText",
    "about.iconsHeading", "about.featherIconsLicense", "about.appIconNote", "about.repoLink",
    "about.releaseLink", "status.default", "status.loadReadOnlyDone", "status.noFsOpen", "status.noFsSave",
    "status.replaceAllDone", "status.noFsBrowseOnly", "status.convertFailed", "status.chooseMdOnly",
    "status.unsupportedFile", "status.permissionDenied", "status.saveHint", "status.encodingLossWarning",
    "status.unsavedNavigationConfirm", "status.unsavedCloseConfirm", "status.localStorageSaveFailed",
    "status.dropModeReadOnlyConfirm", "status.readOnlyBlocked", "status.externalLinkBlocked",
    "status.externalLinkFirstBlocked", "status.externalLinkOpenFailed", "status.noDirectoryAccess",
    "status.folderSelectHint", "status.folderSensitiveBlocked", "status.launchFileOpenFailed",
    "status.folderRestorePermission", "status.folderCreateUnsupported", "status.folderNameInvalid",
    "status.folderNameExists", "status.fileNameInvalid", "status.fileNameExists", "status.moveUnsupported",
    "status.moveInvalid", "status.moveExists", "status.renameUnsupported", "status.renameInvalid",
    "status.renameExists", "status.deleteUnsupported", "status.deleteConfirm", "status.deleteDone",
    "status.deleteFolderConfirm", "status.deleteFolderDone", "status.deleteSelectedConfirm",
    "status.deleteSelectedDone", "status.deleteSelectedPartial", "status.copyCodeDone", "status.noFiles",
    "status.encodingChanging", "status.encodingChangeConfirm", "preview.empty", "preview.initial",
    "preview.noPreviewForType", "preview.largeFilePaused"
  ]
};

const PORTUGUESE_WORDS = [
  "voces?", "ja", "ate", "apos", "alem", "porem", "tambem", "tres", "sera", "ira", "util", "facil", "dificil",
  "codigos?", "conteudos?", "proxim[oa]s?", "previas?", "medi[oa]s?", "unic[oa]s?", "varias", "areas?", "arvores?",
  "icones?", "paginas?", "titulos?", "numeros?", "public[oa]s?", "historicos?", "automatic[oa]s?", "especific[oa]s?",
  "maiusculas?", "minusculas?", "(?:in)?valid[oa]s?", "licencas?", "inicio", "memoria", "necessaria", "temporaria"
].join("|");

const SPELLING = {
  "de": {
    // "ue" also occurs in correct words: after a, e and q (neue, Quelle), and in these.
    correctWords: /(?<!\p{L})(?:zuerst|zueinander|soeben|\p{L}+uell\p{L}*)(?!\p{L})/giu,
    wrong: [
      /[ao]e/iu,
      /(?<![aeq])ue/iu,
      /schliess|gross|gröss|strass|heiss|ausser|äusser|weiss/iu
    ],
    samples: {
      wrong: ["Oeffnen", "Aelteste", "Menue", "Ueber", "zurueck", "Schliessen", "Gross"],
      correct: ["Öffnen", "Neue Quelle", "Neueste zuerst", "Aktuelle Dauer", "Schließen", "Geschlossen"]
    }
  },
  "pt-BR": {
    correctWords: null,
    wrong: [
      new RegExp(`(?<!\\p{L})(?:${PORTUGUESE_WORDS})(?!\\p{L})`, "iu"),
      /\p{L}(?:ao|oes)(?!\p{L})/iu,
      /[ai](?:vel|veis)(?!\p{L})/iu,
      /[aeo]rios?(?!\p{L})/iu,
      /\p{L}(?:enci|anci)as?(?!\p{L})/iu,
      /(?:(?<!f)lu|bu|tu|ru|sa|ca)id[oa]s?(?!\p{L})/iu,
      /[ae]-l[oa]s?(?!\p{L})/iu,
      /(?<!para )(?<!\p{L})a (?:esquerda|direita)(?!\p{L})/iu
    ],
    samples: {
      wrong: ["Nao salvo", "Alteracoes", "cartoes", "disponivel", "Repositorio", "ocorrencias", "excluida", "edita-lo", "Edite a esquerda"],
      correct: ["Não salvo", "Alterações", "disponível", "Repositório", "ocorrências", "excluída", "editá-lo", "abri-lo", "Fechar abas à direita", "ao lado"]
    }
  }
};

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker.trim()}`);
  const end = html.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker after: ${startMarker.trim()}`);
  return html.slice(start, end + endMarker.length);
}

const appNameSource = sliceBetween("      const APP_NAME = ", "\n");
const langsSource = sliceBetween("      const LANGS = [", "];");
const tableSource = sliceBetween("      const STR = {", "\n      };");
const { LANGS, STR } = vm.runInNewContext(`(() => {\n${appNameSource}\n${langsSource}\n${tableSource}\nreturn { LANGS, STR };\n})()`);

assert.deepEqual([...LANGS], EXPECTED_LANGS, "the 13 UI languages and their order");

const keys = Object.keys(STR);
const rowKeys = [...tableSource.matchAll(/^ {8}"((?:editing|preview|ui|about|status)\.[^"]+)": \[/gm)].map((match) => match[1]);
assert.deepEqual(rowKeys, keys, "every entry starts its own line as \"group.name\": [ and no key is written twice");

function findMisspelling(lang, text) {
  const { correctWords, wrong } = SPELLING[lang];
  const checked = correctWords ? text.replace(correctWords, "") : text;
  for (const pattern of wrong) {
    const match = pattern.exec(checked);
    if (match) return match[0];
  }
  return "";
}

for (const [lang, { samples }] of Object.entries(SPELLING)) {
  for (const text of samples.wrong) assert.notEqual(findMisspelling(lang, text), "", `${lang}: "${text}" must be reported`);
  for (const text of samples.correct) assert.equal(findMisspelling(lang, text), "", `${lang}: "${text}" must not be reported`);
}

const placeholders = (text) => (text.match(/\{[^{}]*\}/g) || []).sort().join(" ");
const problems = [];

for (const key of keys) {
  const texts = [...STR[key]];
  if (texts.length !== LANGS.length) {
    problems.push(`${key}: ${texts.length} texts, expected ${LANGS.length}`);
    continue;
  }
  const english = texts[0];
  texts.forEach((text, index) => {
    const lang = LANGS[index];
    if (typeof text !== "string" || text.trim() === "") {
      problems.push(`${key} [${lang}]: no text`);
      return;
    }
    if (placeholders(text) !== placeholders(english)) {
      problems.push(`${key} [${lang}]: placeholders "${placeholders(text)}" differ from English "${placeholders(english)}"`);
    }
    if (lang === "en") return;

    const sameAllowed = (SAME_AS_ENGLISH[key] || []).includes(lang);
    if (text === english && !sameAllowed) {
      problems.push(`${key} [${lang}]: still the English text ${JSON.stringify(english)}`);
    } else if (text !== english && sameAllowed) {
      problems.push(`${key} [${lang}]: translated, so take it out of SAME_AS_ENGLISH`);
    }

    if (SPELLING[lang] && text !== english) {
      const word = findMisspelling(lang, text);
      const left = MISSPELLED_LEFT[lang].includes(key);
      if (word && !left) problems.push(`${key} [${lang}]: misspelled near "${word}" in ${JSON.stringify(text)}`);
      if (!word && left) problems.push(`${key} [${lang}]: spelled correctly, so take it out of MISSPELLED_LEFT`);
    }
  });
}

for (const key of [...Object.keys(SAME_AS_ENGLISH), ...Object.values(MISSPELLED_LEFT).flat()]) {
  if (!keys.includes(key)) problems.push(`${key}: listed in this test but not in STR`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  console.error(`${problems.length} translation problem(s)`);
  process.exit(1);
}

console.log(`OK browser translations (${keys.length} entries, ${LANGS.length} languages)`);
