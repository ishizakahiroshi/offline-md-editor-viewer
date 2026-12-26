// Translation contracts for the browser HTML.
//
// An entry that was never translated holds the English text in the other columns, so
// the app shows English and nothing warns about it. Every entry of STR must have a text
// for each of the 13 languages, keep the same {placeholders}, and must not repeat the
// English text. German, Brazilian Portuguese, Spanish, French, and Italian are also
// checked for words written without their special letters.
//
// The SAME_AS_ENGLISH table below only ever gets shorter. An entry that is no longer
// needed fails the test too, so that a later regression of the same key is not let through.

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
  "ui.shortcutActionHeading": ["fr"],
  "about.version": ["de", "fr"],
  "about.repoLink": ["de", "vi", "it"],
  "about.releaseLink": ["de"]
};

const PORTUGUESE_WORDS = [
  "voces?", "ja", "ate", "apos", "alem", "porem", "tambem", "tres", "sera", "ira", "util", "facil", "dificil",
  "codigos?", "conteudos?", "proxim[oa]s?", "previas?", "medi[oa]s?", "unic[oa]s?", "varias", "areas?", "arvores?",
  "icones?", "paginas?", "titulos?", "numeros?", "public[oa]s?", "historicos?", "automatic[oa]s?", "especific[oa]s?",
  "maiusculas?", "minusculas?", "(?:in)?valid[oa]s?", "licencas?", "inicio", "memoria", "necessaria", "temporaria"
].join("|");

// Note: Spanish nouns ending in -ión drop the accent in the plural (-iones).
const SPANISH_WORDS = [
  "mayusculas?", "minusculas?", "expresion", "busquedas?", "(?:in)?valid[oa]s?", "codigos?",
  "configuracion", "codificacion", "menus", "descartaran", "edicion", "version",
  "paginas?", "titulos?", "numeros?", "lineas?", "tamanos?", "pestanas?", "anadir", "pequen[oa]s?",
  "disenos?", "arbol", "aqui", "tambien", "ultim[oa]s?", "proxim[oa]s?", "unic[oa]s?",
  "rapid[oa]s?", "facil", "dificil", "informacion", "confirmacion", "seleccion", "eliminacion",
  "creacion", "actualizacion", "navegacion", "operacion", "proteccion", "conexion", "solucion"
].join("|");

const FRENCH_WORDS = [
  "reinitialis\\p{L}*", "parametres?", "echecs?", "reguliere?s?", "affiches", "accede",
  "bloques", "concue?s?", "etablir", "reseaux?", "desactives?", "defaut", "apercu",
  "editeur", "edition", "telecharg\\p{L}*", "ecraser", "deja", "egalement", "precedent",
  "derniere", "fenetre", "icone", "systeme", "caractere"
].join("|");

const ITALIAN_WORDS = [
  "densita", "modalita", "visibilita", "possibilita", "qualita", "quantita", "proprieta",
  "gia", "piu", "puo", "perche", "poiche", "cosi", "verra", "sara", "potra"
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
      wrong: ["Oeffnen", "Aelteste", "Menue", "Ueber", "zurueck", "Schliessen", "Gross", "fuer"],
      correct: ["Öffnen", "Neue Quelle", "Neueste zuerst", "Aktuelle Dauer", "Schließen", "Geschlossen", "für"]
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
      wrong: ["Nao salvo", "Alteracoes", "configuracoes", "codigo", "cartoes", "disponivel", "Repositorio", "ocorrencias", "excluida", "edita-lo", "Edite a esquerda"],
      correct: ["Não salvo", "Alterações", "configurações", "código", "disponível", "Repositório", "ocorrências", "excluída", "editá-lo", "abri-lo", "Fechar abas à direita", "ao lado"]
    }
  },
  "es": {
    correctWords: null,
    wrong: [
      new RegExp(`(?<!\\p{L})(?:${SPANISH_WORDS})(?!\\p{L})`, "iu")
    ],
    samples: {
      wrong: ["Distinguir mayusculas", "Expresion regular", "Cerrar busqueda", "Regex no valida", "Copiar codigo", "configuracion local", "Cambiando codificacion", "se descartaran", "menus"],
      correct: ["Distinguir mayúsculas", "Expresión regular", "Cerrar búsqueda", "Regex no válida", "Copiar código", "configuración local", "Cambiando codificación", "se descartarán", "menús", "Versiones {version}", "conexiones externas"]
    }
  },
  "fr": {
    correctWords: null,
    wrong: [
      new RegExp(`(?<!\\p{L})(?:${FRENCH_WORDS})(?!\\p{L})`, "iu"),
      /(?<!\p{L})prec\./iu,
      /(?<!\p{L})a internet(?!\p{L})/iu
    ],
    samples: {
      wrong: ["Reinitialiser les parametres", "Echec de la reinitialisation", "Prec.", "Expression reguliere", "sont affiches", "n'accede pas a internet", "actuellement bloques", "est concue pour ne pas etablir de connexions reseau", "desactives par defaut"],
      correct: ["Réinitialiser les paramètres", "Échec de la réinitialisation", "Préc.", "Expression régulière", "sont affichés", "n'accède pas à internet", "actuellement bloqués", "est conçue pour ne pas établir de connexions réseau", "désactivés par défaut", "Chrome bloque les dossiers", "s'affiche ici"]
    }
  },
  "it": {
    correctWords: null,
    wrong: [
      new RegExp(`(?<!\\p{L})(?:${ITALIAN_WORDS})(?!\\p{L})`, "iu"),
      /(?<!\p{L})(?:app e progettata|non e (?:possibile|stato|stata|disponibile|supportato|tornato|consentita|più|trovato|vuoto|riuscito))(?!\p{L})/iu
    ],
    samples: {
      wrong: ["Densita", "Questa app e progettata", "Non e possibile", "Modalita lettura"],
      correct: ["Densità", "Questa app è progettata", "Non è possibile", "Modalità lettura", "Info app e licenze"]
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
  const withoutPlaceholders = text.replace(/\{[^{}]*\}/g, "");
  const checked = correctWords ? withoutPlaceholders.replace(correctWords, "") : withoutPlaceholders;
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
      if (word) problems.push(`${key} [${lang}]: misspelled near "${word}" in ${JSON.stringify(text)}`);
    }
  });
}

for (const key of Object.keys(SAME_AS_ENGLISH)) {
  if (!keys.includes(key)) problems.push(`${key}: listed in this test but not in STR`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  console.error(`${problems.length} translation problem(s)`);
  process.exit(1);
}

console.log(`OK browser translations (${keys.length} entries, ${LANGS.length} languages)`);
