#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { extractLiteralTables, lintI18n } from './i18n-lint.js';

const root = new URL('../', import.meta.url);
const moduleFiles = (await readdir(new URL('js/', root), { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
  .map(entry => `js/${entry.name}`).sort();
const sources = await Promise.all([...moduleFiles, 'index.html'].map(async file => ({
  file, text: await readFile(new URL(file, root), 'utf8'),
})));
const tableNames = ['I18N', 'dictionaries'];
const tables = [];
const skipped = [];

for (const { file, text } of sources.slice(0, moduleFiles.length)) {
  let exports;
  try {
    exports = await import(new URL(file, root));
  } catch (error) {
    const fallback = extractLiteralTables(text);
    exports = fallback.tables;
    const reason = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).replace(/\s+/g, ' ');
    if (fallback.unsupported.length) {
      skipped.push({ file, reason: `${reason}. Could not extract ${fallback.unsupported.join(', ')} as literal tables.` });
    } else if (!Object.keys(exports).length) {
      skipped.push({ file, reason: `${reason}. No exported table literal found.` });
    }
  }
  for (const name of tableNames) {
    const value = exports[name];
    if (value && typeof value === 'object') {
      // The browser entry point merges feature tables into dictionaries during import.
      const languages = Object.fromEntries(Object.entries(value).map(([lang, entries]) => [lang, { ...entries }]));
      tables.push({ ...languages, file, name });
    }
  }
}

const { errors, warnings, prefixes } = lintI18n({ tables, sources });
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ errors, warnings, skipped, prefixes }, null, 2));
} else {
  for (const [level, issues] of [['error', errors], ['warning', warnings]]) {
    for (const { file, key, message } of issues) console.log(`${level}  ${file}  ${key}  ${message}`);
  }
  for (const { file, reason } of skipped) console.log(`skipped  ${file}  ${reason}`);
  for (const prefix of prefixes) console.log(`prefix  ${prefix}`);
  console.log(`${errors.length} error(s), ${warnings.length} warning(s), ${skipped.length} skipped module(s), ${prefixes.length} dynamic prefix(es)`);
}
process.exitCode = errors.length ? 1 : 0;
