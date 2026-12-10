// Entry point for the whole DOM-free test suite (browser: tests/index.html, macOS: tests/run-jsc.sh).
import { run } from './harness.js';
import './fixtures.test.js';
import './trc.test.js';
import './lnb.test.js';
import './lod.test.js';
import './view.test.js';
import './layout.test.js';
import './colors.test.js';
import './trc-header.test.js';
import './export.test.js';
import './plot3d.test.js';
import './textbox.test.js';
import './annotate.test.js';

const inBrowser = typeof window !== 'undefined';
const lines = [];
const out = inBrowser ? (s) => lines.push(s) : (s) => print(s); // print = jsc shell output
const result = await run(out);

if (inBrowser) {
  const pre = document.getElementById('out');
  if (pre) pre.textContent = lines.join('\n');
  document.title = result.fail ? `FAIL (${result.fail})` : `ok (${result.pass})`;
} else if (result.fail) {
  throw new Error(`${result.fail} test(s) failed`);
}
