// Entry point for the whole DOM-free test suite: browser (tests/index.html), Node.js
// (node tests/all.js) or macOS JavaScriptCore (sh tests/run-jsc.sh).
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
import './trace-editor.test.js';
import './align.test.js';
import './preset.test.js';
import './export-dialog.test.js';
import './fc-export.test.js';
import './descriptors.test.js';
import './format.test.js';
import './validate-fuzz.test.js';
import './i18n-lint.test.js';
import './lnb-edge.test.js';
import './trc-edge.test.js';
import './lss-edge.test.js';
import './lnb-writer.test.js';
import './history.test.js';
import './zoom.test.js';
import './segments.test.js';
import './color-picker.test.js';
import './trace-copy.test.js';
import './line-style.test.js';
import './panes.test.js';
import './narrow-panes.test.js';
import './xyzpane.test.js';
import './open-files.test.js';
import './parser-messages.test.js';
import './trace-store.test.js';
import './trace-compute-budget.test.js';
import './pane-font.test.js';
import './measure.test.js';
import './measure-edges.test.js';
import './measure-pairs.test.js';
import './fc-events.test.js';
import './fc-event-ui.test.js';
import './histogram-params.test.js';
import './histicon.test.js';
import './measure-fixes.test.js';
import './eres.test.js';
import './fft.test.js';
import './functions.test.js';
import './fc-model.test.js';
import './lss-defs.test.js';
import './lss-details.test.js';
import './range-decode.test.js';
import './compute-jobs.test.js';
import './compute-worker.test.js';
import './compute-host.test.js';
import './float-trace.test.js';
import './float-plot.test.js';
import './float-render.test.js';
import './float-render-edge.test.js';
import './fc-trace.test.js';
import './measure-table.test.js';
import './measure-slots.test.js';
import './measure-slot-drop.test.js';
import './measure-editor.test.js';
import './fc-storage.test.js';
import './fc-scope.test.js';
import './fc-editor.test.js';
import './fc-cache.test.js';
import './fc-compute.test.js';
import './fc-stream.test.js';
import './eres-detail.test.js';
import './fc-ops-more.test.js';
import './correlate.test.js';
import './thd-f0.test.js';
import './measure-csv.test.js';
import './measure-derived.test.js';
import './measure-suggest.test.js';

const inBrowser = typeof window !== 'undefined';
const lines = [];
const inNode = typeof process !== 'undefined' && !!process.versions?.node;
// jsc has print(); in browsers print() opens the print dialog, so collect lines there instead.
const out = inBrowser ? (s) => lines.push(s) : inNode ? (s) => console.log(s) : (s) => print(s);
const result = await run(out);

if (inBrowser) {
  const pre = document.getElementById('out');
  if (pre) pre.textContent = lines.join('\n');
  document.title = result.fail ? `FAIL (${result.fail})` : `ok (${result.pass})`;
} else if (inNode) {
  process.exitCode = result.fail ? 1 : 0;
} else if (result.fail) {
  throw new Error(`${result.fail} test(s) failed`);
}
