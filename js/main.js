// Oahu entry point: opens files, keeps the app state in one store and renders it: the tabs (the
// Scope tab's view is js/scope.js; the Traces table and the original screen image are drawn here),
// the Open and Save menus, LNB sessions and display presets, banners and notes.

import { fromFile, openLnb, readEntry, readText, parseLss, parseXPortRecord, filetimeToDate } from './lnb.js';
import { readTrcHeader } from './trc.js';
import { createStore } from './state.js';
import { t, getLanguage, setLanguage, hasStoredLanguage, applyI18n, dictionaries } from './i18n.js';
import { I18N as ANNOTATE_I18N } from './annotate-layer.js';
import {
  I18N as EXPORT_I18N, openExportDialog, downloadBlob, canvasBlob, exportTraceList, fcExportEntries, exportDialogStatus, closeExportDialog,
  exportWindows,
} from './export-dialog.js';
import { I18N as XY_I18N } from './xyview.js';
import { I18N as XYZ_I18N } from './xyzpane.js';
import { I18N as PLOT3D_I18N } from './plot3d.js';
import { I18N as DESCRIPTORS_I18N } from './descriptors.js';
import { I18N as FC_I18N } from './fc-model.js';
import { FC_EDITOR_OPS, I18N as FC_EDITOR_I18N } from './fc-editor.js';
import { I18N as ERES_DETAIL_I18N, eresDetail } from './eres-detail.js';
import { I18N as TEXTBOX_I18N } from './textbox.js';
import {
  I18N as PRESET_I18N, presetFromState, applyPreset, validatePreset, saveLastPreset, loadLastPreset, presetApplies,
  sessionFromState, applySession, prepareSessionFcs, validateSession, sessionMatchesFile, sessionMatchMessage,
  fileFingerprint, presetFileName, sessionFileName, imageFileName, downloadJson, readJsonFile, issueMessage,
} from './preset.js';
import { createScopeView, screenColors } from './scope.js';
import { openDisplayEditor } from './trace-editor.js';
import { PANE_FONT_NAMES, DEFAULT_PANE_FONT, GRID_DOTS_RANGE } from './display-options.js';
import { createAnnotations, labelTracesKept, mergeSessionAnnotations, shortcutTool } from './annotate.js';
import { createMenus, isMenuOpen } from './menu.js';
import { I18N as HELP_I18N, bindHelpDialog } from './help-dialog.js';
import { LAYOUT_PRESETS, parsePreset, layoutChoice } from './layout.js';
import { unitMoved } from './zoom.js';
import { TraceStore } from './trace-store.js';
import { withUnit, decimalBytes } from './format.js';
import { APP_VERSION } from './version.js';
import { chooseFiles, skippedReason, uniqueTraceNames } from './open-files.js';
import { I18N as PARSER_I18N, parserMessage, issueVars, undrawableWarning } from './parser-messages.js';
import { I18N as LSS_I18N, channelDefs } from './lss-defs.js';
import { I18N as LSS_DETAILS_I18N, savedTraceDefinitions, savedMathDefinition } from './lss-details.js';
import { I18N as MEASURE_I18N } from './measure-table.js';
import { I18N as MEASURE_EDITOR_I18N } from './measure-editor.js';
import { I18N as MEASURE_CORE_I18N } from './measure.js';
import { I18N as PAIRS_I18N } from './measure-pairs.js';
import { I18N as HISTOGRAM_I18N } from './histogram-params.js';
import { I18N as MEASURE_PARAMS_I18N } from './measure-params.js';
import { I18N as MEASURE_SETTINGS_I18N } from './measure-settings.js';
import { I18N as FC_EVENTS_I18N } from './fc-events.js';

const $ = (id) => document.getElementById(id);

/**
 * Per-trace UI state, aligned by index with doc.traces.
 * @typedef {Object} TraceState
 * @property {'loading'|'ready'|'error'} status
 * @property {Object|null} info      Header values of the trace (see summarize), no samples.
 * @property {string|null} error
 * @property {{code:string, vars:Object}} [issue]  of the error, for its translation (parser-messages.js)
 * @property {boolean} expanded
 */

const GPU = hasWebGL2();

// Feature modules ship their own strings (annotate.*, export.*, descriptors.*, trace.on/off...);
// serve them through the app's t().
for (const table of [
  ANNOTATE_I18N, EXPORT_I18N, XY_I18N, XYZ_I18N, PLOT3D_I18N, PRESET_I18N, DESCRIPTORS_I18N, PARSER_I18N, TEXTBOX_I18N,
  HELP_I18N,
  LSS_I18N, LSS_DETAILS_I18N,
  MEASURE_I18N, MEASURE_EDITOR_I18N, MEASURE_CORE_I18N,
  FC_I18N, FC_EDITOR_I18N, ERES_DETAIL_I18N,
  PAIRS_I18N, HISTOGRAM_I18N,
  MEASURE_PARAMS_I18N, MEASURE_SETTINGS_I18N, FC_EVENTS_I18N,
]) {
  for (const lang of Object.keys(table)) Object.assign(dictionaries[lang] ??= {}, table[lang]);
}

// The last display preset (Save or Open ▸ Display preset) applies again on the next visit: its
// language now, unless a language was chosen on this computer (i18n.js keeps the latest choice,
// which is never older than the preset), and its look when a notebook opens (applyLastPreset).
{
  const language = loadLastPreset()?.language;
  if (language && !hasStoredLanguage()) setLanguage(language);
}

const store = createStore({
  lang: getLanguage(),
  gpu: GPU,
  opening: null,  // names of the files being opened
  file: null,     // {names, size} of the open file(s)
  kind: null,     // 'lnb' | 'trc'
  doc: null,      // LnbDocument; loose .trc files are shown as one (see readTraceFiles)
  setup: null,    // LssSetup | null
  record: null,   // XPortRecord | null
  notes: [],      // document warnings as {key, vars, dismissible?, issue?} (issue: parser-messages.js)
  traces: [],     // TraceState[]
  blob: null,     // the opened file (or the joined .trc files), read by the scope view
  reading: null,  // {done, total} while Save ▸ Data reads the traces without a scope view
  tab: GPU ? 'scope' : 'traces',  // 'scope' | 'traces' | 'screen'
  screen: { status: 'idle', url: null, error: null },
  errors: [],     // dismissible banners as {id, key, vars, issue?} or {id, text: (t) => string, details?, from?}
});

// ---------------------------------------------------------------------------------------------
// Opening files

const XPCF_MAGIC = [0x34, 0x43, 0xf7, 0x4c, 0xae, 0x04, 0xd8, 0xe3, 0x8e, 0x6f, 0xb8, 0x21, 0xa0, 0xbe, 0xd3, 0x90];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // "PK\3\4": legacy LabNotebook archives were ZIP files
const isTrcName = (name) => /\.trc$/i.test(name);

/** An error whose message is a translation key (shown with {name} = the file name). */
function userError(key) {
  const e = new Error(key);
  e.key = key;
  return e;
}

function startsWith(bytes, magic) {
  return bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);
}

/** 'lnb' | 'zip' | 'trc' | 'unknown', from the first bytes and the file name. */
function sniff(head, filename) {
  if (startsWith(head, XPCF_MAGIC)) return 'lnb';
  if (startsWith(head, ZIP_MAGIC)) return 'zip';
  // A .trc starts with an optional "#N<digits>" block header (at most 17 bytes) and then WAVEDESC.
  if (isTrcName(filename) || String.fromCharCode(...head).includes('WAVEDESC')) return 'trc';
  return 'unknown';
}

/**
 * The XML directory is the last thing in an .lnb, so an interrupted copy loses it first.
 * Checking the header here lets the UI say "truncated" instead of showing a parser message.
 */
function isTruncated(head, size) {
  if (head.length < 80) return true;
  const dv = new DataView(head.buffer, head.byteOffset, 80);
  const u64 = (pos) => dv.getUint32(pos, true) + dv.getUint32(pos + 4, true) * 2 ** 32;
  return u64(0x28) + u64(0x30) > size; // directory offset + directory length
}

const traceName = (entry) => entry.filename.replace(/\.trc$/i, '');

/** The open file(s) as one label: the file name, or "3 waveform files (.trc)". */
const filesLabel = (names) => (names.length === 1 ? names[0] : t('nb.traceFiles', { count: names.length }));

/** Read and parse an optional text entry; a failure becomes a document note, not an error. */
async function readOptional(doc, entry, parse, noteKey, notes) {
  if (!entry) return null;
  try {
    return parse(await readText(doc, entry));
  } catch (e) {
    notes.push({ key: noteKey, vars: { detail: messageOf(e) }, issue: e?.issue });
    return null;
  }
}

/** Everything the store needs about newly opened files. Throws userError for known problems. */
async function readDocument(files) {
  if (files.length > 1) return readTraceFiles(files);
  const [file] = files;
  if (file.size === 0) throw userError('error.empty');
  const source = fromFile(file);
  const head = await source.read(0, Math.min(file.size, 80));
  const kind = sniff(head, file.name);
  if (kind === 'zip') throw userError('error.zip');
  if (kind === 'unknown') throw userError('error.notLnb');
  if (kind === 'trc') return readTraceFiles(files);

  if (isTruncated(head, file.size)) throw userError('error.truncated');
  const doc = await openLnb(source);
  const notes = doc.warnings.map((text, i) => ({ key: 'note.raw', vars: { text }, issue: doc.issues?.[i] }));
  const unique = uniqueTraceNames(doc.traces); // names are the traces' keys everywhere
  doc.traces = unique.traces;
  if (unique.renamed.length) notes.push(renamedNote(unique.renamed));
  const setup = await readOptional(doc, doc.setup, parseLss, 'note.setupFailed', notes);
  const record = await readOptional(doc, doc.record, parseXPortRecord, 'note.recordFailed', notes);
  // The trace headers are read right after the table is shown (see readTraceInfos).
  const traces = doc.traces.map(() => ({ status: 'loading', info: null, error: null, expanded: false }));
  return { file: { names: [file.name], size: file.size }, kind: 'lnb', blob: file, doc, setup, record, notes, traces };
}

// Loose .trc files have no Setup.lss to name or order them; order them like trace names
// ("C2" before "C10"). Unlike lnb.js, other names (e.g. "TP01") sort among the letters.
const byTraceName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

/**
 * Loose .trc files shown as a notebook of traces. The files are joined into one Blob (browsers
 * reference the files instead of copying them), so each trace is an entry of one ByteSource,
 * like the traces of an .lnb. The headers are read before the table is shown, so a file that is
 * not a waveform at all fails with a banner.
 */
async function readTraceFiles(files) {
  const sorted = [...files].sort((a, b) => byTraceName(a.name, b.name));
  let offset = 0;
  // Files of the same name (e.g. C1.trc from two folders) become "C1", "C1 (2)": names are the
  // traces' keys everywhere (scope, sessions, export).
  const unique = uniqueTraceNames(sorted.map((f, index) => {
    const entry = { index, filename: f.name, type: 2, attributes: 0, offset, size: f.size, lastWriteTime: '' };
    offset += f.size;
    return entry;
  }));
  const entries = unique.traces;
  const blob = new Blob(sorted);
  const doc = {
    source: fromFile(blob), header: null, entries, traces: entries,
    setup: null, screenDump: null, record: null, warnings: [],
  };
  const results = await Promise.allSettled(entries.map((entry) => readTraceInfo(doc, entry)));
  if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
  const expanded = files.length === 1; // a single waveform is exactly what the user asked to see
  const traces = results.map((r) => (r.status === 'fulfilled'
    ? { status: 'ready', info: r.value, error: null, expanded }
    : { status: 'error', info: null, error: messageOf(r.reason), issue: r.reason?.issue, expanded }));
  const file = { names: sorted.map((f) => f.name), size: offset };
  const notes = unique.renamed.length ? [renamedNote(unique.renamed)] : [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') notes.push(...traceNotes(traceName(entries[i]), r.value));
  });
  return { file, kind: 'trc', blob, doc, setup: null, record: null, notes, traces };
}

let openSeq = 0; // only the most recent open may update the store

/** Open `files`; `onOpened` runs once they are shown (not when they cannot be opened). */
async function openFile(files, onOpened) {
  const seq = ++openSeq;
  const names = files.map((f) => f.name);
  store.set({ opening: names, errors: [] });
  try {
    const opened = await readDocument(files);
    if (seq !== openSeq) return;
    closeExportDialog(); // it exports the notebook it was opened for
    releaseScreen();
    disposeScope();
    disposeDataStore();
    const tab = store.get().gpu ? 'scope' : 'traces';
    store.set({ ...opened, opening: null, tab, screen: { status: 'idle', url: null, error: null } });
    onOpened?.();
    const pending = opened.traces.flatMap((tr, i) => (tr.status === 'loading' ? [i] : []));
    readTraceInfos(opened.doc, pending);
  } catch (e) {
    if (seq !== openSeq) return;
    store.set({ opening: null });
    showError(e.key || 'error.readFailed', { name: names.join(', '), detail: messageOf(e) }, e?.issue);
  }
}

/**
 * Several .trc files open together; of other files only one opens: a notebook first (open-files.js
 * chooseFiles). When files were left out, a banner says so once the chosen ones are open.
 * Unsaved work (annotations, edits) is asked about first (confirmDiscard). Resolves true once the
 * opening has started (earlier banners are cleared then), false when nothing is opened (cancelled).
 */
async function openFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return false;
  // The export dialog belongs to the notebook on screen: it closes when another one has been read
  // (openFile; a file that cannot be opened leaves both), and nothing opens while it writes a file
  // (its progress is shown, and it has Cancel).
  if (exportDialogStatus() === 'busy') return false;
  if (!(await confirmDiscard()) || exportDialogStatus() === 'busy') return false;
  const chosen = chooseFiles(files);
  const name = chosen.map((f) => f.name).join(', ');
  const why = skippedReason(files, chosen);
  openFile(chosen, why ? () => showError(why === 'other' ? 'error.otherFiles' : 'error.oneFile', { name }) : null);
  return true;
}

function messageOf(e) {
  return (e && e.message) || String(e);
}

/** Note: traces were renamed because others have their names (uniqueTraceNames). */
const renamedNote = (names) => ({ key: 'note.renamed', vars: { names: names.join(', ') } });

/** Note: some segments of trace `name` start at HORIZ_OFFSET (no valid trigger time). */
const fallbackNote = (name) => ({ key: 'note.triggerFallback', vars: { name } });

/**
 * Notes about trace `name` from its header (`info`, summarize): its segments' times are a guess
 * (triggerFallback), or it has no finite start time or vertical offset, so the Scope tab cannot
 * draw it (trc.js trc.badStart, trc.badOffset; otherwise only the Traces tab would say why).
 */
function traceNotes(name, info) {
  const notes = info.triggerFallback ? [fallbackNote(name)] : [];
  const bad = undrawableWarning(info);
  if (bad) notes.push({ key: 'note.undrawable', vars: { name, detail: bad.text }, issue: bad.issue });
  return notes;
}

// ---------------------------------------------------------------------------------------------
// Trace headers. Only the first bytes of each trace are read (the descriptor and the blocks
// before the samples), so a trace of any size costs a few kB; the plotting phase reads the
// samples of the traces it shows.

const HEAD_BYTES = 64 * 1024; // covers the block header, WAVEDESC and the user text of most traces

/** The header values of one trace, read from its first bytes. */
async function readTraceInfo(doc, entry) {
  return summarize(await readTraceHeader(doc, entry));
}

/** The parsed header of one trace (parseTrcHeader), read from its first bytes. */
async function readTraceHeader(doc, entry) {
  // A damaged directory can claim more bytes than the file holds: check against what is there.
  const available = Math.max(0, Math.min(entry.size, doc.source.size - entry.offset));
  const read = (length) => doc.source.read(entry.offset, Math.min(length, available));
  // More is read when the user text or the sequence's trigger times are longer.
  return readTrcHeader(read, available, { name: traceName(entry) }, HEAD_BYTES);
}

/** The header values the table and the detail view show. */
function summarize(trace) {
  return {
    template: trace.template,
    count: trace.count,
    segmentCount: trace.segmentCount,
    gain: trace.gain,
    offset: trace.offset,
    dt: trace.dt,
    t0: trace.t0,
    vUnit: trace.vUnit,
    hUnit: trace.hUnit,
    header: trace.header,
    warnings: trace.warnings,
    issues: trace.issues,
    triggerFallback: trace.triggerFallback,
  };
}

function updateTraces(indices, patch) {
  store.set((s) => ({ traces: s.traces.map((tr, i) => (indices.includes(i) ? { ...tr, ...patch } : tr)) }));
}

/** Read the headers of the given traces one after another; each row fills in when its read ends. */
async function readTraceInfos(doc, indices) {
  for (const i of indices) {
    if (store.get().doc !== doc) return; // another file was opened meanwhile
    let patch;
    try {
      patch = { status: 'ready', info: await readTraceInfo(doc, doc.traces[i]), error: null };
    } catch (e) {
      patch = { status: 'error', info: null, error: messageOf(e), issue: e?.issue };
    }
    if (store.get().doc !== doc) continue;
    updateTraces([i], patch);
    // Shown on every tab (once per trace: a failed read can be tried again, see toggleRow).
    if (patch.info) {
      const add = traceNotes(traceName(doc.traces[i]), patch.info);
      store.set((s) => {
        const fresh = add.filter((a) => !s.notes.some((n) => n.key === a.key && n.vars?.name === a.vars.name));
        return fresh.length ? { notes: [...s.notes, ...fresh] } : {};
      });
    }
  }
}

/** Expanding a row whose header could not be read tries again (the file may have been busy). */
function toggleRow(i) {
  const { doc, traces } = store.get();
  const expanded = !traces[i].expanded;
  const retry = expanded && traces[i].status === 'error';
  updateTraces([i], retry ? { expanded, status: 'loading', error: null } : { expanded });
  if (retry) readTraceInfos(doc, [i]);
}

// ---------------------------------------------------------------------------------------------
// Original screen (ScreenDump.png), read when its tab is first shown

async function loadScreen() {
  const { doc, screen } = store.get();
  if (!doc.screenDump || screen.status !== 'idle') return;
  store.set({ screen: { status: 'loading', url: null, error: null } });
  try {
    const bytes = await readEntry(doc, doc.screenDump);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    if (store.get().doc !== doc) {
      URL.revokeObjectURL(url);
      return;
    }
    store.set({ screen: { status: 'ready', url, error: null } });
  } catch (e) {
    if (store.get().doc === doc) store.set({ screen: { status: 'error', url: null, error: messageOf(e), issue: e?.issue } });
  }
}

function releaseScreen() {
  const { url } = store.get().screen;
  if (url) URL.revokeObjectURL(url);
}

function selectTab(tab) {
  store.set({ tab });
  if (tab === 'screen') loadScreen();
}

// ---------------------------------------------------------------------------------------------
// Scope view (GPU waveforms). Created when the Scope tab is first shown for a document, so the
// panel has its size; disposed when another file opens.

let scope = null;
let scopeDoc = null;

function disposeScope() {
  closeDisplay();
  scope?.dispose();
  scope = null;
  scopeDoc = null;
  sessionFile = null;   // the next notebook's record comes from rememberFile
  loadedSession = null;
  unsaved = false;
  syncFileMenus();
  renderAnnotateTools(); // disabled until the next scope view (never without WebGL 2)
  syncDisplayButton();
  syncMeasureButton();
}

async function syncScope(s) {
  if (!s.gpu || !s.doc || !s.blob || s.tab !== 'scope' || scopeDoc === s.doc) return;
  const doc = s.doc;
  scopeDoc = doc;
  const colors = await screenColors(doc, s.setup); // the scope's own trace colours, if recoverable
  if (store.get().doc !== doc) return;
  try {
    scope = createScopeView($('scope-root'), {
      file: s.blob, doc, lss: s.setup, colors, t,
      // A trace that cannot be read is its own banner (the others are drawn); text(t) is the whole
      // message in the language of t, so the banner follows later language changes.
      onStatus: (detail, text) => (text ? showNotice(text) : showError('scope.error', { detail })),
      onAnnotationsChange: renderAnnotateTools,
      onTraceChange: markEdited,
      keysEnabled: scopeOwnsKeys,
      onMemory: () => addNote(doc, { key: 'note.memory' }),
      onReadError: () => addNote(doc, { key: 'note.readError' }),
    });
    // Undo/Redo follow the scope's one timeline (annotations, own time windows, colours, zoom traces).
    scope.history.subscribe(renderAnnotateTools);
    scope.history.subscribe(() => { if (scope?.history.canUndo()) markEdited(); });
    applyLastPreset(doc);
    syncLayoutSelect();
    syncDisplayButton();
    syncMeasureButton();
    renderAnnotateTools();
    syncFileMenus();
    fileReady = rememberFile(s);
    unsaved = false; // the last preset's colours are not the user's edits
  } catch (e) {
    showError('scope.error', { detail: messageOf(e) });
  }
}

/**
 * The last display preset (localStorage), applied to a new scope view as Open ▸ Display preset
 * applies one (its language applied at startup), with a note that says so. A stored preset that
 * cannot be read or applied is ignored.
 */
function applyLastPreset(doc) {
  const preset = loadLastPreset();
  if (!preset || !presetApplies(preset, scope.state)) return;
  try {
    scope.applyState(applyPreset(preset, scope.state), { preset: true });
  } catch {
    return;
  }
  // Its colours are an undo step (applyState); a notebook still opens with nothing to undo.
  scope.history.clear();
  syncLayoutSelect();
  addNote(doc, { key: 'note.lastPreset' });
}

/** A dismissible note {key, vars?} about notebook `doc`, once (a note with its key is not repeated). */
function addNote(doc, { key, vars = {} }) {
  store.set((s) => (s.doc !== doc || s.notes.some((n) => n.key === key) ? {}
    : { notes: [...s.notes, { key, vars, dismissible: true }] }));
}

/** Layout menu: the scope's own grid first ("Original (Quattro)"), then the Oahu presets. */
function renderLayoutOptions(s) {
  const keep = $('scope-layout').value;
  const mode = s.setup?.gridMode || 'Auto';
  const options = [el('option', { value: 'original', textContent: t('scope.layoutOriginal', { mode }) })];
  for (const p of LAYOUT_PRESETS) options.push(el('option', { value: p, textContent: p.replace('x', ' × ') }));
  $('scope-layout').replaceChildren(...options);
  syncLayoutSelect(keep);
}

/**
 * The Layout menu shows the scope's grid, also after a display preset or an LNB session changed
 * it; a grid that is no preset (from a session) gets its own entry. It and "Pane types…" next to
 * it work while a scope view is open.
 */
function syncLayoutSelect(current = $('scope-layout').value) {
  const select = $('scope-layout');
  select.querySelector('[data-grid]')?.remove();
  select.disabled = !scope;
  $('scope-pane-types').disabled = !scope;
  if (!scope) { select.value = 'original'; return; }
  const value = layoutChoice(scope.state.grid, scope.initialGrid, current);
  if (value !== 'original' && !LAYOUT_PRESETS.includes(value)) {
    const option = el('option', { value, textContent: value.replace('x', ' × ') });
    option.dataset.grid = '';
    select.append(option);
  }
  select.value = value;
}

function changeLayout(value) {
  if (!scope) return;
  scope.setGrid(value === 'original' ? scope.initialGrid : parsePreset(value));
  markEdited();
}

// Display ▾ (Scope tab toolbar): the display options of all panes in a popover, each change shown
// at once on every pane (js/trace-editor.js openDisplayEditor). The font is the scope's
// setPaneFont/paneFont (js/pane-font.js). Like the legends' font size, these settings count as
// unsaved work and are kept in LNB sessions and display presets without adding an undo step.

let displayEditor = null; // the open popover

/** The font on the panes of a scope view (the default when it has no paneFont). */
const fontIn = (view) => view.paneFont?.() ?? DEFAULT_PANE_FONT;

/** Display ▾ works while there is a scope view. */
function syncDisplayButton() {
  $('scope-display').disabled = !scope;
  if (!scope) closeDisplay();
}

/** Measure (Scope tab toolbar) shows or hides the measure table while a scope view is open. */
function syncMeasureButton() {
  const button = $('scope-measure'), on = Boolean(scope?.measure.shown());
  button.disabled = !scope;
  button.setAttribute('aria-pressed', String(on));
  button.title = t(on ? 'measure.turnOff' : 'measure.turnOn');
  $('scope-measure-state').textContent = t(on ? 'cell.on' : 'cell.off');
}

/** Close the popover (another file, another language, a preset or session applied meanwhile). */
function closeDisplay() {
  displayEditor?.close({ restoreFocus: false });
}

function toggleDisplay() {
  if (displayEditor) { displayEditor.close(); return; }
  const view = scope;
  if (!view) return;
  const button = $('scope-display');
  displayEditor = openDisplayEditor({
    container: button.parentElement,
    anchor: button.getBoundingClientRect(),
    anchorElement: button,
    placement: 'below',
    align: 'end',
    paneFonts: PANE_FONT_NAMES,
    paneFont: fontIn(view),
    gridDots: view.gridDots(),
    gridDotsRange: GRID_DOTS_RANGE,
    paneTextbox: view.state.paneTextbox,
    t,
    onPaneFont: (name) => {
      if (view !== scope) return;
      const before = fontIn(view);
      view.setPaneFont?.(name);
      if (fontIn(view) !== before) markEdited();
    },
    onGridDots: (percent) => {
      if (view !== scope) return;
      const before = view.gridDots();
      if (view.setGridDots(percent) !== before) markEdited();
    },
    onPaneTextbox: (key, value) => {
      if (view === scope && view.setPaneTextbox(key, value)) markEdited();
    },
    onClose: () => button.focus(),
    onClosed: () => {
      displayEditor = null;
      button.setAttribute('aria-expanded', 'false');
    },
  });
  button.setAttribute('aria-expanded', 'true');
}

/** Tool buttons reflect the active tool; Undo/Redo follow the scope's undo timeline (scope.history). */
function renderAnnotateTools() {
  const tool = scope?.getTool() ?? 'select';
  for (const b of document.querySelectorAll('.annotate-tools [data-tool]')) {
    b.setAttribute('aria-pressed', String(Boolean(scope) && b.dataset.tool === tool));
    b.disabled = !scope;
  }
  $('annotate-undo').disabled = !scope?.history.canUndo();
  $('annotate-redo').disabled = !scope?.history.canRedo();
}

// The notebook (doc) whose Save ▸ Data reads trace headers before its dialog opens. Per notebook:
// a read cut off by another file never ends (TraceStore.dispose) and must not block the next one.
let exportOpening = null;

/**
 * Save ▸ Data: the export dialog (.mat, .dat, original files) for every trace of the notebook, in
 * notebook order (exportTraceList). The traces the scope loaded bring their data; the others
 * (hidden, or not read yet) only their headers. Without a scope view (no WebGL 2, or its tab not
 * shown yet) all the notebook's traces are read first.
 */
async function openExport() {
  const s = store.get();
  const view = scope;
  if (!s.doc || !s.blob || s.reading || exportOpening === s.doc) return;
  exportOpening = s.doc;
  try {
    let loaded = view?.state.data;
    if (!view) {
      const read = await readAllTraces(s.doc, s.blob);
      if (store.get().doc !== s.doc || scope) return;
      loaded = Object.fromEntries(read.map((td) => [td.header.name, td]));
    }
    const traces = await exportTraceList(s.doc, loaded, (entry) => readTraceHeader(s.doc, entry));
    // Another file opened (or is opening) meanwhile: this dialog would export the previous one.
    if (store.get().doc !== s.doc || store.get().opening || scope !== view) return;
    const { entries, pending: fcPending, unavailable: fcUnavailable } = fcExportEntries(view?.fcExports?.());
    const all = [...traces, ...entries];
    // Traces with their own horizontal axis use the window in that unit.
    const scopeState = view
      ? { ...view.state, window: exportWindows(view.state.window, view.lssWindows ?? {}, all) }
      : undefined;
    openExportDialog({ doc: s.doc, traces: all, fcPending, fcUnavailable, scopeState, store: { file: s.blob },
      measurements: view?.measure, t });
  } finally {
    if (exportOpening === s.doc) exportOpening = null;
  }
}

// Traces read for Save ▸ Data when there is no scope view: one TraceStore per notebook.
let dataStore = null; // {doc, store}

function disposeDataStore() {
  dataStore?.store.dispose();
  dataStore = null;
  if (store.get().reading) store.set({ reading: null });
}

/** All traces of the notebook, read once (in list order); a trace that cannot be read is left out. */
async function readAllTraces(doc, blob) {
  if (dataStore?.doc !== doc || dataStore.store.failed) { // a failed worker: try a new one
    disposeDataStore();
    // No onMemory: note.memory is about zooming in, which needs the scope view.
    dataStore = { doc, store: new TraceStore(blob) };
  }
  const traceStore = dataStore.store;
  const total = doc.traces.length;
  const traces = [];
  store.set({ reading: { done: 0, total } });
  for (const [i, e] of doc.traces.entries()) {
    if (dataStore?.store !== traceStore) return []; // another file opened meanwhile
    try {
      traces.push(await traceStore.load({ offset: e.offset, size: e.size }, e.filename.replace(/\.trc$/i, '')));
    } catch (err) {
      // Name the trace: several may fail, and the translated reader message does not name it. The
      // trace reader (worker) did not start or died: one banner, as the others fail the same way.
      if (dataStore?.store === traceStore) {
        if (err?.worker) {
          const name = traceName(e);
          showNotice((tr) => tr('scope.loadError', { name, message: tr('scope.workerError') }));
        } else showError('scope.loadError', { name: traceName(e), message: messageOf(err) }, err?.issue);
      }
      if (traceStore.failed) break;
    }
    if (dataStore?.store === traceStore) store.set({ reading: { done: i + 1, total } });
  }
  if (dataStore?.store === traceStore) store.set({ reading: null });
  return traces;
}

// The scope view Save ▸ Image is making a picture of, while it does: it can wait (the LaTeX pane
// font's files are fetched first). Meanwhile the item is greyed out and the cursor shows progress.
let imageView = null;

/**
 * Save the Scope image at twice the CSS resolution, named after the notebook or first .trc file.
 * Both choices include pane annotations, legends and zero levels. The full scope adds the
 * visible measure table and descriptor strip.
 */
async function saveImage({ panesOnly = false } = {}) {
  const view = scope;
  if (!view || imageView === view) return;
  const name = imageFileName(store.get().file?.names[0]);
  imageView = view;
  document.documentElement.classList.add('is-saving-image');
  syncFileMenus();
  try {
    // The picture is the Scope tab: from another tab it is shown first (hidden, it has no size).
    if (store.get().tab !== 'scope') {
      selectTab('scope');
      await nextFrame();
      if (view !== scope) return;
    }
    const blob = await canvasBlob(await view.exportCanvas(2, { panesOnly }));
    if (view === scope) downloadBlob(blob, name);
  } catch (e) {
    const key = e?.i18nKey; // the app's own message (no room, lost context): in the current language
    if (key) showNotice((tr) => tr('error.image', { detail: tr(key) }));
    else showError('error.image', { detail: messageOf(e) });
  } finally {
    if (imageView === view) {
      imageView = null;
      document.documentElement.classList.remove('is-saving-image');
    }
    syncFileMenus();
  }
}

/** Resolves at the next animation frame (or after 100 ms where frames wait, e.g. a background page). */
function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
    setTimeout(resolve, 100);
  });
}

// ---- sessions and presets -------------------------------------------------------------------
let sessionFile = null;   // {name, size, fingerprint} of the open notebook (loose .trc: the first file's name)
let fileReady = Promise.resolve(); // settles when sessionFile is known
let loadedSession = null; // the LNB session opened for this very file: its fields from newer versions are saved again
let loadedPreset = null;  // the display preset opened or saved last in this tab
let pendingJson = null;   // 'session' | 'preset' while the file picker is open
let jsonOpenId = 0;
const sessionFcOperators = new Set([...FC_EDITOR_OPS.flatMap(({ ops }) => ops), 'floor', 'roof']);

/**
 * Record which file(s) the scope view shows, for LNB sessions: name, size and fingerprint of the
 * notebook, or of the joined loose .trc files (sorted, so the same files give the same record).
 * Kept only while the same document is open (a slow read must not label the next file).
 */
async function rememberFile(s) {
  sessionFile = null;
  if (!s.blob || (s.kind !== 'lnb' && s.kind !== 'trc')) return;
  const { doc, blob } = s;
  let fingerprint;
  try {
    fingerprint = await fileFingerprint(blob);
  } catch {
    return; // unreadable now: sessions are saved without a file record
  }
  if (store.get().doc === doc) sessionFile = { name: s.file.names[0], size: blob.size, fingerprint };
}

async function saveSession() {
  const view = scope;
  if (!view) return;
  await fileReady;
  if (view !== scope) return;
  const session = sessionFromState(scope.state, {
    file: sessionFile, annotations: scope.annotations.serialize(), plot3d: scope.plot3d.serialize(),
    measure: scope.measure.serialize(),
    version: APP_VERSION, base: loadedSession, // its unknown fields only: the known ones come from the state
    // What a smaller layout hides: the panes the traces go back to, the pane types set aside.
    chosen: scope.chosenPanes(), aside: scope.panesAside(),
    units: scope.units(), // the horizontal units the windows are in (seconds, an FFT's Hz)
    names: scope.traceNames(), // per-trace maps in this order, whatever order the traces loaded in
  });
  downloadJson(session, sessionFileName(sessionFile?.name || 'oahu'));
  unsaved = false;
}

/**
 * Save ▸ Display preset: this notebook's look on top of the preset in use (the one opened or saved
 * last in this tab, else the last one stored), so its traces not in this notebook, its name and
 * fields of newer versions stay; it also becomes the stored last preset. Named after the preset.
 */
function savePreset() {
  if (!scope) return;
  const preset = presetFromState(scope.state, getLanguage(), {
    base: loadedPreset ?? loadLastPreset(), measureTable: scope.measure.view(),
  });
  loadedPreset = preset;
  saveLastPreset(preset);
  downloadJson(preset, presetFileName(preset.name || store.get().record?.title || 'oahu'));
}

/**
 * Values of an opened preset or session (`from`: 'preset' | 'session') that were invalid and left
 * out: a short note, the list on demand.
 */
function showIgnored(warnings, from) {
  if (!warnings?.length) return;
  const shown = warnings.slice(0, 20);
  showNotice((tx) => tx('banner.ignored', { count: warnings.length }), (tx) => [
    ...shown.map((w) => issueMessage(w, tx)),
    ...(warnings.length > shown.length ? [tx('banner.more', { count: warnings.length - shown.length })] : []),
  ], from);
}

function pickJson(kind) {
  pendingJson = kind;
  $('session-input').value = '';
  $('session-input').click();
}

async function openJson(file) {
  const kind = pendingJson;
  pendingJson = null;
  const view = scope;
  if (!file || !view) return;
  const id = ++jsonOpenId;
  const current = () => scope === view && id === jsonOpenId;
  const r = await readJsonFile(file);
  await fileReady; // the open file's record, to tell whether a session belongs to it
  if (!current()) return;
  // Problems with the file itself are shown on their own (not as a waveform error: the plots
  // are unchanged); each message is a whole sentence in the language of the page. The banners
  // of a file of this kind go when another one is applied: they would contradict it.
  const from = kind === 'preset' ? 'preset' : 'session';
  if (!r.ok) { showNotice((tr) => issueMessage(r.errors?.[0] ?? r, tr), undefined, from); return; }
  const v = kind === 'preset' ? validatePreset(r.value) : validateSession(r.value);
  if (!v.ok) { showNotice((tr) => issueMessage(v.errors[0], tr), undefined, from); return; }
  if (kind === 'preset') {
    closeDisplay();
    scope.applyState(applyPreset(v.value, scope.state, { measure: true }), { preset: true });
    syncLayoutSelect();
    syncMeasureButton();
    if (v.value.language && v.value.language !== store.get().lang) store.set({ lang: v.value.language });
    saveLastPreset(v.value);
    loadedPreset = v.value;
    clearNotices(from);
    showIgnored(v.warnings, from);
    return;
  }
  // The annotations are checked first (on a scratch copy), so a session that cannot be read
  // changes nothing, and the reason is shown instead of an unhandled rejection.
  const incoming = createAnnotations();
  try {
    if (v.value.annotations) incoming.load(v.value.annotations);
  } catch {
    showNotice((tr) => issueMessage({ code: 'bad-annotations' }, tr), undefined, from);
    return;
  }
  const match = sessionMatchesFile(v.value, sessionFile);
  const fcRestore = await prepareSessionFcs(v.value, view.state, {
    match, operators: sessionFcOperators, readMeta: (name) => current() ? view.sessionTraceMeta(name) : null,
  });
  // A session replaces the annotations: unsaved ones are asked about first.
  if (!current() || !(await confirmDiscard()) || !current()) return;
  clearNotices(from);
  if (sessionMatchMessage(match, v.value, t)) showNotice((tr) => sessionMatchMessage(match, v.value, tr), undefined, from);
  const skipped = fcRestore.warnings.find(({ key }) => key === 'fc.session-notebook');
  if (skipped) showNotice((tr) => issueMessage(skipped, tr), undefined, from);
  showIgnored([...v.warnings, ...fcRestore.warnings.filter((w) => w !== skipped)], from);
  closeDisplay();
  scope.applyState(applySession(v.value, scope.state, { fcRestore }));
  scope.plot3d.load(v.value.plot3d);                     // 3D cameras, after the pane kinds
  syncLayoutSelect();
  if (v.value.annotations) {
    // A session of this very file restores its annotations as saved; one that may be another
    // file's keeps this notebook's trace labels it has none for, and drops items on traces this
    // file lacks, or has in another horizontal unit (mergeSessionAnnotations, zoom.js unitMoved);
    // labels of zoom traces stay unless it replaced them.
    const traces = Object.keys(scope.state.color).filter((n) => !fcRestore.skipped.has(n));
    const own = labelTracesKept(traces, (n) => Object.hasOwn(scope.state.zoom ?? {}, n) ||
      Object.hasOwn(scope.state.fc ?? {}, n), !!v.value.zooms || !!v.value.fcs);
    const sourceOf = Object.fromEntries([...Object.entries(scope.state.zoom ?? {}).map(([n, z]) => [n, z?.source]),
      ...(v.value.zooms ?? []).map((z) => [z.name, z.source])]);
    const moved = unitMoved(v.value.units, scope.units(), sourceOf, traces);
    const kept = match === 'match' ? [] : scope.annotations.list();
    scope.annotations.load(match === 'match' && !fcRestore.skipped.size && !fcRestore.wrongAxis.size ? v.value.annotations
      : { ...incoming.serialize(), items: mergeSessionAnnotations(kept, incoming.list(), traces, own,
        (n) => fcRestore.skipped.has(n) || fcRestore.wrongAxis.has(n) || moved(n), fcRestore) });
  }
  // Restore measurements after their sources and the annotations.
  scope.measure.load(v.value.measure ?? null, { slots: match !== 'different' });
  syncMeasureButton();
  scope.history.clear(); // a restored session starts a new undo timeline
  loadedSession = match === 'match' ? v.value : null;
  unsaved = false;
}

// ---------------------------------------------------------------------------------------------
// Unsaved work. Annotations and edits live only in the scope view: opening another file or an LNB
// session, the O‘ahu link (it loads the page again) and closing the tab lose them. Edited since
// the notebook opened or its LNB session was last saved: ask first.

let unsaved = false;

function markEdited() {
  unsaved = true;
}

/** True when nothing is unsaved, or the user chose to discard it (a dialog in the app's style). */
function confirmDiscard() {
  if (!unsaved || !scope) return Promise.resolve(true);
  return new Promise((resolve) => {
    const back = document.activeElement;
    const title = el('h2', { id: 'unsaved-title', textContent: t('unsaved.title') });
    const body = el('p', { id: 'unsaved-body', textContent: t('unsaved.body') });
    const cancel = el('button', { type: 'button', className: 'button', textContent: t('unsaved.cancel') });
    const discard = el('button', { type: 'button', className: 'button button-primary', textContent: t('unsaved.discard') });
    const dialog = el('dialog', { className: 'confirm-dialog' }, [title, body, el('div', { className: 'confirm-actions' }, [cancel, discard])]);
    dialog.setAttribute('aria-labelledby', title.id);
    dialog.setAttribute('aria-describedby', body.id);
    const done = (ok) => {
      dialog.close();
      dialog.remove();
      if (!ok && back?.isConnected) back.focus();
      resolve(ok);
    };
    cancel.addEventListener('click', () => done(false));
    discard.addEventListener('click', () => done(true));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); done(false); }); // Escape
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus(); // the safe choice first
  });
}

// ---------------------------------------------------------------------------------------------
// Banners and the GPU check

let errorSeq = 0;
const openDetails = new Set(); // ids of banners whose Details list the user opened

/** A banner t(key, vars); `issue`: vars.detail is a file reader's message (parser-messages.js). */
function showError(key, vars, issue) {
  store.set((s) => ({ errors: [...s.errors, { id: ++errorSeq, key, vars, issue }] }));
}

/**
 * A banner whose whole text comes from `text(t)`, so it follows later language changes; with
 * `details(t)` (lines), a collapsed Details list under it. `from`: 'session' | 'preset' when it
 * is about an LNB session or display preset file (see clearNotices).
 */
function showNotice(text, details, from) {
  store.set((s) => ({ errors: [...s.errors, { id: ++errorSeq, text, details, from }] }));
}

/** The banners about earlier LNB session (or display preset) files go: another one is applied now. */
function clearNotices(from) {
  store.set((s) => ({ errors: s.errors.filter((e) => e.from !== from) }));
}

function dismissError(id) {
  openDetails.delete(id);
  store.set((s) => ({ errors: s.errors.filter((e) => e.id !== id) }));
}

/** Waveform plots will need WebGL 2; check once at startup. */
function hasWebGL2() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext(); // plots create their own contexts later
    return true;
  } catch {
    return false;
  }
}

// First desktop versions with WebGL 2 (project decision; current versions are recommended).
// Minimum versions for everything the app uses, not only WebGL 2: module workers (Firefox 114),
// import maps (Safari 16.4), Object.hasOwn (Chrome/Edge 93).
const SUPPORTED_BROWSERS = [['Chrome', 93], ['Edge', 93], ['Firefox', 114], ['Safari', '16.4']];

// ---------------------------------------------------------------------------------------------
// Formatting

const SI_PREFIX = { '-15': 'f', '-12': 'p', '-9': 'n', '-6': 'µ', '-3': 'm', 0: '', 3: 'k', 6: 'M', 9: 'G', 12: 'T' };
const DASH = '—';

/** Engineering notation with an SI prefix, e.g. 2e-8 -> "20 ns", -0.05 -> "-50 ms" (narrow gap). */
function formatSi(value, unit, digits = 6) {
  if (!Number.isFinite(value)) return DASH;
  if (value === 0) return withUnit('0', unit);
  const mantissa = (e) => Number((value / 10 ** e).toPrecision(digits));
  let exp = Math.min(12, Math.max(-15, Math.floor(Math.log10(Math.abs(value)) / 3) * 3));
  if (Math.abs(mantissa(exp)) >= 1000 && exp < 12) exp += 3; // 999.9999 rounded up to 1000
  return withUnit(mantissa(exp), `${SI_PREFIX[exp]}${unit}`);
}

/** Five significant digits, exponent form outside [1e-3, 1e6), e.g. 1.2207e-5, -180. */
function formatNumber(x) {
  if (!Number.isFinite(x)) return DASH;
  const r = Number(x.toPrecision(5));
  const a = Math.abs(r);
  return a === 0 || (a >= 1e-3 && a < 1e6) ? String(r) : r.toExponential();
}

const formatInt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : DASH);

function formatBytes(n) {
  return decimalBytes(n); // format.js: rounded before the unit is chosen ("1.0 MB", not "1000.0 kB")
}

/** WAVEDESC writes seconds as "S". */
const timeUnit = (hUnit) => (hUnit === 'S' ? 's' : hUnit || '');

/** A WAVEDESC value as read by trc.js: number, string, null, or a timestamp object (TRIGGER_TIME). */
function formatHeaderValue(v) {
  if (v === null || v === undefined) return DASH;
  if (typeof v !== 'object') return String(v);
  if ('year' in v && 'seconds' in v) {
    const p2 = (n) => String(n).padStart(2, '0');
    return `${v.year}-${p2(v.months)}-${p2(v.days)} ${p2(v.hours)}:${p2(v.minutes)}:${v.seconds.toFixed(6).padStart(9, '0')}`;
  }
  return JSON.stringify(v);
}

function formatFiletime(raw) {
  if (!raw) return '';
  const d = filetimeToDate(raw);
  return Number.isNaN(d.getTime()) ? raw : `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

// ---------------------------------------------------------------------------------------------
// Rendering. render() runs after every store change; each part redraws only when its inputs
// changed, so focused controls (row toggles, banner buttons) survive progress updates.

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function render(s, prev) {
  const langChanged = s.lang !== prev.lang;
  if (langChanged) {
    setLanguage(s.lang);
    document.documentElement.lang = s.lang;
    applyI18n(document.body);
    for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === s.lang));
    $('landing')?.classList.add('is-translated'); // its credit shows once it is in the right language
  }
  setText($('status'), statusText(s));
  if (langChanged || s.errors !== prev.errors || s.gpu !== prev.gpu || Boolean(s.doc) !== Boolean(prev.doc)) renderBanners(s);

  $('empty-state').hidden = Boolean(s.doc);
  $('notebook').hidden = !s.doc;
  $('tabs').hidden = !s.doc;
  if (!s.doc) return;

  if (s.doc !== prev.doc) {
    const saved = savedTraceDefinitions(s.setup);
    buildTraceRows(s.doc, saved.math, s.setup);
    buildSavedMeasurements(saved.measurements);
  }
  // No WebGL 2: the Scope tab shows why instead of plots (its tools and Layout stay disabled).
  if (!s.gpu && (langChanged || s.doc !== prev.doc)) {
    $('scope-root').replaceChildren(gpuMessage());
    document.querySelector('.scope-hint').hidden = true;
  }
  if (langChanged || s.doc !== prev.doc) {
    // The tab title stays the app's name: analytics (index.html) reports page titles, and file
    // names must not leave the browser.
    document.title = 'O‘ahu';
    renderNotebookHeader(s);
  }
  if (langChanged || s.doc !== prev.doc || s.notes !== prev.notes) renderNotes(s);
  renderTabs(s);
  syncScope(s);
  if (langChanged) {
    closeDisplay(); // written in the previous language
    scope?.refresh(); // the scope stays; its strip and labels are translated in place
    syncMeasureButton();
  }
  if (langChanged || s.traces !== prev.traces) renderTraceRows(s, langChanged);
  if (langChanged || s.screen !== prev.screen || s.doc !== prev.doc) renderScreen(s);
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function statusText(s) {
  if (s.opening) return t('status.opening', { name: filesLabel(s.opening) });
  if (s.traces.some((tr) => tr.status === 'loading')) {
    const done = s.traces.filter((tr) => tr.status !== 'loading').length;
    return t('status.readingHeaders', { done, total: s.traces.length });
  }
  if (s.screen.status === 'loading') return t('status.readingScreen');
  if (s.reading) return t('status.readingData', s.reading);
  return '';
}

/** Why the waveforms cannot be drawn (no WebGL 2): a banner, and the Scope tab's content. */
function gpuMessage() {
  return el('section', { className: 'banner banner-error' }, [
    el('p', { className: 'banner-title', textContent: t('gpu.title') }),
    el('p', { textContent: t('gpu.body') }),
    el('p', { textContent: t('gpu.browsers') }),
    el('ul', { className: 'browser-list' }, SUPPORTED_BROWSERS.map(([browser, version]) =>
      el('li', { textContent: t('gpu.minVersion', { browser, version }) }))),
  ]);
}

// Error banners by id, kept while they are shown: a new error adds its banner, a dismissed one
// goes, and the others stay the same nodes (a role="alert" node inserted again is announced again).
const bannerNodes = new Map(); // error id -> {node, text, close, details: {summary, list} | null}
let gpuBanner = null;

function renderBanners(s) {
  const host = $('banners');
  // With a notebook open, the Scope tab shows the message instead (the other tabs need no GPU).
  const gpu = !s.gpu && !s.doc ? gpuMessage() : null;
  if (gpuBanner) gpuBanner.replaceWith(...(gpu ? [gpu] : []));
  else if (gpu) host.prepend(gpu);
  gpuBanner = gpu;
  const ids = new Set(s.errors.map((err) => err.id));
  for (const [id, banner] of bannerNodes) {
    if (ids.has(id)) continue;
    banner.node.remove();
    bannerNodes.delete(id);
  }
  for (const err of s.errors) {
    let banner = bannerNodes.get(err.id);
    if (!banner) {
      const text = el('p', { id: `banner-${err.id}` });
      const close = el('button', { type: 'button', className: 'button button-quiet' });
      close.setAttribute('aria-describedby', text.id); // "Close" of which message
      close.addEventListener('click', () => dismissBanner(err.id));
      const node = el('section', { className: 'banner banner-error' }, [text, close]);
      banner = { node, text, close, details: null };
      if (err.details) {
        // A list the user opened stays open (openDetails) while the banner is shown.
        const summary = el('summary');
        const list = el('ul');
        const details = el('details', { className: 'banner-details', open: openDetails.has(err.id) }, [summary, list]);
        details.addEventListener('toggle', () => {
          if (details.open) openDetails.add(err.id);
          else openDetails.delete(err.id);
        });
        node.append(details);
        banner.details = { summary, list };
      }
      node.setAttribute('role', 'alert');
      bannerNodes.set(err.id, banner);
      host.append(node);
    }
    // In place: a language change updates the words of the banners that are shown.
    setText(banner.text, err.text ? err.text(t) : t(err.key, issueVars(err.vars, err.issue, t)));
    setText(banner.close, t('banner.dismiss'));
    if (banner.details) {
      setText(banner.details.summary, t('banner.details'));
      const lines = err.details(t);
      const items = [...banner.details.list.children];
      if (items.length !== lines.length) {
        banner.details.list.replaceChildren(...lines.map((line) => el('li', { textContent: line })));
      } else {
        items.forEach((li, i) => setText(li, lines[i]));
      }
    }
  }
}

/** Close a banner; the focus goes to the next banner's Close (else the previous one's, else Open). */
function dismissBanner(id) {
  const order = [...bannerNodes.keys()];
  const i = order.indexOf(id);
  const next = order[i + 1] ?? order[i - 1];
  dismissError(id);
  (bannerNodes.get(next)?.close ?? $('open-button')).focus();
}

function renderNotebookHeader(s) {
  const { file, setup, record, doc } = s;
  const label = filesLabel(file.names);
  const description = record?.description || (s.kind === 'trc' && file.names.length === 1 ? t('nb.singleTrace') : '');
  const title = record?.title && record.title !== label ? record.title : '';

  // Notebook facts in one small line at the very bottom (the plots get the screen): title and
  // description, file, report time, instrument, firmware, traces. The grid mode is not listed:
  // it is the Layout control of the Scope tab.
  const footer = [
    [title, description].filter(Boolean).join(' — '),
    `${label} (${formatBytes(file.size)})`,
    record?.reportTime,
    setup?.model,
    setup?.firmware && t('nb.footerFirmware', { version: setup.firmware }),
    t(doc.traces.length === 1 ? 'nb.footerTrace' : 'nb.footerTraces', { count: doc.traces.length }),
  ].filter(Boolean);
  $('nb-footer').textContent = footer.join('  ·  ');
  renderLayoutOptions(s);
}

/** Notes about the notebook; a dismissible one (the last display preset was applied) has Close. */
function renderNotes(s) {
  $('nb-notes').replaceChildren(...s.notes.map((n) => {
    const item = el('li', {}, [t(n.key, issueVars(n.vars, n.issue, t))]);
    if (n.dismissible) {
      const close = el('button', { type: 'button', className: 'button button-quiet nb-note-close', textContent: t('banner.dismiss') });
      close.addEventListener('click', () => store.set((st) => ({ notes: st.notes.filter((x) => x !== n) })));
      item.append(' ', close);
    }
    return item;
  }));
  $('nb-notes').hidden = !s.notes.length;
}

function renderTabs(s) {
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.tab === s.tab;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
  }
}

/** Keep the tabs centered on the top row only while both control groups leave room for them. */
function watchTopbarTabs(tabs) {
  const bar = tabs.closest('.topbar');
  const brand = bar.querySelector('.brand');
  const menus = bar.querySelector('.file-menus');
  const language = bar.querySelector('.lang');
  const resize = new ResizeObserver(() => {
    const { left, right } = bar.getBoundingClientRect();
    const center = (left + right) / 2;
    const halfTabs = tabs.getBoundingClientRect().width / 2;
    const gap = parseFloat(getComputedStyle(bar).columnGap);
    const leftRoom = center - halfTabs - menus.getBoundingClientRect().right;
    const rightRoom = language.getBoundingClientRect().left - center - halfTabs;
    const below = !tabs.hidden && Math.min(leftRoom, rightRoom) < gap;
    bar.classList.toggle('tabs-below', below);
    if (below || tabs.hidden) bar.style.removeProperty('--status-room');
    else bar.style.setProperty('--status-room', `${Math.max(0, rightRoom - 2 * gap)}px`);
  });
  for (const node of [bar, brand, menus, language, tabs]) resize.observe(node);
}

// One <tr> plus a detail <tr> per trace, created once per document and then updated in place.
let rows = [];

const COLUMNS = ['label', 'points', 'segments', 'dt', 't0', 'unit', 'gain', 'offset', 'view', 'grid', 'warnings'];
const NUMERIC = new Set(['points', 'segments', 'dt', 't0', 'gain', 'offset']);
const CLIPPED = new Set(['label', 'warnings']); // long free text, cut with an ellipsis (full text in the tooltip)

function buildTraceRows(doc, math, setup) {
  const filters = new Map(channelDefs(setup).map(({ name, acquisitionEres }) => [name, acquisitionEres]));
  rows = doc.traces.map((entry, i) => {
    const name = traceName(entry);
    const toggle = el('button', { type: 'button', className: 'row-toggle', textContent: name });
    toggle.setAttribute('aria-controls', `trace-detail-${i}`);
    const tds = [el('th', { scope: 'row' }, [toggle])];
    const cells = {}; // column -> element that receives the text
    for (const c of COLUMNS) {
      const td = el('td', { className: `col-${c}${NUMERIC.has(c) ? ' num' : ''}` });
      cells[c] = CLIPPED.has(c) ? td.appendChild(el('span', { className: 'clip' })) : td;
      tds.push(td);
    }
    const row = el('tr', { className: 'trace-row' }, tds);
    row.dataset.index = String(i);
    const detailCell = el('td', { colSpan: COLUMNS.length + 1 });
    const detail = el('tr', { className: 'trace-detail', id: `trace-detail-${i}`, hidden: true }, [detailCell]);
    return { row, toggle, cells, detail, detailCell, math: savedMathDefinition(math, name),
      filter: filters.get(name), state: null };
  });
  $('trace-rows').replaceChildren(...rows.flatMap((r) => [r.row, r.detail]));
}

function renderTraceRows(s, force) {
  rows.forEach((r, i) => {
    const tr = s.traces[i];
    if (!force && r.state === tr) return;
    r.state = tr;
    const entry = s.doc.traces[i];
    const lss = lssTrace(s.setup, traceName(entry));
    const info = tr.info;

    r.toggle.setAttribute('aria-expanded', String(tr.expanded));
    r.toggle.title = t(tr.expanded ? 'row.collapse' : 'row.expand');
    r.row.classList.toggle('is-expanded', tr.expanded);
    r.row.classList.toggle('is-error', tr.status === 'error');

    const label = lss?.label || info?.header?.TRACE_LABEL || '';
    const warnings = tr.error ? parserMessage(tr.issue, tr.error, t) : (info ? warningTexts(info).join('; ') : '');
    const values = {
      label,
      points: info ? formatInt(info.count) : (tr.status === 'loading' ? t('cell.reading') : DASH),
      segments: info ? formatInt(info.segmentCount) : DASH,
      dt: info ? formatSi(info.dt, timeUnit(info.hUnit)) : DASH,
      t0: info ? formatSi(info.t0, timeUnit(info.hUnit)) : DASH,
      unit: info?.vUnit || DASH, // some analysis traces (e.g. MDA TP01) have an empty VERTUNIT
      gain: info ? formatNumber(info.gain) : DASH,
      offset: info ? formatNumber(info.offset) : DASH,
      view: lss ? t(lss.view ? 'cell.on' : 'cell.off') : DASH,
      grid: lss ? gridText(lss.useGrid) : DASH,
      warnings,
    };
    for (const c of COLUMNS) setText(r.cells[c], values[c]);
    r.cells.label.title = label;
    r.cells.warnings.title = warnings;

    r.detail.hidden = !tr.expanded;
    if (tr.expanded) r.detailCell.replaceChildren(traceDetail(entry, s.kind, lss, tr, r.math, r.filter));
  });
}

/** A trace's header warnings in the page's language (trc.js: issues[i] names warnings[i]). */
function warningTexts(info) {
  return info.warnings.map((w, i) => parserMessage(info.issues?.[i], w, t));
}

/** The Setup.lss entry of a trace, or null (traces is a plain object keyed by file-derived names). */
function lssTrace(setup, name) {
  return setup && Object.prototype.hasOwnProperty.call(setup.traces, name) ? setup.traces[name] : null;
}

function gridText(useGrid) {
  if (!useGrid) return DASH;
  return useGrid === 'NotOnGrid' ? t('cell.notOnGrid') : useGrid;
}

/** Expanded row: position in the file, saved settings and every WAVEDESC field. */
function traceDetail(entry, kind, lss, tr, math, setting = 'unknown') {
  const pairs = [
    [t('detail.size'), `${formatBytes(entry.size)} (${withUnit(formatInt(entry.size), 'B')})`],
    // Loose .trc files are joined only in memory, so a position means something in an .lnb only.
    [t('detail.position'), kind === 'lnb' ? formatInt(entry.offset) : ''],
    [t('detail.fileTime'), formatFiletime(entry.lastWriteTime)],
    [t('detail.verScale'), lss?.verScale != null ? String(lss.verScale) : ''],
    [t('detail.verOffset'), lss?.verOffset != null ? String(lss.verOffset) : ''],
  ].filter(([, v]) => v);
  const parts = [keyValues(pairs, 'kv')];
  if (math) parts.push(savedMathDetail(math));

  if (tr.status === 'loading') parts.push(el('p', { className: 'muted', textContent: t('cell.reading') }));
  if (tr.status === 'error') {
    parts.push(el('p', { className: 'error-text', textContent: t('error.trace', issueVars({ detail: tr.error }, tr.issue, t)) }));
  }
  if (tr.info?.warnings.length) {
    parts.push(el('ul', { className: 'detail-warnings' }, warningTexts(tr.info).map((w) => el('li', { textContent: w }))));
  }
  if (tr.info || setting !== 'unknown') {
    const saved = eresDetail(traceName(entry), tr.info, t, DASH, setting);
    parts.push(el('h3', { textContent: t('eresDetail.title') }), keyValues(saved.rows, 'kv'));
    for (const note of saved.notes) parts.push(el('p', { className: 'muted', textContent: note }));
  }
  if (tr.info) {
    parts.push(el('h3', { textContent: t('detail.wavedesc', { template: tr.info.template }) }));
    parts.push(keyValues(Object.entries(tr.info.header).map(([k, v]) => [k, formatHeaderValue(v)]), 'kv kv-mono'));
  }
  return el('div', { className: 'detail' }, parts);
}

function keyValues(pairs, className) {
  return el('dl', { className }, pairs.map(([k, v]) => el('div', {}, [el('dt', { textContent: k }), el('dd', { textContent: v })])));
}

function savedMathDetail({ operators, sources, equation, settings }) {
  const pairs = [
    [t('lss.details.operator'), operators.join(' → ')],
    [t('lss.details.sources'), sources.join(', ')],
    [t('lss.details.equation'), equation],
  ].filter(([, value]) => value);
  for (const { stage, setting, value } of settings) {
    const label = operators.length > 1 || stage !== '1' ? t('lss.details.stageSetting', { stage, setting }) : setting;
    const text = typeof value === 'boolean' ? t(value ? 'cell.on' : 'cell.off') : String(value);
    pairs.push([label, text]);
  }
  return el('div', { className: 'saved-math' }, [
    el('h3', { textContent: t('lss.details.math') }),
    keyValues(pairs, 'kv'),
  ]);
}

function buildSavedMeasurements(measurements) {
  const slotList = $('saved-measurements');
  if (!measurements.length) {
    slotList.replaceChildren();
    return;
  }
  const translated = (tag, key, props = {}) => {
    const node = el(tag, { ...props, textContent: t(key) });
    node.dataset.i18n = key;
    return node;
  };
  const summary = translated('summary', 'lss.details.measurements');
  const headings = ['lss.details.slot', 'lss.details.engine', 'lss.details.sources', 'lss.details.view'];
  const head = el('thead', {}, [el('tr', {}, headings.map((key) => translated('th', key, { scope: 'col' })))]);
  const body = el('tbody', {}, measurements.map(({ slot, engine, sources, view }) => el('tr', {}, [
    el('th', { scope: 'row', textContent: slot }),
    el('td', { textContent: engine ?? DASH }),
    el('td', { textContent: sources.join(', ') || DASH }),
    view === null ? el('td', { textContent: DASH }) : translated('td', view ? 'cell.on' : 'cell.off'),
  ])));
  const table = el('table', { className: 'traces' }, [head, body]);
  slotList.replaceChildren(el('details', { className: 'saved-measurements' }, [summary, table]));
}

function renderScreen(s) {
  const message = $('screen-message');
  const figure = $('screen-figure');
  const img = $('screen-image');
  const { status, url, error } = s.screen;
  let text = '';
  if (!s.doc.screenDump) text = t('screen.none');
  else if (status === 'error') text = t('error.screen', issueVars({ detail: error }, s.screen.issue, t));
  else if (status !== 'ready') text = t('status.readingScreen');
  message.textContent = text;
  message.hidden = !text;
  message.classList.toggle('error-text', status === 'error');

  figure.hidden = status !== 'ready';
  if (status !== 'ready') {
    img.removeAttribute('src');
    return;
  }
  if (img.getAttribute('src') !== url) img.src = url;
  img.alt = t('screen.alt');
  renderScreenCaption();
}

/** The screen image could not be decoded: show error.screen instead of a broken image. */
function screenImageFailed() {
  const { screen } = store.get();
  if (screen.status !== 'ready' || $('screen-image').getAttribute('src') !== screen.url) return;
  URL.revokeObjectURL(screen.url);
  store.set({ screen: {
    status: 'error', url: null, error: 'The image data is damaged or is not a PNG image', issue: { code: 'png.damaged' },
  } });
}

function renderScreenCaption() {
  const img = $('screen-image');
  const name = store.get().doc?.screenDump?.filename ?? '';
  $('screen-caption').textContent = img.naturalWidth
    ? t('screen.caption', { name, width: img.naturalWidth, height: img.naturalHeight })
    : name;
}

// ---------------------------------------------------------------------------------------------
// Event wiring

// ---- File menus ("Open ▾", "Save ▾") ------------------------------------------------------------

const IS_MAC = /mac|iphone|ipad/i.test(globalThis.navigator?.userAgentData?.platform ?? globalThis.navigator?.platform ?? '');
let menus = null;

/** Menu items that need the scope view are disabled without one; Save ▸ Data needs a notebook. */
function syncFileMenus() {
  const { doc, reading } = store.get();
  for (const item of document.querySelectorAll('.menu-list [data-action]')) {
    const { action } = item.dataset;
    const isImage = action === 'save-image' || action === 'save-image-panes';
    const enabled = action === 'open-file' || (isImage ? Boolean(scope) && imageView !== scope
      : Boolean(scope) || (action === 'save-data' && Boolean(doc) && !reading));
    item.setAttribute('aria-disabled', String(!enabled));
  }
}

function bindMenus(pick) {
  // The shortcut of "LNB / TRC file…" as this computer writes it.
  $('open-key').textContent = IS_MAC ? '⌘O' : 'Ctrl+O';
  document.querySelector('[data-action="open-file"]').setAttribute('aria-keyshortcuts', IS_MAC ? 'Meta+O' : 'Control+O');
  const actions = {
    'open-file': pick,
    'open-session': () => pickJson('session'),
    'open-preset': () => pickJson('preset'),
    'save-session': saveSession,
    'save-preset': savePreset,
    'save-data': openExport,
    'save-image': saveImage,
    'save-image-panes': () => saveImage({ panesOnly: true }),
  };
  menus = createMenus([
    { button: $('open-button'), menu: $('open-menu') },
    { button: $('save-button'), menu: $('save-menu') },
  ], {
    onOpen: syncFileMenus,
    onSelect: (item) => actions[item.dataset.action]?.(),
  });
  syncFileMenus();
}

function bindEvents() {
  const input = $('file-input');
  const pick = () => { menus?.close(); input.click(); };
  bindMenus(pick);
  const helpDialog = $('help-dialog');
  bindHelpDialog(helpDialog, $('help-button'));
  $('choose-button').addEventListener('click', pick);
  input.addEventListener('change', () => {
    openFiles(input.files);
    input.value = ''; // so that choosing the same file again still fires "change"
  });

  // Ctrl/Cmd+O opens the app's file picker wherever the focus is: this listener captures, so it
  // runs before menus, popovers and text boxes that keep their keys, and the browser's own Open
  // dialog never shows. Help and an in-progress export keep the current file in place.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.isComposing) return;
    // e.key is the typed letter (layout-aware); fall back to the physical key when an IME
    // (e.g. Korean input) reports a non-Latin character.
    const isO = e.key.toLowerCase() === 'o' || (e.code === 'KeyO' && !/^[a-z]$/i.test(e.key));
    if (!isO) return;
    e.preventDefault();
    if (!helpDialog.open && exportDialogStatus() !== 'busy') pick();
  }, true);

  // Drag and drop anywhere. dragenter/dragleave fire for every child element, so count depth.
  let dragDepth = 0;
  const carriesFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const setDragging = (on) => document.documentElement.classList.toggle('is-dragging', on);
  window.addEventListener('dragenter', (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (helpDialog.open) return;
    dragDepth++;
    setDragging(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault(); // required to allow the drop
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!carriesFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDragging(false);
  });
  window.addEventListener('drop', (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault(); // otherwise the browser navigates to the file
    dragDepth = 0;
    setDragging(false);
    if (helpDialog.open) return;
    // A folder arrives as a File that cannot be read: open the files beside it, and say why the
    // folder was not opened (its entry is only available during this event).
    const items = [...(e.dataTransfer.items ?? [])].filter((item) => item.kind === 'file');
    const folders = items.filter((item) => item.webkitGetAsEntry?.()?.isDirectory);
    if (!folders.length) {
      openFiles(e.dataTransfer.files);
      return;
    }
    const rest = items.filter((item) => !folders.includes(item)).map((item) => item.getAsFile()).filter(Boolean);
    const name = folders.map((item) => item.getAsFile()?.name ?? '').join(', ');
    if (!rest.length) {
      store.set({ errors: [] }); // as opening a file would: they were about earlier actions
      showError('error.folder', { name });
      return;
    }
    // After openFile has cleared the earlier banners (it may first ask about unsaved work); not
    // when nothing is opened (Cancel).
    openFiles(rest).then((started) => { if (started) showError('error.folder', { name }); });
  });

  for (const b of document.querySelectorAll('[data-lang]')) {
    b.addEventListener('click', () => store.set({ lang: b.dataset.lang }));
  }

  // The O‘ahu link loads the start page again; closing or reloading the tab ends the page.
  document.querySelector('.brand').addEventListener('click', async (e) => {
    if (!unsaved || !scope || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const { href } = e.currentTarget;
    if (!(await confirmDiscard())) return;
    unsaved = false;
    location.href = href;
  });
  window.addEventListener('beforeunload', (e) => {
    if (!unsaved || !scope) return;
    e.preventDefault(); // the browser's own "Leave site?" question
    e.returnValue = '';
  });

  const tablist = $('tabs');
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  watchTopbarTabs(tablist);
  for (const tab of tabs) tab.addEventListener('click', () => selectTab(tab.dataset.tab));
  // Arrow keys move between tabs (WAI-ARIA tabs pattern with automatic activation).
  tablist.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(document.activeElement);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (i < 0 || next === undefined) return;
    e.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];
    tab.focus();
    selectTab(tab.dataset.tab);
  });

  // A click anywhere on a trace row toggles it, unless the user was selecting text.
  $('trace-rows').addEventListener('click', (e) => {
    const row = e.target.closest('.trace-row');
    if (!row) return;
    if (!e.target.closest('.row-toggle') && !window.getSelection().isCollapsed) return;
    toggleRow(Number(row.dataset.index));
  });

  $('screen-image').addEventListener('load', renderScreenCaption);
  $('screen-image').addEventListener('error', screenImageFailed);
  $('session-input').addEventListener('change', (e) => openJson(e.target.files[0]));
  $('scope-layout').addEventListener('change', (e) => changeLayout(e.target.value));
  $('scope-display').addEventListener('click', toggleDisplay);
  $('scope-measure').addEventListener('click', () => {
    if (!scope) return;
    scope.measure.toggle();
    syncMeasureButton();
    markEdited();
  });
  $('scope-pane-types').addEventListener('click', (e) => scope?.editPaneTypes(e.currentTarget));
  for (const b of document.querySelectorAll('.annotate-tools [data-tool]')) {
    b.addEventListener('click', () => { scope?.setTool(b.dataset.tool); renderAnnotateTools(); });
  }
  $('annotate-undo').addEventListener('click', () => scope?.history.undo());
  $('annotate-redo').addEventListener('click', () => scope?.history.redo());
  window.addEventListener('keydown', toolShortcut);
}

/**
 * Annotation tool shortcuts on the Scope tab: S or Esc -> Select, A -> Arrow, L -> Line,
 * R -> Rectangle, T -> Text, C -> Circle (annotate.js shortcutTool: physical keys, so a Korean
 * input source works; not in text fields, not with Ctrl/Cmd/Alt). This listener runs last (window, bubbling): Escape
 * keeps its inner meanings first. Whatever uses an Escape (a trace box or annotation drag, a text
 * box edit, the properties bar, the trace/Timebase/legend editor, the export dialog, an open file
 * menu) calls preventDefault() or stops it, and only an unused Escape selects the Select tool; a
 * new Escape consumer (e.g. a zoom-area drag) only has to do the same. No shortcut while a file
 * menu is open (menu.js isMenuOpen; its own keys never get here).
 */
function toolShortcut(e) {
  const tool = shortcutTool(e, { blocked: !scopeOwnsKeys() });
  if (!tool) return;
  e.preventDefault();
  if (scope.getTool() !== tool) {
    scope.setTool(tool);
    renderAnnotateTools();
  }
}

/**
 * The Scope tab's keys (tool shortcuts, annotation Delete and Undo/Redo) work only while the
 * Scope tab is shown and no file menu, dialog or popover (trace, Timebase or legend
 * editor, Display ▾) is open: otherwise the keys belong to it, or the selection they would act on is hidden.
 */
function scopeOwnsKeys() {
  if (!scope || store.get().tab !== 'scope' || $('notebook').hidden || isMenuOpen()) return false;
  return !document.querySelector('dialog[open], .trace-editor');
}

/**
 * Landing: "O‘ahu / LeCroy Labnote Viewer" and its credit lines, long enough to read them all
 * (about 30 English words or 90 Korean characters): shown from the start of the page (index.html)
 * until 3.1 s after it, or until the app's modules have loaded if that takes longer, then a 0.4 s
 * fade into the app (gone at 3.5 s). A click or any key skips it. The same with prefers-reduced-motion
 * (on in Windows when "Animation effects" is off): the owner wants it shown and animated there too.
 */
function dismissLanding() {
  const landing = $('landing');
  if (!landing) return;
  const remove = () => landing.remove();
  const leave = () => {
    landing.classList.add('is-leaving');
    landing.addEventListener('transitionend', remove, { once: true });
    setTimeout(remove, 600); // in case transitionend never fires (style.css .landing: 400 ms fade)
  };
  // performance.now() counts from the start of the page.
  const timer = setTimeout(leave, Math.max(0, 3100 - performance.now()));
  const skip = () => { clearTimeout(timer); leave(); };
  landing.addEventListener('pointerdown', skip, { once: true });
  addEventListener('keydown', skip, { once: true });
}

dismissLanding();
bindEvents();
renderAnnotateTools();
store.subscribe(render);
render(store.get(), {});
