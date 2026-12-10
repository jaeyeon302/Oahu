// The checker and its source scan run in both Node and JavaScriptCore.
export const FORBIDDEN_KO_TERMS = Object.freeze({
  라벨: '레이블', 패널: 'Pane', 패인: 'Pane', 페인: 'Pane', 칸: 'Pane', '파형 창': 'Pane',
});
// English instrument headings a Korean string may only start with (the strip box's heading, and the
// accessible name that begins with it); elsewhere Korean prose uses the Korean word.
export const KO_HEADING_TERMS = Object.freeze({ Timebase: '타임베이스' });

const APP_NAME = /(?<![\p{Script=Latin}\p{N}_])O['’ʻ]?ahu(?![\p{Script=Latin}\p{N}_])/u;
const URL = /\b[a-z][a-z\d+.-]*:\/\/[^\s<>"“”]+/gi;
const QUOTED_FILE = /"[^"\r\n]*\.[a-z\d]+"|'[^'\r\n]*\.[a-z\d]+'|`[^`\r\n]*\.[a-z\d]+`/gi;
const FILE_OR_PATH = /[\w'’ʻ‘-]+(?:\.[\w-]+)+|(?:[\w.'’ʻ‘-]*[/\\])+[\w.'’ʻ‘-]+/g;
const JOINED_UNIT = /(?<![\w.:×])(?:\d+(?:[.,]\d+)*|\.\d+)(?:e[+-]?\d+)?(?:[fpnumµμkMGT]?(?:Hz|[VAsΩWFH])|[kMGT]i?B|B|dB[mV]?|px)(?![\p{L}\p{N}_])/gu;

const placeholders = text => [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), m => m[0]))].sort();

function koreanTerm(text, term) {
  if (term === '라벨' || term === '패널') return text.includes(term);
  // A preceding Hangul syllable can indicate a different word (e.g. 캠페인 or 스페인).
  const uiText = text.replace(/(?:움푹|깊게|깊이)\s+패인|패인\s+(?:곳|부분|자국|자리)/g, ' ');
  return new RegExp(`(?<!\\p{Script=Hangul})${term}`, 'u').test(uiText);
}

const escapes = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };

function unescapeJS(text) {
  return text.replace(/\\(u\{[0-9a-f]+\}|u[0-9a-f]{4}|x[0-9a-f]{2}|\r\n|[\s\S])/gi, (escape, value) => {
    if (/^[ux]./.test(value)) {
      const codePoint = parseInt(value.slice(value[1] === '{' ? 2 : 1), 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : escape;
    }
    if (/^[\r\n\u2028\u2029]/.test(value)) return '';
    return Object.hasOwn(escapes, value) ? escapes[value] : value;
  });
}

const punct = (token, value) => token?.type === 'punct' && token.value === value;
const word = (token, value) => token?.type === 'word' && token.value === value;

// Tokenize only what the checks need. Keeping template expressions separate lets calls inside
// ${...} count while quoted examples and comments stay out of the call scan.
function sourceTokens(text) {
  const lex = /(\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*"|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*')|([\p{ID_Start}_$][\p{ID_Continue}$]*)|(\?\.|\?\?|\|\||&&|=>|.)/suy;
  const template = /((?:\\[\s\S]|[^\\`$]|\$(?!\{))*)(`|\$\{)/y;
  const regex = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\[\\\r\n])+\/[a-z]*/iy;
  let index = 0;

  function scan(inTemplate = false) {
    const tokens = [];
    let braces = 0;
    while (index < text.length) {
      lex.lastIndex = index;
      const [, trivia, quoted, name, value] = lex.exec(text);
      index = lex.lastIndex;
      if (trivia) continue;
      if (quoted) {
        tokens.push({ type: 'string', value: unescapeJS(quoted.slice(1, -1)) });
      } else if (name) {
        tokens.push({ type: 'word', value: name });
      } else if (value === '`') {
        const parts = [];
        const expressions = [];
        while (index < text.length) {
          template.lastIndex = index;
          const chunk = template.exec(text);
          if (!chunk) { index = text.length; break; }
          index = template.lastIndex;
          parts.push(unescapeJS(chunk[1]));
          if (chunk[2] === '`') break;
          expressions.push(scan(true));
        }
        tokens.push({ type: 'template', value: parts[0] ?? '', parts, expressions });
      } else {
        if (inTemplate && value === '}' && braces === 0) return tokens;
        if (value === '{') braces++;
        if (value === '}') braces--;
        const previous = tokens.at(-1);
        // A slash in an expression-leading position can start a regex literal instead of division.
        if (value === '/' && (!previous ||
          (previous.type === 'punct' && /^(?:[=(:,;!\[{?]|=>|\|\||&&|\?\?)$/.test(previous.value)) ||
          (previous.type === 'word' && /^(?:return|throw|case|yield)$/.test(previous.value)))) {
          regex.lastIndex = index - 1;
          if (regex.test(text)) {
            index = regex.lastIndex;
            tokens.push({ type: 'regex' });
            continue;
          }
        }
        tokens.push({ type: 'punct', value });
      }
    }
    return tokens;
  }

  return scan();
}

const OPEN = new Set(['(', '{', '[']);
const CLOSE = new Set([')', '}', ']']);

function* outerPunctuation(tokens, start = 0) {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    const { type, value } = tokens[i];
    if (type !== 'punct') continue;
    if (depth === 0) {
      yield [i, value];
      if (CLOSE.has(value)) return;
    }
    if (OPEN.has(value)) depth++;
    if (CLOSE.has(value)) depth--;
  }
}

function argument(tokens, start, position) {
  for (const [i, value] of outerPunctuation(tokens, start)) {
    if (value !== ',' && !CLOSE.has(value)) continue;
    if (position === 0) return tokens.slice(start, i);
    if (value !== ',') break;
    position--;
    start = i + 1;
  }
  return [];
}

function* keyTokens(tokens) {
  if (tokens.length === 1) {
    const [token] = tokens;
    if (token.type === 'string' || token.type === 'template') yield token;
    return;
  }
  if (punct(tokens[0], '(')) {
    const inner = argument(tokens, 1, 0);
    if (inner.length === tokens.length - 2 && punct(tokens.at(-1), ')')) {
      yield* keyTokens(inner);
      return;
    }
  }
  let question = -1;
  let nested = 0;
  let fallback = -1;
  for (const [i, value] of outerPunctuation(tokens)) {
    if (value === '?') {
      if (question === -1) question = i;
      else nested++;
    } else if (value === ':' && question !== -1) {
      if (nested === 0) {
        yield* keyTokens(tokens.slice(question + 1, i));
        yield* keyTokens(tokens.slice(i + 1));
        return;
      }
      nested--;
    } else if (value === '||' || value === '??') {
      fallback = i;
    }
  }
  if (fallback !== -1) {
    yield* keyTokens(tokens.slice(0, fallback));
    yield* keyTokens(tokens.slice(fallback + 1));
  }
}

const I18N_ATTR = /^data-i18n(?:-[\w-]+)?$/i;
const HTML_KEY_ATTR = /^(?:data-i18n(?:-[\w-]+)?|data-k)$/i;
const DOTTED_KEY = /^[\w-]+(?:\.[\w-]+)+$/;
const KEY_ARGUMENT = new Map([
  ['t', 0], ['tx', 0], ['tr', 0], ['translate', 0], ['userError', 0], ['showError', 0],
  ['error', 0], ['propertyControl', 1], ['readOptional', 3],
]);

function scanMarkup(text, literal, script) {
  const tag = /<!--(?:[\s\S]*?)(?:-->|$)|<([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  for (let match; (match = tag.exec(text));) {
    if (!match[1]) continue;
    for (const attr of match[2].matchAll(/([^\s/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const value = attr[2] ?? attr[3] ?? attr[4];
      if (HTML_KEY_ATTR.test(attr[1]) && value !== undefined && !value.includes('\0')) literal(value);
    }
    const name = match[1].toLowerCase();
    if (/^(?:script|style|title|textarea)$/.test(name)) {
      const end = new RegExp(`</${name}\\s*>`, 'gi');
      end.lastIndex = tag.lastIndex;
      const close = end.exec(text);
      if (name === 'script') script?.(text.slice(tag.lastIndex, close?.index));
      tag.lastIndex = close ? end.lastIndex : text.length;
    }
  }
}

function scanReferences({ file, text }, literal, prefix) {
  function collect(tokens, direct) {
    for (const token of keyTokens(tokens)) {
      const { value, expressions } = token;
      if (expressions?.length) {
        if (value && (direct || value.includes('.'))) prefix(value);
      } else if (direct || DOTTED_KEY.test(value)) {
        literal(value);
      }
    }
  }

  function scan(tokens) {
    for (const [i, token] of tokens.entries()) {
      const { type, value, parts, expressions } = token;
      if (type === 'template' || type === 'string') {
        const markup = parts ? parts.join('\0') : value;
        if (markup.includes('<') && markup.includes('data-')) scanMarkup(markup, literal);
        for (const expression of expressions ?? []) scan(expression);
      }
      if (value === 'key' && (type === 'word' || type === 'string') && punct(tokens[i + 1], ':') &&
        (punct(tokens[i - 1], '{') || punct(tokens[i - 1], ','))) {
        collect(argument(tokens, i + 2, 0), false);
      }
      if (type !== 'word') continue;
      const open = punct(tokens[i + 1], '?.') ? i + 2 : i + 1;
      if (!punct(tokens[open], '(')) continue;
      if (KEY_ARGUMENT.has(value)) {
        collect(argument(tokens, open + 1, KEY_ARGUMENT.get(value)), value === 't' || value === 'tx');
      } else if (value === 'setAttribute') {
        const [name] = argument(tokens, open + 1, 0);
        if (name?.type === 'string' && I18N_ATTR.test(name.value)) collect(argument(tokens, open + 1, 1), true);
      }
    }
  }

  const script = text => scan(sourceTokens(text));
  if (/\.html?$/i.test(file)) scanMarkup(text, literal, script);
  else script(text);
}

function lintText(report, key, lang, text) {
  if (!text.trim()) report('empty', key, lang, 'Translation is empty or whitespace only.');
  const appName = text.replace(QUOTED_FILE, ' ').replace(URL, ' ').replace(FILE_OR_PATH, ' ').match(APP_NAME)?.[0];
  if (appName) report('app-name', key, lang, `Use O‘ahu in place of ${appName}.`);
  if (lang === 'ko') {
    for (const [term, replacement] of Object.entries(FORBIDDEN_KO_TERMS)) {
      if (koreanTerm(text, term)) report('ko-term', key, lang, `Use ${replacement} in place of ${term}.`);
    }
    for (const [term, replacement] of Object.entries(KO_HEADING_TERMS)) {
      if (text.slice(1).includes(term)) {
        report('ko-term', key, lang, `Use ${replacement} in place of ${term} in Korean prose (only a heading starts with ${term}).`);
      }
    }
  }
  if (lang === 'en') {
    const unit = [...text.matchAll(JOINED_UNIT)].find(match => {
      if (/^\d{3}0s$/.test(match[0])) return false;
      return !/^\d0s$/.test(match[0]) || !/\b(?:the|early|mid[- ]?|late)\s*$/i.test(text.slice(0, match.index));
    });
    if (unit) report('spacing', key, lang, `Use a narrow no-break space (U+202F) between the number and unit in ${unit[0]}.`);
  }
}

/** Check translation tables and references without evaluating source snippets. */
export function lintI18n({ tables, sources }) {
  const errors = [];
  const warnings = [];
  const known = new Map();
  const references = new Map();
  const dynamic = new Set();

  for (const source of sources) {
    scanReferences(source, key => {
      if (!references.has(key)) references.set(key, new Set());
      references.get(key).add(source.file);
    }, prefix => dynamic.add(prefix));
  }
  const prefixes = [...dynamic].sort();

  for (const { file, name, en = {}, ko = {}, ...other } of tables) {
    const languages = { en, ko, ...other };
    const keys = new Set(Object.values(languages).flatMap(Object.keys));
    const report = (code, key, lang, message) => {
      const level = ['unused-key', 'duplicate-key', 'spacing'].includes(code) ? warnings : errors;
      level.push({ code, file, key, ...(lang ? { lang } : {}), message });
    };

    for (const key of keys) {
      const english = Object.hasOwn(en, key) ? en[key] : undefined;
      if (!known.has(key)) known.set(key, new Map());
      const definitions = known.get(key);
      if (english === undefined) {
        report('missing-en', key, 'en', `Missing English translation in ${name}.`);
      } else {
        for (const [text, earlier] of definitions) {
          if (text === english) continue;
          report('duplicate-key', key, 'en', `English text differs from ${earlier.file} (${earlier.name}).`);
          break;
        }
        if (!definitions.has(english)) definitions.set(english, { file, name });
      }
      const expected = english === undefined ? null : placeholders(english);
      for (const [lang, table] of Object.entries(languages)) {
        if (!Object.hasOwn(table, key)) {
          // Keep the stable missing-ko code for a missing translation of an English key.
          if (lang !== 'en' && expected) report('missing-ko', key, lang, `Missing ${lang} translation in ${name}.`);
          continue;
        }
        const text = table[key];
        lintText(report, key, lang, text);
        if (lang === 'en' || !expected) continue;
        const actual = placeholders(text);
        if (expected.join(' ') !== actual.join(' ')) {
          report('placeholder-mismatch', key, lang,
            `Expected placeholders ${expected.join(', ') || '(none)'}, found ${actual.join(', ') || '(none)'}.`);
        }
      }
      if (!references.has(key) && !prefixes.some(prefix => key.startsWith(prefix))) {
        report('unused-key', key, undefined, `No source reference to this key in ${name}.`);
      }
    }
  }

  for (const [key, files] of references) {
    if (known.has(key)) continue;
    for (const file of files) errors.push({ code: 'unknown-key', file, key, message: 'Key is missing from all translation tables.' });
  }
  return { errors, warnings, prefixes };
}

// Recover only exported const object literals with literal language maps and string values.
// Computed properties, spreads, and expressions are deliberately left for the caller to skip.
export function extractLiteralTables(text) {
  const tokens = sourceTokens(text);
  const tables = {};
  const unsupported = [];
  let i = 0;

  function object(readValue) {
    if (!punct(tokens[i++], '{')) throw new SyntaxError('Expected a literal object');
    const entries = [];
    while (!punct(tokens[i], '}')) {
      const key = tokens[i++];
      if (!(key?.type === 'word' || key?.type === 'string') || key.value === '__proto__' || !punct(tokens[i++], ':')) {
        throw new SyntaxError('Expected a literal property');
      }
      entries.push([key.value, readValue()]);
      if (punct(tokens[i], ',')) i++;
      else if (!punct(tokens[i], '}')) throw new SyntaxError('Expected an object delimiter');
    }
    i++;
    return Object.fromEntries(entries);
  }

  function string() {
    const token = tokens[i++];
    if (token?.type !== 'string' && !(token?.type === 'template' && !token.expressions.length)) {
      throw new SyntaxError('Expected a literal translation');
    }
    return token.value;
  }

  for (let start = 0; start < tokens.length; start++) {
    if (!word(tokens[start], 'export') || !word(tokens[start + 1], 'const')) continue;
    const name = tokens[start + 2]?.value;
    if (name !== 'I18N' && name !== 'dictionaries') continue;
    i = start + 3;
    try {
      if (!punct(tokens[i++], '=')) throw new SyntaxError('Expected an initializer');
      const table = object(() => object(string));
      if (tokens[i] && !punct(tokens[i], ';')) throw new SyntaxError('Expected a statement delimiter');
      tables[name] = table;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      unsupported.push(name);
    }
  }
  return { tables, unsupported };
}
