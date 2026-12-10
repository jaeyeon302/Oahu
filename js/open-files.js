// Opening files: which of several dropped or picked files to open, and unique trace names for the
// notebook built from them. DOM-free (file objects only need a name).

const isTrcName = (name) => /\.trc$/i.test(name);
const isLnbName = (name) => /\.lnb$/i.test(name);

/**
 * The files to open of several dropped or picked together: the first notebook (.lnb), else every
 * .trc file (they open together), else the first file (opening it says what it is).
 * @template {{name:string}} F
 * @param {F[]} files
 * @returns {F[]}
 */
export function chooseFiles(files) {
  const lnb = files.find((f) => isLnbName(f.name));
  if (lnb) return [lnb];
  const trc = files.filter((f) => isTrcName(f.name));
  return trc.length ? trc : files.slice(0, 1);
}

/**
 * Why some of `files` were not opened (`chosen`: chooseFiles), or null when all of them were:
 * 'other' when the chosen files are notebooks or .trc files and none left out is (main.js
 * error.otherFiles), else 'notebook': only one notebook, or one file of an unknown kind, opens
 * (error.oneFile).
 * @param {{name:string}[]} files
 * @param {{name:string}[]} chosen
 * @returns {'other'|'notebook'|null}
 */
export function skippedReason(files, chosen) {
  if (chosen.length >= files.length) return null;
  const known = (f) => isLnbName(f.name) || isTrcName(f.name);
  const skipped = files.filter((f) => !chosen.includes(f));
  return chosen.every(known) && !skipped.some(known) ? 'other' : 'notebook';
}

/**
 * A notebook's trace entries with unique trace names (the file name without ".trc", which the
 * scope view, sessions and exports use as the key of a trace): a second "C1.trc" becomes
 * "C1 (2).trc", a third "C1 (3).trc", with a number no other trace has. A renamed entry is a copy
 * that keeps its own file name as `originalFilename` (Save ▸ Data ▸ original files writes that).
 * Entries with unique names are returned as they are, in the same order.
 * @param {import('./types.js').LnbEntry[]} traces
 * @returns {{traces: import('./types.js').LnbEntry[], renamed: string[]}}  renamed: the new trace names
 */
export function uniqueTraceNames(traces) {
  const nameOf = (entry) => entry.filename.replace(/\.trc$/i, '');
  const taken = new Set(traces.map(nameOf));
  const seen = new Set();
  const renamed = [];
  const out = traces.map((entry) => {
    const name = nameOf(entry);
    if (!seen.has(name)) {
      seen.add(name);
      return entry;
    }
    let k = 2;
    while (taken.has(`${name} (${k})`)) k++;
    const unique = `${name} (${k})`;
    taken.add(unique);
    seen.add(unique);
    renamed.push(unique);
    return { ...entry, filename: unique + entry.filename.slice(name.length), originalFilename: entry.filename };
  });
  return { traces: out, renamed };
}
