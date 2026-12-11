import { test, assert } from './harness.js';
import {
  PANE_FONTS, DEFAULT_PANE_FONT, LATEX_FAMILY, isPaneFont, paneFontFamily, latexFontFaces, loadPaneFont, paneFontLoaded,
} from '../js/pane-font.js';

const LATIN_SERIF = ['"Times New Roman"', 'Times', '"Liberation Serif"', 'Tinos'];
const KOREAN_SERIF = ['AppleMyungjo', 'Batang', '"바탕"', '"Noto Serif CJK KR"', '"Noto Serif KR"'];
const families = (stack) => stack.split(',').map((f) => f.trim());

/**
 * A document with stand-ins for FontFace and FontFaceSet that behave as browsers do: load() of a
 * face fetches its file once (net.up, or net.up(face), decides how that ends; net.fetches lists the
 * fetched faces as weight + style), and a face that failed stays 'error' (later load() calls reject
 * at once, nothing is fetched again). net.throws: the FontFace constructor throws (a bad src).
 */
function fakeDoc(net = { up: true }) {
  net.fetches ??= [];
  class FakeFace {
    constructor(family, source, descriptors) {
      if (net.throws) throw new SyntaxError('bad source');
      Object.assign(this, { family, source, descriptors, status: 'unloaded' });
    }
    load() {
      if (this.status === 'error') return Promise.reject(new Error('NetworkError'));
      if (this.status === 'loaded') return Promise.resolve(this);
      net.fetches.push(`${this.descriptors.weight} ${this.descriptors.style}`);
      this.status = 'loading';
      const up = typeof net.up === 'function' ? net.up(this) : net.up;
      return Promise.resolve().then(() => {
        this.status = up ? 'loaded' : 'error';
        if (!up) throw new Error('NetworkError');
        return this;
      });
    }
  }
  const set = new Set();
  return {
    net,
    set,
    defaultView: { FontFace: FakeFace },
    fonts: { add: (face) => { set.add(face); return set; }, delete: (face) => set.delete(face) },
  };
}

test('pane font: three choices, Times New Roman by default; other values are not pane fonts', () => {
  assert.deepEqual([...PANE_FONTS], ['sans', 'latex', 'times']);
  assert.equal(DEFAULT_PANE_FONT, 'times');
  for (const name of PANE_FONTS) assert.ok(isPaneFont(name), name);
  for (const v of ['', 'Sans', 'serif', 'tex', null, undefined, 0, {}, ['sans'], 'constructor', '__proto__']) {
    assert.equal(isPaneFont(v), false, String(v));
  }
  assert.ok(Object.isFrozen(PANE_FONTS));
});

test('pane font: sans is the panes\' Pretendard stack of before, with the Korean sans fallbacks', () => {
  assert.equal(paneFontFamily('sans'),
    '"Pretendard Variable", "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif');
  // An unknown name (an older or damaged file) draws in the default.
  for (const v of ['comic', undefined, null, 42]) assert.equal(paneFontFamily(v), paneFontFamily('times'));
});

test('pane font: latex is the vendored New Computer Modern, then the Times list, a Korean serif, serif', () => {
  const list = families(paneFontFamily('latex'));
  assert.equal(list[0], `"${LATEX_FAMILY}"`);
  // Latin text the face lacks (or all of it while the files cannot be fetched) in a Latin serif,
  // not in the Korean serif's Latin letters.
  assert.deepEqual(list.slice(1, 5), LATIN_SERIF);
  assert.deepEqual(list.slice(5, 5 + KOREAN_SERIF.length), KOREAN_SERIF);
  assert.equal(list.at(-1), 'serif');
  // Its own name, so a New Computer Modern installed on the system is never used instead.
  assert.ok(!/^(New Computer Modern|NewCM|WebCM|CMU)/i.test(LATEX_FAMILY));
});

test('pane font: times is Times New Roman with its metric twins, then a Korean serif, then serif', () => {
  const list = families(paneFontFamily('times'));
  assert.deepEqual(list.slice(0, 4), LATIN_SERIF);
  assert.deepEqual(list.slice(4, 4 + KOREAN_SERIF.length), KOREAN_SERIF);
  assert.equal(list.at(-1), 'serif');
  // No sans face anywhere in the serif stacks (Hangul must not fall back to a gothic).
  for (const name of ['latex', 'times']) assert.ok(!/sans|Gothic|Pretendard/i.test(paneFontFamily(name)), name);
});

test('pane font: the three New Computer Modern faces, display block', () => {
  const made = [];
  class Face { constructor(...args) { made.push(args); } }
  const faces = latexFontFaces(Face, { 'newcm-regular.woff2': 'R.woff2', 'newcm-italic.woff2': 'I.woff2', 'newcm-bold.woff2': 'B.woff2' });
  assert.deepEqual(made, [
    [LATEX_FAMILY, 'url("R.woff2") format("woff2")', { weight: '400', style: 'normal', display: 'block' }],
    [LATEX_FAMILY, 'url("I.woff2") format("woff2")', { weight: '400', style: 'italic', display: 'block' }],
    [LATEX_FAMILY, 'url("B.woff2") format("woff2")', { weight: '700', style: 'normal', display: 'block' }],
  ]);
  // The regular text and the bold zero-level names (600 picks the 700 face); italic only on demand.
  assert.deepEqual(faces.map((f) => f.drawn), [true, false, true]);
  assert.ok(faces.every((f) => f.face instanceof Face));
});

test('pane font: sans and times load nothing; latex adds its faces once and loads the drawn ones', async () => {
  const doc = fakeDoc();
  assert.equal(await loadPaneFont('sans', doc), true);
  assert.equal(await loadPaneFont('times', doc), true);
  assert.equal(await loadPaneFont('nonsense', doc), true);
  assert.equal(doc.set.size, 0);
  assert.equal(doc.net.fetches.length, 0);

  const first = loadPaneFont('latex', doc);
  const again = loadPaneFont('latex', doc);
  assert.equal(first, again, 'one load per document');
  assert.equal(await first, true);
  assert.equal(doc.set.size, 3);
  assert.ok([...doc.set].every((face) => face.family === LATEX_FAMILY));
  assert.deepEqual(doc.net.fetches, ['400 normal', '700 normal']);
  assert.equal(await loadPaneFont('latex', doc), true);
  assert.equal(doc.set.size, 3);
  assert.equal(doc.net.fetches.length, 2, 'loaded faces are not asked for again');
});

test('pane font: a failed load resolves false and the next call fetches the files again', async () => {
  const doc = fakeDoc({ up: false });
  assert.equal(await loadPaneFont('latex', doc), false);
  assert.equal(doc.net.fetches.length, 2);
  // The failed faces are out of the document: they stay 'error' and would never load again.
  assert.equal(doc.set.size, 0);
  assert.equal(paneFontLoaded('latex', doc), false);
  doc.net.up = true; // the network is back
  assert.equal(await loadPaneFont('latex', doc), true);
  assert.equal(doc.net.fetches.length, 4, 'new faces, new fetches');
  assert.equal(doc.set.size, 3);
  assert.ok([...doc.set].every((face) => face.status !== 'error'));
  assert.equal(paneFontLoaded('latex', doc), true);

  // One drawn face failing is a failed load too: all three faces go.
  const half = fakeDoc({ up: (face) => face.descriptors.weight !== '700' });
  assert.equal(await loadPaneFont('latex', half), false);
  assert.equal(half.set.size, 0);
  assert.equal(paneFontLoaded('latex', half), false);
  // A FontFace that cannot be made: false, not an exception, and nothing left in the document.
  const throwing = fakeDoc({ up: true, throws: true });
  assert.equal(await loadPaneFont('latex', throwing), false);
  assert.equal(throwing.set.size, 0);
  throwing.net.throws = false;
  assert.equal(await loadPaneFont('latex', throwing), true, 'tried again');
});

test('pane font: ready at once for sans and times; latex once its drawn faces are loaded', async () => {
  const doc = fakeDoc();
  assert.equal(paneFontLoaded('sans', doc), true);
  assert.equal(paneFontLoaded('times', doc), true);
  assert.equal(paneFontLoaded('latex', doc), false);
  const loading = loadPaneFont('latex', doc);
  assert.equal(paneFontLoaded('latex', doc), false, 'not while loading');
  await loading;
  assert.equal(paneFontLoaded('latex', doc), true);
  // Without a document (Node.js, JavaScriptCore) or FontFace: nothing to wait for.
  assert.equal(paneFontLoaded('latex', null), true);
  assert.equal(await loadPaneFont('latex', null), true);
  const old = { fonts: { add() {}, delete() {} }, defaultView: {} };
  assert.equal(paneFontLoaded('latex', old), true);
  assert.equal(await loadPaneFont('latex', old), true);
});
