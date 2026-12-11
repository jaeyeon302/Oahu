// Undefined names in the app's modules: `node tools/undef-check.mjs`. Exit 0: none, 1: found, 2: skipped.
//
// A name used where it is not in scope (a variable of another function, a typo, a helper that a
// merge moved) parses fine, so `node --check` and the tests pass, and it throws a ReferenceError
// only when that line runs in the browser. This asks the TypeScript checker (as a JavaScript
// checker, nothing is compiled or emitted) for "cannot find name" and "used before its declaration"
// in js/*.js, and ignores names inside JSDoc comments (type names such as PaneInfo).
//
// TypeScript is not a dependency. The first found of: $OAHU_TS (typescript.js or its package
// folder), a `typescript` package Node can resolve from here, the global npm folder, the copy
// inside Visual Studio Code. None found: the check is skipped (exit 2).

import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// Diagnostics that are a ReferenceError at run time.
const CODES = new Set([
  2304, // Cannot find name 'x'.
  2552, // Cannot find name 'x'. Did you mean 'y'?
  2662, 2663, // Cannot find name 'x'. Did you mean the (static) member 'this.x'?
  2580, 2581, 2582, 2583, 2584, 2591, 2592, 2593, // Cannot find name 'x'. Do you need ... ?
  2448, // Block-scoped variable 'x' used before its declaration.
]);

function typescriptPath() {
  const fromEnv = process.env.OAHU_TS;
  if (fromEnv) {
    const file = existsSync(fromEnv) && statSync(fromEnv).isDirectory() ? join(fromEnv, 'lib', 'typescript.js') : fromEnv;
    if (existsSync(file)) return file;
  }
  try { return require.resolve('typescript'); } catch { /* not installed here */ }
  const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], { encoding: 'utf8' });
  const globalRoot = npm.status === 0 ? npm.stdout.trim() : '';
  const inCode = join('resources', 'app', 'extensions', 'node_modules', 'typescript', 'lib', 'typescript.js');
  const candidates = [
    globalRoot && join(globalRoot, 'typescript', 'lib', 'typescript.js'),
    '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript/lib/typescript.js',
    '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/extensions/node_modules/typescript/lib/typescript.js',
    join('/usr/share/code', inCode), join('/usr/lib/code', inCode), join('/snap/code/current/usr/share/code', inCode),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', inCode),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft VS Code', inCode),
  ];
  return candidates.find((file) => file && existsSync(file)) || null;
}

const tsPath = typescriptPath();
if (!tsPath) {
  console.log('skipped: TypeScript not found (set OAHU_TS to typescript.js, or install typescript)');
  process.exit(2);
}
const ts = require(tsPath);

const files = readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js')).sort().map((f) => join(ROOT, 'js', f));
const program = ts.createProgram(files, {
  allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, strict: false, noImplicitAny: false,
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts', 'lib.webworker.importscripts.d.ts'],
});

// The [start, end) ranges of every JSDoc comment of a file.
const jsDocRanges = new Map();
function inJsDoc(file, pos) {
  let ranges = jsDocRanges.get(file);
  if (!ranges) {
    ranges = [];
    const visit = (node) => {
      for (const doc of ts.getJSDocCommentsAndTags(node)) if (ts.isJSDoc(doc)) ranges.push([doc.pos, doc.end]);
      ts.forEachChild(node, visit);
    };
    visit(file);
    jsDocRanges.set(file, ranges);
  }
  return ranges.some(([start, end]) => pos >= start && pos < end);
}

const found = [];
for (const d of ts.getPreEmitDiagnostics(program)) {
  if (!CODES.has(d.code) || !d.file || inJsDoc(d.file, d.start)) continue;
  const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
  found.push(`${relative(ROOT, d.file.fileName)}:${line + 1}:${character + 1} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}
for (const f of found) console.log(`error ${f}`);
console.log(`${found.length} undefined name(s) in ${files.length} modules (TypeScript ${ts.version})`);
process.exit(found.length ? 1 : 0);
