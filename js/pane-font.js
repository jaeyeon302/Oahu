// The font of every character drawn on the panes (legends, zero levels, XY and 3D labels and
// read-outs, trace labels, text boxes): one choice for all panes, state.paneFont. The app's own
// controls (top bar, descriptor strip, menus, popovers) keep their font.
//   'sans'   Pretendard (the default until 2026-12-11)
//   'latex'  New Computer Modern, the LaTeX text font (MathJax draws formulas in its math sibling),
//            served from vendor/web-computer-modern-1.1.0/ and loaded only when it is chosen
//   'times'  Times New Roman of the system, else Times, Liberation Serif or Tinos (the default)
// In 'latex' and 'times' Korean comes from a system Korean serif (New Computer Modern and Times
// New Roman have no Hangul). Any other character New Computer Modern lacks comes from the Times
// New Roman family list first (as all of the text does while its files cannot be fetched).

export const PANE_FONTS = Object.freeze(['sans', 'latex', 'times']);
export const DEFAULT_PANE_FONT = 'times';

/** CSS family name of the vendored New Computer Modern faces (FontFace objects added by loadPaneFont). */
export const LATEX_FAMILY = 'Oahu New Computer Modern';

const LATIN_SERIF = '"Times New Roman", Times, "Liberation Serif", Tinos';
const KOREAN_SERIF = 'AppleMyungjo, Batang, "바탕", "Noto Serif CJK KR", "Noto Serif KR"';
const STACKS = {
  sans: '"Pretendard Variable", "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  latex: `"${LATEX_FAMILY}", ${LATIN_SERIF}, ${KOREAN_SERIF}, serif`,
  times: `${LATIN_SERIF}, ${KOREAN_SERIF}, serif`,
};

/**
 * The three New Computer Modern 10 pt faces (web-computer-modern 1.1.0-new-cm-7-0-2, see
 * vendor/web-computer-modern-1.1.0/README.txt). `drawn`: loaded before the panes switch to
 * 'latex' (the regular text and the bold zero-level names); the italic one only when text needs it.
 */
const LATEX_FACES = [
  { file: 'newcm-regular.woff2', weight: '400', style: 'normal', drawn: true },
  { file: 'newcm-italic.woff2', weight: '400', style: 'italic', drawn: false },
  { file: 'newcm-bold.woff2', weight: '700', style: 'normal', drawn: true },
];

/** Whether `name` is one of PANE_FONTS. */
export function isPaneFont(name) {
  return typeof name === 'string' && PANE_FONTS.includes(name);
}

/** CSS font-family list of pane font `name` (an unknown name: the default's). */
export function paneFontFamily(name) {
  return STACKS[isPaneFont(name) ? name : DEFAULT_PANE_FONT];
}

/** URLs of the vendored faces, by file name (resolved against this module; none outside a browser). */
function faceUrls() {
  if (typeof URL !== 'function' || !import.meta.url) return {};
  return {
    'newcm-regular.woff2': new URL('../vendor/web-computer-modern-1.1.0/newcm-regular.woff2', import.meta.url).href,
    'newcm-italic.woff2': new URL('../vendor/web-computer-modern-1.1.0/newcm-italic.woff2', import.meta.url).href,
    'newcm-bold.woff2': new URL('../vendor/web-computer-modern-1.1.0/newcm-bold.woff2', import.meta.url).href,
  };
}

/**
 * The New Computer Modern faces as FontFace objects, not yet in a document. font-display block:
 * text in the family waits for its face (canvas text is drawn only once loadPaneFont has loaded it).
 * @param {typeof FontFace} FontFaceClass  the document's FontFace
 * @param {Object<string,string>} [urls]  file name -> URL (default: the vendored files)
 * @returns {Array<{face: FontFace, drawn: boolean}>}
 */
export function latexFontFaces(FontFaceClass, urls = faceUrls()) {
  return LATEX_FACES.map(({ file, weight, style, drawn }) => ({
    face: new FontFaceClass(LATEX_FAMILY, `url("${urls[file]}") format("woff2")`, { weight, style, display: 'block' }),
    drawn,
  }));
}

/** document -> {faces, ready}: the 'latex' faces added to it and the promise of their loading. */
const loads = new WeakMap();

/** The FontFace class of `doc`, when it can take faces (none outside a browser). */
function fontFaceClass(doc) {
  const FontFaceClass = doc?.defaultView?.FontFace;
  return typeof FontFaceClass === 'function' && typeof doc.fonts?.add === 'function' ? FontFaceClass : null;
}

/**
 * Make pane font `name` ready to draw in `doc`: for 'latex' its faces are added to doc.fonts (once)
 * and loaded; the others are system or page fonts, ready at once. Nothing is fetched for 'sans' and
 * 'times'. Resolves true when the faces are there, false when they could not be loaded (the family
 * list then falls back to a serif). A face that failed stays failed in the browser, whatever loads
 * are asked later, so failed faces are taken out of doc.fonts again: the next call makes new ones,
 * which fetch the files again.
 * @param {string} name
 * @param {Document} [doc]
 * @returns {Promise<boolean>}
 */
export function loadPaneFont(name, doc = globalThis.document) {
  const FontFaceClass = name === 'latex' && fontFaceClass(doc);
  if (!FontFaceClass) return Promise.resolve(true);
  let load = loads.get(doc);
  if (!load) {
    let faces = [];
    const ready = new Promise((resolve) => {
      faces = latexFontFaces(FontFaceClass);
      for (const { face } of faces) doc.fonts.add(face);
      resolve(Promise.all(faces.filter((f) => f.drawn).map(({ face }) => face.load())));
    })
      .then(() => faces.filter((f) => f.drawn).every(({ face }) => face.status === 'loaded'), () => false)
      .then((ok) => {
        if (!ok) {
          for (const { face } of faces) doc.fonts.delete(face);
          if (loads.get(doc) === load) loads.delete(doc);
        }
        return ok;
      });
    load = { faces, ready };
    loads.set(doc, load);
  }
  return load.ready;
}

/** Whether pane font `name` is ready to draw in `doc` now (see loadPaneFont), without waiting. */
export function paneFontLoaded(name, doc = globalThis.document) {
  if (name !== 'latex' || !fontFaceClass(doc)) return true;
  const load = loads.get(doc);
  return Boolean(load) && load.faces.length > 0 &&
    load.faces.filter((f) => f.drawn).every(({ face }) => face.status === 'loaded');
}
