import { test, assert } from './harness.js';
import {
  I18N, deserialize, fontLoadWatcher, isSafeTex, layoutLines, makeTextBox, parseMath, serialize, shouldIgnoreGlobalKey,
} from '../js/textbox.js';

const text = value => ({ type: 'text', value });
const inline = value => ({ type: 'inline', value });
const display = value => ({ type: 'display', value });
const measure = (_type, value) => 10 * Array.from(value).length;
const wrap = (source, width) => layoutLines(parseMath(source), width, measure);
const visible = lines => lines.map(line => line.runs.map(({ type, value }) => {
  if (type === 'text') return value;
  const delimiter = type === 'inline' ? '$' : '$$';
  return `${delimiter}${value}${delimiter}`;
}).join(''));

function assertError(fn, ErrorType) {
  assert.throws(() => {
    try {
      fn();
    } catch (error) {
      assert.ok(error instanceof ErrorType);
      throw new Error('expected error type');
    }
  }, /^expected error type$/);
}

test('textbox: imports in a DOM-free runner and translates every module label', () => {
  const keys = ['textbox.mathError', 'textbox.placeholder'];
  assert.deepEqual(Object.keys(I18N.en).sort(), keys);
  assert.deepEqual(Object.keys(I18N.ko).sort(), keys);
  for (const key of keys) assert.ok(I18N.en[key] && I18N.ko[key]);
});

test('textbox: parses plain text and both formula types', () => {
  assert.deepEqual(parseMath(''), []);
  assert.deepEqual(parseMath('plain'), [text('plain')]);
  assert.deepEqual(parseMath('a $x^2$ b'), [text('a '), inline('x^2'), text(' b')]);
  assert.deepEqual(parseMath('$$\\int_0^1 f$$'), [display('\\int_0^1 f')]);
  assert.deepEqual(parseMath('$$a$$ and $b$'), [display('a'), text(' and '), inline('b')]);
  assert.deepEqual(parseMath('전류 $i_a$ 파형'), [text('전류 '), inline('i_a'), text(' 파형')]);
  assert.deepEqual(parseMath('multi\nline $y$'), [text('multi\nline '), inline('y')]);
});

test('textbox: keeps currency and unmatched or empty delimiters as text', () => {
  for (const source of ['cost $5 and $10', 'a $ x$', 'x $$y', '$$$$', 'a $x\ny$ b']) {
    assert.deepEqual(parseMath(source), [text(source)], source);
  }
  assert.deepEqual(parseMath('$$$$ then $x$'), [text('$$$$ then '), inline('x')]);
  assert.deepEqual(parseMath('$x$2+y$'), [inline('x$2+y')]);
});

test('textbox: handles escaped dollars and preserves other backslashes', () => {
  assert.deepEqual(parseMath('\\$x$'), [text('$x$')]);
  assert.deepEqual(parseMath('$\\$5$'), [inline('\\$5')]);
  assert.deepEqual(parseMath(String.raw`a\b \$1 and \$2`), [text(String.raw`a\b $1 and $2`)]);
  assert.deepEqual(parseMath(String.raw`$$a\$$b$$`), [display(String.raw`a\$$b`)]);
});

test('textbox: wraps text and splits only between code points', () => {
  assert.deepEqual(visible(wrap('ab cd', 30)), ['ab', 'cd']);
  const unwrapped = wrap('ab cd', 0);
  assert.deepEqual(visible(unwrapped), ['ab cd']);
  assert.equal(unwrapped[0].width, 50);
  assert.deepEqual(visible(wrap('가나다 라마', 40)), ['가나다', '라마']);
  assert.deepEqual(visible(wrap('가나다라마바', 30)), ['가나다', '라마바']);
  assert.deepEqual(visible(wrap('a𠀀b', 5)), ['a', '𠀀', 'b']);
});

test('textbox: measures the entire candidate text run and trims line edges', () => {
  const shapedWidth = (type, value) => value === 'ab  cd' ? 44 : measure(type, value);
  const lines = layoutLines(parseMath('  ab  cd   \n  ef  '), 45, shapedWidth);
  assert.deepEqual(visible(lines), ['ab  cd', 'ef']);
  assert.deepEqual(lines[0], { runs: [{ ...text('ab  cd'), x: 0, width: 44 }], width: 44, display: false });
});

test('textbox: keeps inline formulas intact and places runs after measured widths', () => {
  assert.deepEqual(wrap('x $a+b$ y', 0), [{
    runs: [
      { ...text('x '), x: 0, width: 20 },
      { ...inline('a+b'), x: 20, width: 30 },
      { ...text(' y'), x: 50, width: 20 },
    ],
    width: 70,
    display: false,
  }]);
  assert.deepEqual(visible(wrap('aaa $bbbbbb$', 50)), ['aaa', '$bbbbbb$']);
  assert.deepEqual(visible(wrap('ab $c$ de', 50)), ['ab $c$', 'de']);
});

test('textbox: keeps empty lines including the final line after a newline', () => {
  assert.deepEqual(visible(wrap('a\n\nb', 0)), ['a', '', 'b']);
  assert.deepEqual(visible(wrap('a\n', 0)), ['a', '']);
  assert.deepEqual(visible(wrap('a\n  ', 0)), ['a', '']);
});

test('textbox: centers display formulas on their own lines and absorbs one newline', () => {
  const embedded = wrap('see $$E=mc^2$$ here', 100);
  assert.deepEqual(visible(embedded), ['see', '$$E=mc^2$$', 'here']);
  assert.deepEqual(embedded[1], { runs: [{ ...display('E=mc^2'), x: 20, width: 60 }], width: 60, display: true });
  const standalone = wrap('$$abc$$', 100);
  assert.deepEqual(visible(standalone), ['$$abc$$']);
  assert.equal(standalone[0].runs[0].x, 35);
  const naturalWidth = wrap('text\n$$f$$\nmore', 0);
  assert.deepEqual(visible(naturalWidth), ['text', '$$f$$', 'more']);
  assert.equal(naturalWidth[1].runs[0].x, 15);
  assert.deepEqual(visible(wrap('a $$b$$ c', 0)), ['a', '$$b$$', 'c']);
  assert.deepEqual(visible(wrap('$$x$$\n\ny', 0)), ['$$x$$', '', 'y']);
  assert.deepEqual(visible(wrap('   $$x$$   \n   ', 0)), ['$$x$$']);
});

test('textbox: fills defaults and validates values and bounds', () => {
  const fields = { id: 'a', x: 1, y: 2 };
  assert.deepEqual(makeTextBox(fields), {
    id: 'a', text: '', x: 1, y: 2, width: 0, fontSize: 14,
    fontFamily: '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Helvetica Neue", Arial, sans-serif',
    color: '#212121', background: '#FFFFFF', border: '#212121', padding: 4,
  });
  assertError(() => makeTextBox({ ...fields, id: '' }), TypeError);
  assertError(() => makeTextBox({ ...fields, color: 'red' }), TypeError);
  assertError(() => makeTextBox({ ...fields, fontSize: 200 }), RangeError);
  assertError(() => makeTextBox({ ...fields, width: -1 }), RangeError);
  assertError(() => makeTextBox({ ...fields, padding: -1 }), RangeError);
  assertError(() => makeTextBox({ ...fields, x: NaN }), RangeError);
  assertError(() => makeTextBox({ ...fields, y: '2' }), TypeError);
  assertError(() => makeTextBox({ ...fields, text: null }), TypeError);
  assertError(() => makeTextBox({ ...fields, fontFamily: ' ' }), TypeError);
  const unframed = makeTextBox({ ...fields, background: 'transparent', border: 'none', fontSize: 6 });
  assert.equal(unframed.background, 'transparent');
  assert.equal(unframed.border, 'none');
  assert.equal(unframed.fontSize, 6);
});

test('textbox: preserves source in JSON and checks the schema', () => {
  const box = makeTextBox({ id: 'a', x: 12.5, y: -4, text: '전류 $i_a$\n$$y$$\n비용 \\$10', color: '#02468a' });
  const record = serialize(box);
  assert.equal(record.schema, 'oahu.textbox/1');
  assert.deepEqual(deserialize(JSON.parse(JSON.stringify(record))), box);
  assert.throws(() => deserialize({ ...record, schema: 'oahu.textbox/2' }), /schema/);
  assert.throws(() => deserialize(box), /schema/);
  const fields = { id: 'b', x: 5, y: 6 };
  assert.deepEqual(deserialize({ ...fields, schema: 'oahu.textbox/1', extra: true }), makeTextBox(fields));
});

test('textbox: ignores composition and native form controls in global shortcuts', () => {
  assert.equal(shouldIgnoreGlobalKey({ key: 'Delete', target: { tagName: 'DIV' } }), false);
  assert.equal(shouldIgnoreGlobalKey({ key: 'Delete', isComposing: true, target: { tagName: 'DIV' } }), true);
  assert.equal(shouldIgnoreGlobalKey({ keyCode: 229 }), true);
  assert.equal(shouldIgnoreGlobalKey({ key: 'Process' }), true);
  for (const tagName of ['TEXTAREA', 'INPUT', 'SELECT']) {
    assert.equal(shouldIgnoreGlobalKey({ target: { tagName } }), true);
  }
  assert.equal(shouldIgnoreGlobalKey({ target: { tagName: 'DIV', isContentEditable: true } }), true);
  assert.equal(shouldIgnoreGlobalKey({ key: 'z', ctrlKey: true, target: { tagName: 'CANVAS' } }), false);
  assert.equal(shouldIgnoreGlobalKey({}), false);
});

test('textbox: TeX that could fetch a URL or style the page is refused before typesetting', () => {
  for (const tex of ['i_{\\alpha}', 'v_{a}', '\\frac{1}{2}', '\\text{한글}', '\\displaystyle\\sum_k', '\\scriptstyle x',
    '\\colon', '\\textstyle a', '\\def\\x{a}\\x']) {
    assert.equal(isSafeTex(tex), true, tex);
  }
  for (const tex of [
    '\\mmlToken{mi}[style=background-image:url(http://127.0.0.1:1/a.png)]{V}',
    'x\\mmlToken{mglyph}[src=http://127.0.0.1:1/b.png,width=10,height=10]{}',
    '\\text{$\\mmlToken{mi}[id=screen-message]{q}$}', '\\def\\m{\\mmlToken}\\m{mi}[class=c]{x}',
    '\\href{http://x}{a}', '\\style{color:red}{a}', '\\class{c}{a}', '\\cssId{i}{a}', '\\unicode{x41}',
    '\\require{html}', '\\bbox[background:url(x)]{a}', '\\color{red}{a}', '\\data{a=b}{x}',
  ]) {
    assert.equal(isSafeTex(tex), false, tex);
  }
  assert.equal(isSafeTex(null), false);
});

test('textbox: fontLoadWatcher redraws once when the fonts loading now are ready (Safari: no loadingdone)', async () => {
  let release;
  const fonts = { status: 'loaded', ready: Promise.resolve() };
  let calls = 0;
  const check = fontLoadWatcher(fonts, () => { calls++; });
  check();
  await null;
  assert.equal(calls, 0, 'nothing loading: no redraw');
  fonts.status = 'loading';
  fonts.ready = new Promise((resolve) => { release = resolve; });
  check();
  check(); // one wait at a time
  await null;
  assert.equal(calls, 0, 'still loading');
  fonts.status = 'loaded';
  release();
  for (let i = 0; i < 3; i++) await null;
  assert.equal(calls, 1);
  // A rejected ready (should not happen) still ends the wait.
  fonts.status = 'loading';
  fonts.ready = Promise.reject(new Error('x'));
  check();
  for (let i = 0; i < 4; i++) await null;
  assert.equal(calls, 2);
  fontLoadWatcher(undefined, () => { calls++; })();
  assert.equal(calls, 2, 'no FontFaceSet: nothing');
});
