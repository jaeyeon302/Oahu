// Pre-publish check for Oahu. Node.js only, no packages: `node tools/preflight.mjs [--quick]`.
//
// 1. Runs the test suite (tests/all.js), checks that every module parses and has no undefined
//    names (tools/undef-check.mjs, when TypeScript is found), and checks the EN/KO strings.
// 2. Scans the files that would be published for things that must never go public: measurement
//    data (.lnb/.trc/.dat), instrument serial numbers, local paths, oversized files.
// 3. Checks every relative import/src/href with exact case (GitHub Pages is case-sensitive,
//    macOS usually is not, so a wrong case works locally and breaks after publishing).
// 4. Unless --quick: opens the app in headless Chrome/Edge, drops a synthetic notebook on it,
//    waits for the traces and for the start screen's overlay to go, checks for console errors and
//    saves a screenshot.
// Exit code 0 when everything passes.

import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname, extname, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const quick = process.argv.includes('--quick');
const failures = [];
const note = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };

// ---- 1. tests ------------------------------------------------------------------------------
const tests = spawnSync(process.execPath, [join(ROOT, 'tests/all.js')], { encoding: 'utf8' });
const summary = (tests.stdout.match(/\d+ passed, \d+ failed/) || ['no summary'])[0];
note(tests.status === 0, `tests: ${summary}`);
if (tests.status !== 0) console.log(tests.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join('\n'));

// Syntax of every module, including the ones no test imports (main.js): a parse error stops the whole app.
const syntax = readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js'))
  .map((f) => [f, spawnSync(process.execPath, ['--check', join(ROOT, 'js', f)], { encoding: 'utf8' })])
  .filter(([, r]) => r.status !== 0);
note(!syntax.length, `module syntax: ${syntax.length ? syntax.map(([f]) => f).join(', ') : 'all js/*.js parse'}`);

// Names used out of scope (a ReferenceError only when that line runs; tools/undef-check.mjs).
// Skipped, not failed, where TypeScript cannot be found.
const undef = spawnSync(process.execPath, [join(ROOT, 'tools/undef-check.mjs')], { encoding: 'utf8' });
const undefLines = (undef.stdout || '').trim().split('\n');
if (undef.status === 2) console.log(`skip undefined names: ${undefLines.at(-1)}`);
else {
  note(undef.status === 0, `undefined names: ${undefLines.at(-1) || undef.stderr?.trim() || 'no output'}`);
  if (undef.status !== 0) console.log(undefLines.filter((l) => l.startsWith('error')).map((l) => `     ${l}`).join('\n') || undef.stderr);
}

// 2b. EN/KO strings: key pairs, placeholders, app name, Korean terms, unknown keys (tools/i18n-check.mjs).
const i18n = spawnSync(process.execPath, [join(ROOT, 'tools/i18n-check.mjs')], { encoding: 'utf8' });
const i18nErrors = (i18n.stdout || '').split('\n').filter((l) => l.startsWith('error'));
if (i18n.status !== 0) console.log([...i18nErrors, i18n.error?.message, i18n.stderr?.trim()].filter(Boolean).join('\n'));
note(i18n.status === 0, `EN/KO strings: ${i18n.status === 0 ? 'no errors' : `${i18nErrors.length} error(s)`}`);
for (const [f, r] of syntax) console.log(`     ${f}: ${(r.stderr.match(/SyntaxError[^\n]*/) || [''])[0]}`);

// ---- 2. files that would be published --------------------------------------------------------
// Tracked files plus untracked ones that are not ignored (what `git add -A` would publish).
const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const published = [...new Set([...git(['ls-files']), ...git(['ls-files', '--others', '--exclude-standard'])])]
  .filter((f) => existsSync(join(ROOT, f)));
const DATA_EXT = /\.(lnb|trc|dat)$/i;
const SERIAL = /LCRY\d{4}N\d{5}/g;              // LeCroy serial numbers (fixtures use LCRY0000N00000)
const LOCAL_PATH = /\/Users\/[^/\s'"`]+|\/private\/tmp\/|[A-Z]:\\Users\\/;
const TEXT_EXT = /\.(js|mjs|html|css|md|json|py|sh|txt|svg)$/i;
const issues = [];
for (const f of published) {
  const size = statSync(join(ROOT, f)).size;
  if (DATA_EXT.test(f)) issues.push(`${f}: measurement data file`);
  if (size > 5 * 2 ** 20) issues.push(`${f}: ${(size / 2 ** 20).toFixed(1)} MB (over 5 MB)`);
  if (!TEXT_EXT.test(f) || f.startsWith('tools/preflight')) continue;
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(SERIAL)) if (m[0] !== 'LCRY0000N00000') issues.push(`${f}: serial number ${m[0]}`);
  const p = text.match(LOCAL_PATH);
  if (p) issues.push(`${f}: local path ${p[0]}`);
}
note(!issues.length, `publish scan: ${published.length} files${issues.length ? '' : ', nothing private'}`);
for (const i of issues) console.log(`     ${i}`);

// ---- 3. relative references with exact case --------------------------------------------------
const exactExists = (abs) => {
  const rel = relative(ROOT, abs);
  if (rel.startsWith('..')) return false;
  let dir = ROOT;
  for (const part of rel.split(sep)) {
    if (!readdirSync(dir).includes(part)) return false; // exact-case directory listing
    dir = join(dir, part);
  }
  return true;
};
const REF = /(?:import\s[^'"`]*?from\s*|import\s*\(\s*|new URL\(\s*|\b(?:src|href)\s*=\s*)['"](\.{1,2}\/[^'"?#]+)/g;
const broken = [];
for (const f of published.filter((x) => /\.(js|mjs|html)$/.test(x) && (!x.startsWith('tools/') || x.startsWith('tools/bench/')))) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(REF)) {
    const target = resolve(dirname(join(ROOT, f)), m[1]);
    if (!exactExists(target)) broken.push(`${f} -> ${m[1]}`);
  }
}
note(!broken.length, `relative references (exact case)${broken.length ? '' : ': all resolve'}`);
for (const b of broken) console.log(`     ${b}`);


async function smoke() {
  const browser = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ].find(existsSync);
  if (!browser) { console.log('skip browser smoke test: no Chrome/Edge/Chromium found'); return; }

  const server = await serve(ROOT);
  const port = 9200 + (process.pid % 700);
  const profile = mkdtempSync(join(tmpdir(), 'oahu-preflight-'));
  const proc = spawn(browser, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--window-size=1440,960', 'about:blank'], { stdio: 'ignore' });
  try {
    const page = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      return list.find((t) => t.type === 'page');
    });
    const cdp = await connect(page.webSocketDebuggerUrl);
    const errors = [];
    cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
    cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' ')); });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.port}/index.html` });
    await sleep(1500);
    const r = await cdp.send('Runtime.evaluate', { expression: SMOKE_SCRIPT, awaitPromise: true, returnByValue: true });
    const v = r.result?.value ?? {};
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const png = join(tmpdir(), `oahu-preflight-${Date.now()}.png`);
    writeFileSync(png, Buffer.from(shot.data, 'base64'));
    const ok = v.ready === true && v.landing === false;
    note(ok, `browser smoke test (${browser.split('/').pop()}): ${ok ? `traces drawn in ${v.ms} ms` : v.ready ? `start screen overlay (#landing) still shown after 5 s: ${JSON.stringify(v).slice(0, 200)}` : `not ready: ${JSON.stringify(v).slice(0, 200)}`}`);
    note(!errors.length, `browser console${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ': no errors'}`);
    console.log(`     screenshot: ${png}`);
    cdp.close();
  } finally {
    proc.kill();
    server.close();
  }
}

// Builds a synthetic notebook in the page and drops it on the app like a user would.
const SMOKE_SCRIPT = `(async () => {
  const { buildTrc, buildLnb, buildLss, buildXPortRecord } = await import('./tests/fixtures.js');
  const n = 200000, dt = 1e-6, t0 = -0.1;
  const wave = (ph, amp, g) => Int16Array.from({ length: n }, (_, i) => Math.round(amp * Math.sin(2 * Math.PI * 50 * (t0 + i * dt) + ph) / g));
  const g = Math.fround(0.0013);
  const tr = { C1: buildTrc({ raw: wave(0, 15, g), gain: g, dt, t0, vUnit: 'A' }),
               C2: buildTrc({ raw: wave(-2.094, 15, g), gain: g, dt, t0, vUnit: 'A' }) };
  const lss = new TextDecoder().decode(buildLss({ gridMode: 'Dual', traces: {
    C1: { useGrid: 'YT1', label: 'Ia', verScale: 5 }, C2: { useGrid: 'YT2', label: 'Ib', verScale: 5 } } }));
  const files = Object.entries(tr).map(([k, b]) => ({ name: k + '.trc', bytes: b }));
  files.push({ name: 'Setup.lss', bytes: new TextEncoder().encode(lss) }, { name: 'XPortRecord.xml', bytes: buildXPortRecord({ title: 'preflight', traces: Object.keys(tr) }) });
  const dtf = new DataTransfer();
  dtf.items.add(new File([buildLnb(files)], 'preflight.lnb'));
  for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dtf }));
  const start = performance.now();
  while (performance.now() - start < 20000) {
    const canvas = document.querySelector('.scope-gl');
    const boxes = [...document.querySelectorAll('.scope-strip .oahu-desc-box')];
    const busy = boxes.some((d) => /%/.test(d.textContent));
    if (canvas && canvas.width > 0 && boxes.length === 2 && !busy) {
      const ms = Math.round(performance.now() - start);
      // The start screen's overlay (#landing) fades out by itself; the screenshot must show the app.
      const until = performance.now() + 5000;
      while (document.getElementById('landing') && performance.now() < until) await new Promise((r) => setTimeout(r, 100));
      return { ready: true, ms, landing: Boolean(document.getElementById('landing')) };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { ready: false, landing: Boolean(document.getElementById('landing')), banners: [...document.querySelectorAll('.banner')].map((b) => b.textContent.slice(0, 100)) };
})()`;

function serve(root) {
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  return new Promise((ok) => {
    const s = createServer((req, res) => {
      const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!path.startsWith(root) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }).end(readFileSync(path));
    });
    s.listen(0, '127.0.0.1', () => ok(Object.assign(s, { port: s.address().port })));
  });
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('DevTools connection failed')); });
  let id = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const [ok, fail] = pending.get(m.id); pending.delete(m.id); m.error ? fail(new Error(m.error.message)) : ok(m.result); }
    else if (m.method) handlers.get(m.method)?.(m.params);
  };
  return {
    send: (method, params = {}) => new Promise((ok, fail) => { pending.set(++id, [ok, fail]); ws.send(JSON.stringify({ id, method, params })); }),
    on: (method, fn) => handlers.set(method, fn),
    close: () => ws.close(),
  };
}

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch { /* browser still starting */ }
    await sleep(200);
  }
  throw new Error('browser did not start');
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---- 4. headless browser smoke test (run last: it needs the helpers above) ----------------------------------------------------------
if (!quick) await smoke().catch((e) => note(false, `browser smoke test: ${e.message}`));

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
process.exitCode = failures.length ? 1 : 0;
