// MathJax 4.1.3 uses self-contained Scalable Vector Graphics (SVG) for screen and export.
// The KaTeX 0.19.1 foreignObject export passed on macOS Edge 158.0.4370.61.
// Safari 26.6.2, Chrome and Firefox were not run. TASK.md §5 thus selects MathJax.
// See WebKit bug 248437:
// https://bugs.webkit.org/show_bug.cgi?id=248437

const SCHEMA = 'oahu.textbox/1';
const DEFAULTS = {
  text: '',
  width: 0,
  fontSize: 14,
  fontFamily: '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Helvetica Neue", Arial, sans-serif',
  color: '#212121',
  background: '#FFFFFF',
  border: '#212121',
  padding: 4,
};
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const LINE_HEIGHT = 1.35;
const ERROR_COLOR = '#FF0000';
const PENDING_COLOR = '#8A9099';
const CDN = 'https://cdn.jsdelivr.net/npm/';
const MATHJAX_URL = `${CDN}mathjax@4.1.3/tex-svg.js`;
const MATHJAX_INTEGRITY = 'sha384-my9P1jDckpHD+5LZsLQ0gaiCl/RMO32HaqwBtbo/25QIMVr6xXIUCg1jvdSRcvb4';
const FONT_PATH = `${CDN}@mathjax/mathjax-newcm-font@4.1.3`;
const DYNAMIC_FONT_PATH = `${FONT_PATH}/svg/dynamic/`;
const SVG_NS = 'http://www.w3.org/2000/svg';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

// SHA-384 digests of svg/dynamic/*.js from @mathjax/mathjax-newcm-font 4.1.3.
const FONT_DIGESTS = {
  'accents-b-i': 'pc6oeANH87+nuch9/Bo/DKXbbxt7+uaKYnzO1AgwAjdqZiaAK+WoY8A6iAABh7we',
  'accents': 's2K/NyWFsxMzEWBI1okDjF1PzcctCZClNkRn7QJvLsRD1zSXFyY0Vv3TRS9ht7tq',
  'arabic': 'Siy/zqTXaLRflOZLvj2SwKxH4EmABXlf+QvHNQle7pLmnHgR4x5S8Kkv4MFki17D',
  'arrows': 'xMp7LMVfQf8cjwqKXoYfTprSUsOectHpDA/t91e6k1A++0rHs/Z03dGETP278o8B',
  'braille-d': 'pblY3op/VKgpsYLNASHEl7X0mLlrDoZ2MOkluqinBYugdwkLmLhlabzrUZGK1NVW',
  'braille': 'cM8+4VAabYas6ZuNORzvKf2CHs9SnpHfxjxMUXqNd4bhrMijym5UdV512J2voQ42',
  'calligraphic': 'uvb6HwJtxK+2zLauJ0Iwx6dgZtXOun+IHulYUQvHHDkxPC909LPMH5NkJzpd3a0Q',
  'cherokee': 'V2sPN947zcliiZJ9LDoZSMn79I+ufWLgwnGhDjE2NUKg0ZlYRQfT5WG29zka0rqw',
  'cyrillic-ss': 'qGW8J0QTYBtXIY4Q02Srj0Eh7mXaGLIGJnCxSzaiiwCzvsiCNwIl02sdR729M7jU',
  'cyrillic': 'qeaoTTK7GtjlneTi/znffi7LiZdN1I7VJ6NQ3z6dhkT2Oja9kFXI6zqz7Ouo0cPb',
  'devanagari': 'hsX5Qv//4f61gwr6y532DN1SlHI7EuoA5tmoXlsKoYprxAc3dVXJVhIa7igr6mRy',
  'double-struck': 'zjef+9ZdyiaTMEKsHyEwnHWQyhSlesUb6z8n/vt2FezVruwoEpwDp6FRjRKeaKZa',
  'fraktur': 'di1badnBSUyIoszd3IL4A1Y5X3Lqgcc4/LncsqbgmdY34z6Rt8Sm/Jvd1fPTF2If',
  'greek-ss': '1zJCl3d6ZOy5DWER925y83mknAYFtCtMyuXc88wSi28SRthVp2rcZPdqyTp8v5PN',
  'greek': 'sji/jJmjYAh38SgQ5acCgh82DqfIoOammvnAb3+S+YJeWf/sYjaRpalbwk0Q9rtN',
  'hebrew': '65wToGdBDjrok8TGLKmR6CcmicLHiGD8e42b+r731tnQh3IYUjT21DRsuMQT8/TZ',
  'latin-b': 'd2mAEK2SDbvPr49nrf0ROqi4AmYZcQvDashhmPCXoFzaCVOZE/UKGgGQ2ptd4HRu',
  'latin-bi': '5f2/cJApSuwwDXD5euuE6IvBSVgS4NBNn7WdAGqu1sTEGQHUrECB9E5+Ewn9vkL0',
  'latin-i': 'a4P6hXJGl2qobmSenZz3PQAxTgX/ioE4XBz2WgaWKpyljAeivOLgjICoDm8G3I3+',
  'latin': 'vZzwRVgIdPsXSnwKUDlLaXtxG7AzlNBIShDlZnzaIfFkFnHtmkFlQTlvEvBLvNSL',
  'marrows': 'ANGoTvI58y5l3SIYE0N3m+KSh9ltm0DqCMkEvzPjfpd0+jH4BjlpT85OXTiCME+Y',
  'math': 'P1jknQP+aWJd2gt99ohVqmAQJP7dVBXmKwjKHnktnR9LjRrQY7pAGUfJu1MEtcKw',
  'monospace-ex': 'gIrj+fYmfT2lsGW1l13pK+35MohLzsYn9+E5Ogxh9hAvLJp6b/w/8sWYmfDpuq/Y',
  'monospace-l': 'PdnP0zv6vYXhdhi6pBgP+IYJuGsA3JPl62Y3kyZZPlUNXsxSxdyc+5gRsHZ1F/hV',
  'monospace': 'CM+HphvZt5n5QXbuoZ4SBV1phgQnJ5jrVGdWCPjR7jg7btfSWJejnK20kI0DLqSx',
  'mshapes': 'gPSDQELz2TTp8BedVfSeo85IGDVx8WxlCL17Uub5yv8a5ThukMPVCrO4aO62PBD4',
  'phonetics-ss': 'KdP51xbSpCWpsIS2Z2WdKB5gysnRVC5cMdPZ9Tb1PaBXN8t4o9mufCmox4ycA6S9',
  'phonetics': 'BKHLT3+0QNJar1AmZFIdX1b/xiffPAO+qp8SaV7bnYGIKA6+BTnT06XicVTAYFYE',
  'PUA': 'DZAyEgE9Kzhgwy8Zr7mWJEZRh7n1lCtzJ/N57Bos1BHUV+MwCUHcHnQ5Qb1jHfXt',
  'sans-serif-b': 'OyaVkhBO4uc8AVRWHX6bZZfzkR17cYhXde+11Jb2PFknO8yBZlUIKGWh0xMwAOB+',
  'sans-serif-bi': 'oKSs0d7uQ7hquNYBmHQjucnQ6bV3KrfodOAYmRXLZcPfqq3hsdsd7/QEzecj3Yz/',
  'sans-serif-ex': 'SoTFwfRLqpRxqhEn4wiTU9mUGPO1BEhn5ADFh8UeEsCgZe1BqreUvTorLPa5jvwz',
  'sans-serif-i': 'GsN3ecQKLcGt8S9BCLuIpZuWDTOc0EebNIIjv7guELSrkTDm5kTCLk8Kl3CzRY7M',
  'sans-serif-r': 'nX7BkAiw+i9DbgpRH5hAmb3yHXsgNcWsy9dJWDDh/YFuws1P6MHpBGPOh4Q04LVO',
  'sans-serif': 'xQVowtOhcXlW4vvA/vvD0umzsYPD3/9fOAp6dHy1Q3pIcij4O4sw7xCIUC4PUEtA',
  'script': 'WaWzpEtv6tFOnHqQgwWbqZCjal/uNUX0nVDnIBX4TRhirz/Ioj+bcr0dgqE44GFw',
  'shapes': '6+oDjcA+1cptONVQD5/WHrdmd8ixnKE0mCjdeV5w9Cz6ormspLB2nqj5mVkUCcgU',
  'symbols-b-i': 'QuMJjXGyHXCE9VKoDJdLjlNviYMxZxBrdhAaqrQavyqNtWs7hQGVTRPka+hThZDh',
  'symbols': 'ozRx/Q8/flsoy+8hagkL4Oig9/Z6jEKvooCIdGCiUeggvIxb3Oj4SJ86GG+kCADS',
  'variants': 'ato2OZFQ7UYtTei9lNC5H8o3TJEtPvAfvZwdMLFHhXIbuXANidTvVEjqd/C3rB7C',
};

export const I18N = {
  en: {
    'textbox.placeholder': 'Type text or LaTeX',
    'textbox.mathError': 'This formula could not be rendered.',
  },
  ko: {
    'textbox.placeholder': '텍스트 또는 LaTeX', // fits the 120 px of an empty text box
    'textbox.mathError': '이 수식을 표시할 수 없습니다.',
  },
};

let mathEngine;
let editingCount = 0;
const formulaCache = new Map();

function validateNumber(name, value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number') throw new TypeError(`${name} must be a number`);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} is out of range`);
  }
}

export function makeTextBox(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new TypeError('Text box fields must be an object');
  }
  const {
    id, x, y, text = DEFAULTS.text, width = DEFAULTS.width,
    fontSize = DEFAULTS.fontSize, fontFamily = DEFAULTS.fontFamily, color = DEFAULTS.color,
    background = DEFAULTS.background, border = DEFAULTS.border, padding = DEFAULTS.padding, maxWidth = 0,
    outlineWidth,
  } = fields;
  if (typeof id !== 'string' || id.length === 0) throw new TypeError('id must be a non-empty string');
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (typeof fontFamily !== 'string' || !fontFamily.trim()) {
    throw new TypeError('fontFamily must be a non-empty string');
  }
  if (typeof color !== 'string' || !HEX_COLOR.test(color)) throw new TypeError('Invalid text color');
  if (background !== 'transparent' && (typeof background !== 'string' || !HEX_COLOR.test(background))) {
    throw new TypeError('Invalid background color');
  }
  if (border !== null && border !== 'none' && (typeof border !== 'string' || !HEX_COLOR.test(border))) {
    throw new TypeError('Invalid border color');
  }
  validateNumber('x', x);
  validateNumber('y', y);
  validateNumber('width', width, 0);
  validateNumber('fontSize', fontSize, 6, 96);
  validateNumber('padding', padding, 0);
  validateNumber('maxWidth', maxWidth, 0);
  const box = { id, text, x, y, width, fontSize, fontFamily, color, background, border, padding };
  if (outlineWidth !== undefined) {
    validateNumber('outlineWidth', outlineWidth, 0);
    box.outlineWidth = outlineWidth;
  }
  // Where it is shown, not saved: the most it may take with border and padding (CSS px; 0: no
  // limit). A box wider than that wraps to it at word boundaries (its pane's right edge).
  return maxWidth > 0 ? { ...box, maxWidth } : box;
}

/** Saved form of a box, without its display options. */
function saved(box) {
  const fields = makeTextBox(box);
  delete fields.maxWidth;
  delete fields.outlineWidth;
  return fields;
}

export function serialize(box) {
  return { schema: SCHEMA, ...saved(box) };
}

export function deserialize(obj) {
  if (obj?.schema !== SCHEMA) throw new Error('Unsupported text box schema');
  return saved(obj);
}

export function parseMath(text) {
  const segments = [];
  let plain = '';
  function flushText() {
    if (plain) segments.push({ type: 'text', value: plain });
    plain = '';
  }

  // Separate, forward-only lookaheads avoid rescanning long runs of unmatched prices.
  let displayEnd = -1;
  let inlineEnd = -1;
  for (let i = 0; i < text.length;) {
    if (text[i] === '\\' && text[i + 1] === '$') {
      plain += '$';
      i += 2;
    } else if (text.startsWith('$$', i)) {
      if (displayEnd < i + 2) {
        displayEnd = text.indexOf('$$', i + 2);
        while (displayEnd !== -1 && text[displayEnd - 1] === '\\') {
          displayEnd = text.indexOf('$$', displayEnd + 1);
        }
        if (displayEnd === -1) displayEnd = Infinity;
      }
      if (displayEnd === Infinity || displayEnd === i + 2) {
        const length = displayEnd === Infinity ? 2 : 4;
        plain += text.slice(i, i + length);
        i += length;
      } else {
        flushText();
        segments.push({ type: 'display', value: text.slice(i + 2, displayEnd) });
        i = displayEnd + 2;
      }
    } else if (text[i] === '$' && i + 1 < text.length && /\S/.test(text[i + 1])) {
      if (inlineEnd <= i) {
        inlineEnd = i + 1;
        while (inlineEnd < text.length && !/[\r\n]/.test(text[inlineEnd])) {
          if (text[inlineEnd] === '$' && /[^\s\\]/.test(text[inlineEnd - 1]) &&
              !/[0-9]/.test(text[inlineEnd + 1] ?? '')) break;
          inlineEnd++;
        }
      }
      if (text[inlineEnd] === '$' && inlineEnd > i + 1) {
        flushText();
        segments.push({ type: 'inline', value: text.slice(i + 1, inlineEnd) });
        i = inlineEnd + 1;
      } else {
        plain += text[i++];
      }
    } else {
      plain += text[i++];
    }
  }
  flushText();
  return segments;
}

export function layoutLines(segments, width, measure) {
  const lines = [];
  let runs = [];
  let lineWidth = 0;
  let spaces = '';
  let afterDisplay = false;
  let afterNewline = false;

  function endLine() {
    lines.push({ runs, width: lineWidth, display: false });
    runs = [];
    lineWidth = 0;
    spaces = '';
  }

  function addLongWord(value) {
    let fragment = '';
    for (const point of value) {
      const candidate = fragment + point;
      const candidateWidth = measure('text', candidate);
      if (fragment && candidateWidth > width) {
        runs.push({ type: 'text', value: fragment, x: 0, width: lineWidth });
        endLine();
        fragment = point;
        lineWidth = measure('text', point);
      } else {
        fragment = candidate;
        lineWidth = candidateWidth;
      }
    }
    runs.push({ type: 'text', value: fragment, x: 0, width: lineWidth });
  }

  function addToken(type, value) {
    const last = runs.at(-1);
    const merge = last?.type === 'text';
    const x = merge ? last.x : lineWidth;
    const isText = type === 'text';
    const prefix = `${merge ? last.value : ''}${spaces}`;
    const text = isText ? prefix + value : prefix;
    const textWidth = text ? measure('text', text) : 0;
    const mathWidth = isText ? 0 : measure(type, value);
    if (width && x + textWidth + mathWidth > width) {
      if (runs.length) endLine();
      const tokenWidth = isText ? measure(type, value) : mathWidth;
      if (isText && tokenWidth > width) {
        addLongWord(value);
      } else {
        runs.push({ type, value, x: 0, width: tokenWidth });
        lineWidth = tokenWidth;
      }
      return;
    }
    if (text) {
      if (merge) runs.pop();
      runs.push({ type: 'text', value: text, x, width: textWidth });
    }
    lineWidth = x + textWidth;
    if (!isText) {
      runs.push({ type, value, x: lineWidth, width: mathWidth });
      lineWidth += mathWidth;
    }
    spaces = '';
  }

  for (const { type, value } of segments) {
    if (type === 'display') {
      if (runs.length) endLine();
      const w = measure(type, value);
      lines.push({ runs: [{ type, value, x: 0, width: w }], width: w, display: true });
      afterDisplay = true;
      afterNewline = false;
      continue;
    }
    const tokens = type === 'text' ? value.matchAll(/\n|[^\S\n]+|\S+/g) : [[value]];
    for (const [token] of tokens) {
      if (type === 'text' && /^\s/.test(token)) {
        if (token === '\n') {
          if (!afterDisplay) endLine();
          afterNewline = !afterDisplay;
          afterDisplay = false;
        } else if (runs.length) {
          spaces += token;
        }
      } else {
        addToken(type, token);
        afterDisplay = false;
        afterNewline = false;
      }
    }
  }
  if (runs.length || !lines.length || afterNewline) endLine();

  const contentWidth = width || lines.reduce((widest, line) => Math.max(widest, line.width), 0);
  for (const line of lines) {
    if (line.display) line.runs[0].x = (contentWidth - line.width) / 2;
  }
  return lines;
}

export function shouldIgnoreGlobalKey(event) {
  const target = event.target;
  return Boolean(event.isComposing || event.keyCode === 229 || event.key === 'Process' || editingCount ||
    target?.isContentEditable || ['TEXTAREA', 'INPUT', 'SELECT'].includes(target?.tagName));
}

function loadScript(url, integrity) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.integrity = integrity;
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load ${url}`));
    document.head.append(script);
  });
}

export function loadMathEngine() {
  if (mathEngine) return mathEngine;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('MathJax requires a browser document'));
  }
  mathEngine = new Promise((resolve, reject) => {
    window.MathJax = {
      startup: { typeset: false },
      output: { fontPath: FONT_PATH, linebreaks: { inline: false } },
      svg: { fontCache: 'none' },
      tex: {
        // Keep the bundled TeX packages and report unknown commands as errors.
        packages: { '[-]': ['noundefined', 'require', 'autoload'] },
        formatError: (_jax, error) => { throw error; },
      },
      options: {
        enableMenu: false,
        enableEnrichment: false,
        enableComplexity: false,
        enableSpeech: false,
        enableBraille: false,
        enableExplorer: false,
      },
      loader: {
        failed: reject,
        require(url) {
          const name = url.slice(DYNAMIC_FONT_PATH.length, -3);
          if (!url.startsWith(DYNAMIC_FONT_PATH) || !url.endsWith('.js') || !Object.hasOwn(FONT_DIGESTS, name)) {
            return Promise.reject(new Error(`Unexpected MathJax dependency: ${url}`));
          }
          return loadScript(url, `sha384-${FONT_DIGESTS[name]}`);
        },
      },
    };
    loadScript(MATHJAX_URL, MATHJAX_INTEGRITY)
      .then(() => window.MathJax.startup.promise)
      .then(resolve, reject);
  });
  return mathEngine;
}

// ---- Untrusted TeX -----------------------------------------------------------------------------
// Formulas come from files (Setup.lss names and labels, LNB sessions, text boxes), so they are
// checked before MathJax sees them: \mmlToken (the base package) sets any MathML attribute, e.g.
// mglyph src (fetched while typesetting) or style/class/id (copied into the page with the SVG).
// The other names are not loaded (no autoload) and are refused here too, in case that changes.
const UNSAFE_TEX = /\\(?:mmlToken|href|style|class|cssId|unicode|require|bbox|data|color|textcolor|colorbox|fcolorbox|enclose|texttip|mathtip|toggle)/;
// Attributes of the typeset SVG that could load something or reach the page's CSS and ids. MathJax
// writes none of them inside its SVG itself (the root keeps its own style: vertical-align).
const UNSAFE_SVG_ATTRIBUTE = /^(?:style|class|id|href|xlink:href|src|data-mjx-href|on.*)$/i;
const CSS_FETCH = /url\s*\(|image(?:-set)?\s*\(|\\/i;

/** Whether TeX may be typeset: a string without the macros above (raw text is shown otherwise). */
export function isSafeTex(tex) {
  return typeof tex === 'string' && !UNSAFE_TEX.test(tex);
}

/** Remove what could fetch a URL or style the page from a typeset SVG's descendants (in place). */
function cleanSvg(svg) {
  for (const node of svg.querySelectorAll('*')) {
    for (const { name, value } of [...node.attributes]) {
      const inert = /^(?:data|aria)-/i.test(name) && name.toLowerCase() !== 'data-mjx-href';
      if (UNSAFE_SVG_ATTRIBUTE.test(name) || (!inert && CSS_FETCH.test(value))) node.removeAttribute(name);
    }
  }
  return svg;
}

// ---- Inline formulas in one-line names (descriptor strip, scope labels) ----------------------
// Typeset once per TeX string, whoever asks first; later views read the settled result
// synchronously (inlineSvgNow), so redrawing an unchanged name never re-typesets or flickers.

const inlineSvgs = new Map();   // TeX -> {promise, svg: SVGSVGElement|null|undefined}
const inlineImages = new Map(); // [TeX, width, height, color] -> {promise, image: HTMLImageElement|null|undefined}

function bounded(cache, limit) {
  if (cache.size >= limit) cache.delete(cache.keys().next().value);
}

/**
 * Self-contained SVG of an inline formula; resolves null when MathJax cannot render it or it is
 * not one line sized in ex (the caller then shows the raw "$..$" text).
 */
export function inlineSvg(tex) {
  let entry = inlineSvgs.get(tex);
  if (!entry) {
    bounded(inlineSvgs, 256);
    entry = { svg: undefined, promise: null };
    entry.promise = (async () => {
      if (!isSafeTex(tex)) return null;
      await loadMathEngine();
      const node = await window.MathJax.tex2svgPromise(tex, { display: false });
      const all = node.querySelectorAll('svg');
      const svg = all.length === 1 ? all[0] : null;
      // One line in ex units only: a line break (\\) gives width="100%", which no line can hold.
      const ex = (name) => /^\d*\.?\d+(?:e[+-]?\d+)?ex$/i.test(svg.getAttribute(name) ?? '');
      return svg && ex('width') && ex('height') && !svg.querySelector('[data-mjx-error], foreignObject, image') ? cleanSvg(svg) : null;
    })().catch(() => null).then((svg) => {
      entry.svg = svg;
      return svg;
    });
    inlineSvgs.set(tex, entry);
  }
  return entry.promise;
}

/** The settled inlineSvg(tex): the SVG, null when it failed, undefined while pending or never asked. */
export function inlineSvgNow(tex) {
  return inlineSvgs.get(tex)?.svg;
}

/** MathJax size of an inline SVG in ex: width, height and vertical-align (negative depth). */
export function svgExSize(svg) {
  return {
    w: parseFloat(svg.getAttribute('width')) || 0,
    h: parseFloat(svg.getAttribute('height')) || 0,
    va: parseFloat(svg.style.verticalAlign) || 0,
  };
}

let outlineNumber = 0;

/** Size and color an SVG formula. Pad its view for a white glyph outline without changing layout. */
export function formulaSvg(svg, width, height, color, outline = 0) {
  const copy = svg.cloneNode(true);
  copy.setAttribute('width', width);
  copy.setAttribute('height', height);
  copy.style.verticalAlign = '';
  copy.style.color = color;
  if (!outline) return copy;

  const doc = copy.ownerDocument;
  const svgNode = (tag, attributes = {}) => {
    const element = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  };
  const size = { width: width + 2 * outline, height: height + 2 * outline };
  const root = svgNode('svg', size);
  const id = `oahu-text-outline-${++outlineNumber}`;
  const filter = svgNode('filter', { id, filterUnits: 'userSpaceOnUse', x: 0, y: 0, ...size });
  filter.append(
    svgNode('feMorphology', { in: 'SourceAlpha', operator: 'dilate', radius: outline, result: 'halo' }),
    svgNode('feFlood', { 'flood-color': '#FFFFFF', result: 'white' }),
    svgNode('feComposite', { in: 'white', in2: 'halo', operator: 'in', result: 'outline' }),
  );
  const merge = svgNode('feMerge');
  merge.append(svgNode('feMergeNode', { in: 'outline' }), svgNode('feMergeNode', { in: 'SourceGraphic' }));
  filter.append(merge);
  const glyphs = svgNode('g', { filter: `url(#${id})` });
  copy.setAttribute('x', outline);
  copy.setAttribute('y', outline);
  glyphs.append(copy);
  root.append(filter, glyphs);
  return root;
}

/** Draw a fixed white outline behind Canvas text in the caller's drawing units. */
export function drawText(ctx, text, x, y, outline = 0, maxWidth) {
  if (outline) {
    ctx.save();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * outline;
    ctx.strokeText(text, x, y, maxWidth);
    ctx.restore();
  }
  ctx.fillText(text, x, y, maxWidth);
}

/** Formulas with an outline are padded by the outline radius on each side. */
export function drawFormula(ctx, image, x, y, width, height, outline = 0) {
  ctx.drawImage(image, x - outline, y - outline, width + 2 * outline, height + 2 * outline);
}

/** Draw the global background and border inside a pane text element's bounds. */
export function drawTextboxFrame(ctx, style, x, y, w, h, color = '#212121', opacity = 1) {
  if (!style?.border && !style?.background) return;
  ctx.save();
  if (style.background) {
    const alpha = ctx.globalAlpha;
    ctx.globalAlpha *= opacity;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = alpha;
  }
  if (style.border) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
  }
  ctx.restore();
}

async function svgImage(svg) {
  svg.removeAttribute('xmlns');
  svg.setAttributeNS(XMLNS_NS, 'xmlns', SVG_NS);
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await image.decode();
  return image;
}

/**
 * The formula as an image for canvas drawing (PNG export, pane label rows), rasterised at
 * width x height device pixels and painted in `color` (MathJax paints with currentColor). Null
 * when it cannot render.
 */
export function inlineImage(tex, width, height, color, outline = 0) {
  const key = JSON.stringify([tex, width, height, color, outline]);
  let entry = inlineImages.get(key);
  if (!entry) {
    bounded(inlineImages, 256);
    entry = { image: undefined, promise: null };
    entry.promise = (async () => {
      const svg = await inlineSvg(tex);
      if (!svg) return null;
      return svgImage(formulaSvg(svg, width, height, color, outline));
    })().catch(() => null).then((image) => {
      entry.image = image;
      return image;
    });
    inlineImages.set(key, entry);
  }
  return entry.promise;
}

/**
 * The settled inlineImage(...) for drawing in a frame: the image, null when it failed, undefined
 * while pending or never asked (canvas views draw raw text for one frame and redraw when it is ready).
 */
export function inlineImageNow(tex, width, height, color, outline = 0) {
  return inlineImages.get(JSON.stringify([tex, width, height, color, outline]))?.image;
}

/**
 * A check to run after drawing canvas text: while `fonts` (document.fonts) is loading, `onLoaded`
 * runs once its `ready` promise settles (one wait at a time). Canvas views redraw then; the
 * FontFaceSet 'loadingdone' event does that in Chromium and Firefox but never fires in Safari.
 * @param {{status?: string, ready?: Promise<unknown>}|undefined} fonts
 * @param {() => void} onLoaded
 * @returns {() => void}
 */
export function fontLoadWatcher(fonts, onLoaded) {
  let waiting = false;
  return () => {
    if (waiting || fonts?.status !== 'loading') return;
    waiting = true;
    Promise.resolve(fonts.ready).catch(() => {}).then(() => {
      waiting = false;
      onLoaded();
    });
  };
}

function font(box, scale = 1) {
  return `${box.fontSize * scale}px ${box.fontFamily}`;
}

async function loadFont(box) {
  try {
    await document.fonts.load(font(box), box.text);
  } catch {
    // The browser will use the next available family.
  }
}

function fontEx(box) {
  const probe = document.createElement('span');
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: '1ex', font: font(box) });
  (document.body ?? document.documentElement).append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width || box.fontSize / 2;
}

async function formulaImage(type, value, box, ex) {
  if (!isSafeTex(value)) throw new Error('Formula refused: it could load or style something');
  const node = await window.MathJax.tex2svgPromise(value, { display: type === 'display' });
  // Inline line breaking can otherwise return several sibling SVG fragments.
  const fragments = node.querySelectorAll('svg');
  const svg = fragments.length === 1 ? fragments[0].cloneNode(true) : null;
  if (!svg || svg.querySelector('[data-mjx-error], foreignObject, image')) {
    throw new Error('MathJax did not produce a self-contained formula');
  }
  const width = parseFloat(svg.getAttribute('width')) * ex;
  const height = parseFloat(svg.getAttribute('height')) * ex;
  const depth = -(parseFloat(svg.style.verticalAlign) || 0) * ex;
  const image = await svgImage(formulaSvg(cleanSvg(svg), width, height, box.color, box.outlineWidth));
  return { status: 'ready', image, width, height, depth };
}

function cachedFormula(type, value, box, ex) {
  const key = JSON.stringify([type, value, box.fontSize, box.color, box.outlineWidth ?? 0, ex]);
  if (!formulaCache.has(key)) {
    // The cache can be shared by views and exports without retaining every edited formula.
    if (formulaCache.size >= 256) formulaCache.delete(formulaCache.keys().next().value);
    formulaCache.set(key, formulaImage(type, value, box, ex).catch(() => ({ status: 'error' })));
  }
  return formulaCache.get(key);
}

async function prepareMath(segments, box, onPending) {
  const formulas = segments.filter(({ type }) => type !== 'text');
  const math = new Map();
  const available = formulas.length ? loadMathEngine().then(() => true, () => false) : null;
  await loadFont(box);
  if (!available) return math;
  onPending?.(math);
  const ready = await available;
  const ex = ready ? fontEx(box) : 0;
  await Promise.all(formulas.map(async ({ type, value }) => {
    const result = ready ? await cachedFormula(type, value, box, ex) : { status: 'error' };
    math.set(formulaKey(type, value), result);
  }));
  return math;
}

function formulaKey(type, value) {
  return `${type}:${value}`;
}

function borderWidth(box) {
  return box.border === null || box.border === 'none' ? 0 : 1;
}

function measureBox(ctx, box, segments, math) {
  ctx.save();
  ctx.font = font(box);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const em = box.fontSize;
  const sample = ctx.measureText('Hg한');
  const ascent = sample.fontBoundingBoxAscent ?? em * 0.8;
  const descent = sample.fontBoundingBoxDescent ?? em * 0.2;
  const step = LINE_HEIGHT * em;
  const edge = box.padding + borderWidth(box);
  const outline = box.outlineWidth ?? 0;
  const metrics = new Map();

  function getMetrics(type, value) {
    const key = formulaKey(type, value);
    if (!metrics.has(key)) {
      const formula = math.get(key);
      if (formula?.status === 'ready') {
        metrics.set(key, formula);
      } else {
        const delim = type === 'inline' ? '$' : '$$';
        const lines = type === 'text' ? [value] : `${delim}${value}${delim}`.split(/\r?\n/);
        const ink = lines.map(line => ctx.measureText(line));
        metrics.set(key, {
          status: type === 'text' ? 'text' : formula?.status ?? 'pending',
          lines, ink, width: ink.reduce((w, line) => Math.max(w, line.width), 0),
          height: ascent + descent + (lines.length - 1) * step,
          depth: descent + (lines.length - 1) * step,
        });
      }
    }
    return metrics.get(key);
  }

  try {
    const measureRun = (type, value) => (type === 'text' ? ctx.measureText(value).width : getMetrics(type, value).width);
    // Wrapped to maxWidth with the sizes it is drawn at: its formulas typeset once they are ready.
    const layoutWidth = fitWidth(segments, box.width, box.maxWidth, edge, measureRun);
    const lines = layoutLines(segments, layoutWidth, measureRun);
    const width = (layoutWidth || lines.reduce((w, line) => Math.max(w, line.width), 0)) + 2 * edge;
    let y = edge;
    let left = 0;
    let right = width;
    const placements = [];
    for (const line of lines) {
      const items = line.runs.map(run => ({ x: edge + run.x, ...getMetrics(run.type, run.value) }));
      let height;
      let baseline;
      if (line.display) {
        height = items[0].height + em / 2;
        baseline = y + em / 4 + items[0].height - items[0].depth;
      } else {
        let above = 0;
        let below = 0;
        for (const item of items) {
          if (item.status === 'text') {
            above = Math.max(above, item.ink[0].actualBoundingBoxAscent ?? ascent);
            below = Math.max(below, item.ink[0].actualBoundingBoxDescent ?? descent);
          } else {
            above = Math.max(above, item.height - item.depth + 1);
            below = Math.max(below, item.depth + 1);
          }
        }
        // Independently reserve ascent and descent so a deep formula cannot overlap a tall one.
        height = Math.max(step, above + below);
        const naturalBaseline = (height - ascent - descent) / 2 + ascent;
        baseline = y + Math.max(above, Math.min(naturalBaseline, height - below));
      }
      for (const item of items) {
        const top = baseline - (item.height - item.depth);
        placements.push({ ...item, top, baseline });
        left = Math.min(left, item.x - outline);
        right = Math.max(right, item.x + item.width + outline);
        for (const ink of item.ink ?? []) {
          left = Math.min(left, item.x - (ink.actualBoundingBoxLeft ?? 0) - outline);
          right = Math.max(right, item.x + (ink.actualBoundingBoxRight ?? ink.width) + outline);
        }
      }
      y += height;
    }
    return { width, height: y + edge, left, right, placements, wrapped: layoutWidth !== box.width };
  } finally {
    ctx.restore();
  }
}

function paint(ctx, box, geometry, x, y, scale) {
  const { width, height, placements } = geometry;
  const border = borderWidth(box);
  const outline = (box.outlineWidth ?? 0) * scale;
  ctx.save();
  try {
    ctx.translate(x * scale, y * scale);
    if (box.background !== 'transparent') {
      ctx.fillStyle = box.background;
      ctx.fillRect(0, 0, width * scale, height * scale);
    }
    if (border) {
      ctx.strokeStyle = box.border;
      ctx.lineWidth = scale;
      ctx.strokeRect(scale / 2, scale / 2, (width - 1) * scale, (height - 1) * scale);
    }
    ctx.font = font(box, scale);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const item of placements) {
      if (item.image) {
        drawFormula(ctx, item.image, item.x * scale, item.top * scale, item.width * scale, item.height * scale, outline);
      } else {
        ctx.fillStyle = item.status === 'error' ? ERROR_COLOR : item.status === 'pending' ? PENDING_COLOR : box.color;
        item.lines.forEach((line, index) => {
          drawText(ctx, line, item.x * scale, (item.baseline + index * LINE_HEIGHT * box.fontSize) * scale, outline);
        });
      }
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Size (CSS px) of a text box as drawn, measured at once with `ctx` (a 2D context): its formulas
 * as their raw "$..$" text (they are usually that wide or narrower once typeset). A stacked formula
 * (a fraction, a root) is taller than its raw text, so `formulas` says when to leave room for it.
 * With `box.maxWidth`, wrapped to it like the box shown (as wide as its longest word at the least).
 * @returns {{width:number, height:number, formulas:boolean}}
 */
export function measureTextBox(ctx, box) {
  const snapshot = makeTextBox(box);
  const segments = parseMath(snapshot.text);
  const { width, height } = measureBox(ctx, snapshot, segments, new Map());
  return { width, height, formulas: segments.some(segment => segment.type !== 'text') };
}

/**
 * Width (CSS px, without border and padding) to lay `segments` out at in a box `width` wide (0: as
 * wide as its lines) that may take at most `maxWidth` px with its border and padding (`edge` px a
 * side; 0: no limit): its own when that fits (half a pixel over still fits: a box moved to end at
 * the edge, rounding in its anchor), else wrapped at word boundaries (layoutLines) and as wide as
 * its widest line then. A word (or formula) wider than that is not split: the box is as wide as
 * it, and its pane cuts what does not fit. `measure(type, value)`: a run's width.
 */
function fitWidth(segments, width, maxWidth, edge, measure) {
  if (!(maxWidth > 0)) return width;
  const widest = lines => lines.reduce((w, line) => Math.max(w, line.width), 0);
  if ((width || widest(layoutLines(segments, 0, measure))) + 2 * edge <= maxWidth + 0.5) return width;
  let word = 0;
  for (const { type, value } of segments) {
    if (type !== 'text') word = Math.max(word, measure(type, value));
    else for (const [token] of value.matchAll(/\S+/g)) word = Math.max(word, measure('text', token));
  }
  const limit = Math.max(maxWidth - 2 * edge, word, 1);
  // As wide as the widest wrapped line: the same lines again, a border that hugs them.
  return Math.min(limit, Math.ceil(widest(layoutLines(segments, limit, measure))));
}

export async function renderToCanvas(ctx, box, scale = 1) {
  validateNumber('scale', scale, Number.MIN_VALUE);
  const snapshot = makeTextBox(box);
  const segments = parseMath(snapshot.text);
  const math = await prepareMath(segments, snapshot);
  const geometry = measureBox(ctx, snapshot, segments, math);
  paint(ctx, snapshot, geometry, snapshot.x, snapshot.y, scale);
  return { width: geometry.width, height: geometry.height };
}

export function createTextBox(container, box, { t = key => I18N.en[key] ?? key, onCommit, onEditStart, onEditEnd } = {}) {
  let current = makeTextBox(box);
  const doc = container.ownerDocument;
  const element = doc.createElement('div');
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const overlays = doc.createElement('div');
  let editor;
  let composing = false;
  let compositionTimer;
  let destroyed = false;
  let revision = 0;
  let contentWidth = 0;
  let wrapped = false; // last drawn wrapped to its maxWidth: the editor wraps at the same width

  element.style.position = 'absolute';
  canvas.style.position = 'absolute';
  canvas.setAttribute('role', 'img');
  overlays.setAttribute('aria-hidden', 'true');
  element.append(canvas, overlays);
  container.append(element);

  function draw(segments, math) {
    const scale = doc.defaultView.devicePixelRatio || 1;
    const geometry = measureBox(ctx, current, segments, math);
    const { width, height, left, right } = geometry;
    const borderAndPadding = current.padding + borderWidth(current);
    contentWidth = width - 2 * borderAndPadding;
    wrapped = geometry.wrapped;
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    canvas.width = Math.max(1, Math.ceil((right - left) * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    Object.assign(canvas.style, {
      left: `${left}px`, top: '0', width: `${canvas.width / scale}px`, height: `${canvas.height / scale}px`,
    });
    paint(ctx, current, geometry, -left, 0, scale);

    const areas = geometry.placements.filter(item => item.status !== 'text').map(item => {
      const span = doc.createElement('span');
      span.dataset.textboxMath = item.status;
      Object.assign(span.style, {
        position: 'absolute', left: `${item.x}px`, top: `${item.top}px`,
        width: `${item.width}px`, height: `${item.height}px`,
        pointerEvents: item.status === 'error' ? 'auto' : 'none',
      });
      if (item.status === 'error') span.title = t('textbox.mathError');
      return span;
    });
    overlays.replaceChildren(...areas);
  }

  async function render() {
    const ticket = ++revision;
    element.style.left = `${current.x}px`;
    element.style.top = `${current.y}px`;
    if (editor) {
      styleEditor();
      return;
    }
    const segments = parseMath(current.text);
    canvas.setAttribute('aria-label', current.text);
    const drawCurrent = math => {
      if (!destroyed && ticket === revision) draw(segments, math);
    };
    drawCurrent(await prepareMath(segments, current, drawCurrent));
  }

  function growEditor() {
    const border = 2 * borderWidth(current);
    editor.style.height = '0';
    const height = editor.scrollHeight + border;
    editor.style.height = `${height}px`;
    const scrollbar = editor.offsetHeight - editor.clientHeight - border;
    if (scrollbar > 0) editor.style.height = `${height + scrollbar}px`;
  }

  function styleEditor() {
    const inset = 2 * (current.padding + borderWidth(current));
    const wrapAt = current.width || (wrapped ? contentWidth : 0);
    const width = (wrapAt || Math.max(120, contentWidth)) + inset;
    Object.assign(editor.style, {
      boxSizing: 'border-box', display: 'block', width: `${width}px`, font: font(current),
      lineHeight: String(LINE_HEIGHT), padding: `${current.padding}px`, margin: '0', borderRadius: '0',
      border: borderWidth(current) ? `1px solid ${current.border}` : 'none',
      color: current.color, background: current.background,
      resize: 'none', overflowY: 'hidden', wordBreak: 'keep-all', overflowWrap: 'anywhere',
      whiteSpace: wrapAt ? 'pre-wrap' : 'pre',
    });
    editor.wrap = wrapAt ? 'soft' : 'off';
    editor.placeholder = t('textbox.placeholder');
    editor.setAttribute('aria-label', editor.placeholder);
    element.style.width = `${width}px`;
    growEditor();
    element.style.height = editor.style.height;
  }

  /** `byKey`: ended with Escape or Shift/Ctrl/⌘+Enter (the focus was in the text: it is on the page now). */
  function finishEditing(commit = true, byKey = false) {
    if (!editor) return;
    const textarea = editor;
    editor = undefined;
    clearTimeout(compositionTimer);
    composing = false;
    editingCount--;
    if (commit) current = { ...current, text: textarea.value };
    textarea.remove();
    canvas.hidden = false;
    overlays.hidden = false;
    if (!destroyed) void render();
    try {
      if (commit) onCommit?.({ ...current });
    } finally {
      onEditEnd?.(commit, byKey);
    }
  }

  function edit() {
    if (editor || destroyed) return;
    revision++;
    const textarea = doc.createElement('textarea');
    editor = textarea;
    editingCount++;
    canvas.hidden = true;
    overlays.hidden = true;
    textarea.value = current.text;
    textarea.rows = 1;
    textarea.spellcheck = false;
    element.append(textarea);
    styleEditor();
    textarea.addEventListener('input', () => {
      if (editor !== textarea) return;
      growEditor();
      element.style.height = textarea.style.height;
    });
    textarea.addEventListener('compositionstart', () => {
      if (editor !== textarea) return;
      clearTimeout(compositionTimer);
      composing = true;
    });
    textarea.addEventListener('compositionend', () => {
      if (editor !== textarea) return;
      clearTimeout(compositionTimer);
      compositionTimer = setTimeout(() => { composing = false; }, 0);
    });
    textarea.addEventListener('keydown', event => {
      event.stopPropagation();
      if (editor !== textarea || composing || event.isComposing || event.keyCode === 229) return;
      // Shift, Ctrl or Command + Enter finish editing like a click outside; plain Enter is a new line.
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.shiftKey || event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        finishEditing(event.key === 'Enter', true);
      }
    });
    textarea.addEventListener('blur', () => {
      if (editor === textarea) finishEditing();
    });
    onEditStart?.();
    if (editor === textarea) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }
  }

  element.addEventListener('dblclick', edit);
  void render();
  return {
    element,
    get box() { return { ...current }; },
    async update(patch) {
      if (destroyed) throw new Error('Cannot update a destroyed text box');
      const next = makeTextBox({ ...current, ...patch });
      if (next.id !== current.id) throw new TypeError('Cannot change a text box id');
      current = next;
      await render();
    },
    edit,
    finishEditing,
    isEditing: () => Boolean(editor),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        finishEditing(false);
      } finally {
        element.remove();
      }
    },
  };
}
