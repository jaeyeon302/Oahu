// Function trace validation, reservations and compute lifecycle. The scope owns display state.
import { dependencyOrder, dependents, FC_OPERATORS, fftLengthMode, inspectFcDefinition, isFcName, isFftFc, isIndexedFc, isStreamFc, isSweepFc, nextFcName } from './fc-model.js';
import { createFcTrace } from './fc-trace.js';
import { traceMeta } from './fc-range.js';
import { BUDGET_KEY } from './compute-jobs.js';
import { createAbort, checkAborted } from './range-decode.js';
import { defaultColor, generatedColor } from './colors.js';
import { formatBytes } from './export-dialog.js';
import { detachTraceEdits, followTraces } from './annotate.js';
import { hasOwnAxis, sameUnit, sameWindow } from './zoom.js';
import { FC_WORKER_ERROR } from './fc-compute-client.js';
import { EVENT_FC_OPERATORS } from './fc-event-ui.js';

export const FC_EDITOR_OPS = [
  { group: 'arithmetic', ops: ['sum', 'difference', 'product', 'ratio'] },
  { group: 'functions', ops: ['absolute', 'invert', 'reciprocal', 'square', 'sqrt', 'exp', 'exp10', 'ln', 'log10'] },
  { group: 'scale', ops: ['rescale', 'deskew'] },
  { group: 'samples', ops: ['segment', 'sparse', 'interpolate', 'sinx'] },
  { group: 'calculus', ops: ['derivative', 'integral'] },
  { group: 'filters', ops: ['eres', 'fir', 'iir'] },
  { group: 'savedSegments', ops: ['average', 'envelope'] },
  { group: 'measurements', ops: EVENT_FC_OPERATORS },
  { group: 'comparison', ops: ['correlate'] },
  { group: 'frequency', ops: ['fft', 'fftAverage', 'phaseShift', 'spack'] },
];
const editorOps = new Set(FC_EDITOR_OPS.flatMap(({ ops }) => ops));
const issue = (key, vars = {}) => ({ key, vars });

export function defaultFunctionOperator(op, previous = 'sum') {
  return editorOps.has(op) ? op : previous;
}

export function sortFcNames(list) {
  return [...new Set(list)].filter(isFcName).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
}

export function fcRecordWindow(meta) {
  if (!meta?.count) return null;
  let tStart = Infinity, tEnd = -Infinity;
  for (const { t0, count } of meta.segments?.length ? meta.segments : [meta]) {
    tStart = Math.min(tStart, t0);
    tEnd = Math.max(tEnd, t0 + count * meta.dt);
  }
  return Number.isFinite(tStart) && Number.isFinite(tEnd) && tEnd > tStart ? { tStart, tEnd } : null;
}

export function fcColor(name, used) {
  const start = Number((BigInt(name.slice(2)) - 1n) % 12n);
  const taken = new Set([...used].filter((color) => typeof color === 'string').map((color) => color.toUpperCase()));
  for (let j = 0; j < 12; j++) {
    const color = defaultColor('F' + ((start + j) % 12 + 1));
    if (!taken.has(color.toUpperCase())) return color;
  }
  return generatedColor(name);
}

const metas = new WeakMap();

export function cachedTraceMeta(trace) {
  if (!metas.has(trace)) metas.set(trace, traceMeta(trace));
  return metas.get(trace);
}

export function fcStatusText({ key, vars }, t) {
  if (key !== 'fc.memory') return t(key, vars);
  if (!Number.isFinite(vars.need)) return t('fc.memory-size', vars);
  return t(key, { ...vars, need: formatBytes(vars.need), available: formatBytes(vars.available) });
}

export function createFcAnnouncements(t, render) {
  let latest;
  let text = '';
  const refresh = () => {
    const translated = latest ? fcStatusText(latest.status, t) : '';
    if (translated === text) return;
    text = translated;
    render(text);
  };
  return {
    show(name, status) { latest = { name, status }; refresh(); },
    clear(name) {
      if (latest?.name !== name) return;
      latest = null;
      refresh();
    },
    refresh,
  };
}

/** Stage recipe metadata and the affected display fields as one history command. */
export function planFcAxisEdit(def, changes, host) {
  const before = { def: host.recipe, families: [], annotations: new Map() };
  const after = { def, families: [], annotations: new Map() };
  const axes = new Set();
  for (const { name, old, meta } of changes) {
    const axisChanges = old && !sameUnit(old.hUnit, meta.hUnit);
    const frameChanges = old && old.vUnit !== meta.vUnit;
    const record = fcRecordWindow(meta);
    const previous = host.recordOf(name);
    const displays = host.familyOf(name).map((member) => [member, host.displayOf(member)]);
    before.families.push({ name, meta: old, record: previous, unit: old?.hUnit, claim: host.claimOf(name), displays });
    const next = displays.map(([member, { window, home, frame }]) => {
      if (axisChanges) {
        axes.add(member);
        window = hasOwnAxis(meta.hUnit) ? record : null;
        // A Zc without an explicit zoom-area home uses the current whole record.
        home = member === name ? window : null;
      } else if (member === name && hasOwnAxis(meta.hUnit) && (!home || sameWindow(home, previous))) {
        home = record;
      }
      return [member, { window, home, frame: frameChanges ? null : frame }];
    });
    after.families.push({ name, meta, record, unit: meta.hUnit, displays: next, resetFrame: frameChanges });
  }

  if (!axes.size) return { before, after };
  const panes = new Map(host.panes().map((pane) => [pane.index, pane]));
  const changedAnchors = (item) => new Set([item.at, item.from, item.to]
    .map((point) => point?.space === 'data' ? point.trace : point?.window).filter((name) => axes.has(name)));
  const views = new Map();
  for (const item of host.annotations()) {
    if (item.kind === 'scopelabel' && item.t !== null && axes.has(item.trace)) {
      before.annotations.set(item.id, item);
      after.annotations.set(item.id, { ...item, t: null });
      continue;
    }
    const names = changedAnchors(item);
    if (!names.size) continue;
    let placed = followTraces(item, panes);
    for (const name of names) {
      if (!views.has(name)) views.set(name, host.anchorViewOf(name, axes));
      const [edit] = detachTraceEdits([placed], name, views.get(name));
      if (edit?.patch) placed = { ...placed, ...edit.patch };
    }
    before.annotations.set(item.id, item);
    after.annotations.set(item.id, placed);
  }
  return { before, after };
}

function runError(error, name) {
  if (error?.key === BUDGET_KEY) return { ...issue('fc.memory', {
    name, need: error.vars.bytes, available: error.vars.available,
  }), work: true };
  if (typeof error?.key === 'string' && (error.key.startsWith('fc.') || error.key.startsWith('fcEditor.'))) {
    return issue(error.key, { name, ...error.vars });
  }
  if (!error?.key) console.warn('Function trace calculation failed', error);
  return issue('fc.failed', { name });
}

/** Resolve a zoom alias to the whole record it displays. */
export function fcSource(name, zooms) {
  const seen = new Set();
  while (typeof name === 'string' && Object.hasOwn(zooms, name)) {
    if (seen.has(name)) return null;
    seen.add(name);
    name = zooms[name].source;
  }
  return name;
}

export function orderedFcDependents(defs, name, zooms) {
  const children = new Set(dependents(defs, name, zooms));
  return dependencyOrder(defs, zooms).map((def) => def.name).filter((n) => children.has(n));
}

/** One current run for each Fc. Drop descendants before their tiles lose access to a parent. */
export function createFcRuns(host) {
  const runs = new Map();
  let revision = 0;

  function start(name, def = host.defs()[name], { onPlanned, replacement } = {}) {
    const ctl = createAbort();
    const run = { ctl, revision: ++revision, busy: true, result: null, error: null, reserved: false };
    if (!replacement) {
      drop(name);
      runs.set(name, run);
    }
    const signal = replacement?.signal;
    const cancelAdmission = () => ctl.abort();
    signal?.addEventListener?.('abort', cancelAdmission);
    if (signal?.aborted) cancelAdmission();
    const current = () => runs.get(name) === run;
    let resolvePlanned;
    const planned = new Promise((resolve) => { resolvePlanned = resolve; });
    const done = Promise.resolve().then(async () => {
      if (!def) return null;
      checkAborted(ctl.signal);
      if (current()) host.onProgress(name, 0);
      const sources = new Map();
      const roots = new Map();
      for (const source of def.sources) {
        if (sources.has(source)) continue;
        const root = fcSource(source, host.zooms());
        const computed = Object.hasOwn(host.defs(), root);
        const value = computed ? await ensure(root) : await readBase(root, def.op);
        checkAborted(ctl.signal);
        if (!value) {
          if (computed) run.blockedOn = root;
          if (computed && runs.get(root)?.error?.key === FC_WORKER_ERROR) throw issue(FC_WORKER_ERROR, { name });
          throw issue(computed ? 'fc.source' : 'fc.source-read', { name, source });
        }
        roots.set(source, { root, computed });
        sources.set(source, value);
      }
      const checkSources = () => {
        for (const [source, { root, computed }] of roots) {
          if (fcSource(source, host.zooms()) !== root ||
              (computed && runs.get(root)?.result !== sources.get(source))) {
            throw issue('fc.source', { name, source });
          }
        }
      };
      const result = await createFcTrace(def, sources, {
        budget: host.pool, workBudget: host.workBudget, signal: ctl.signal, tiled: true,
        computeClient: host.computeClient, revision: run.revision,
        replacement: replacement && {
          credit() {
            checkSources();
            const affected = replacement.check();
            return affected.reduce((sum, n) => sum + (runs.get(n)?.result?.releasableBytes ?? 0), 0);
          },
          release: () => invalidate(name),
        },
        onPlanned: (plan) => {
          if (replacement) replacement.commit(() => {
            signal?.removeEventListener?.('abort', cancelAdmission);
            runs.set(name, run);
            host.onProgress(name, 0);
          });
          else checkSources();
          run.reserved = true;
          onPlanned?.(plan);
          resolvePlanned(plan);
        },
        onProgress: (done, total) => { if (current()) host.onProgress(name, total ? done / total : 1); },
        onTileWorkReleased: host.onWorkReleased,
        onStorageReleased: host.onReleased,
        onUpdate: () => { if (current()) host.onUpdate?.(); },
        onTileReady: () => {
          if (!current()) return;
          if ((isFftFc(def.op) || isIndexedFc(def.op)) && run.tileError?.key === 'fc.memory') {
            run.tileError = null;
            host.onTileError?.(name, { key: 'fc.ready', vars: { name } });
          }
        },
        onReadError(error) {
          if (!current()) return;
          if (isFftFc(def.op) || isIndexedFc(def.op) || def.op === 'eres' || isStreamFc(def.op)) {
            run.tileError = error?.key === FC_WORKER_ERROR
              ? issue(FC_WORKER_ERROR, { name }) : error?.key === BUDGET_KEY && (isFftFc(def.op) || isIndexedFc(def.op))
                ? runError(error, name) : issue('fc.read-result', { name });
            host.onTileError?.(name, run.tileError);
          }
          if (error?.key !== FC_WORKER_ERROR && error?.key !== BUDGET_KEY) host.onReadError?.(error);
          host.onUpdate?.();
        },
      });
      if (result.code) throw issue(result.code, { name, need: result.need, available: result.available });
      if (!current()) {
        result.dispose?.();
        return null;
      }
      run.result = result;
      run.busy = false;
      host.onDone(name, result);
      return result;
    }).catch((error) => {
      if ((!current() && (!replacement || run.reserved)) || error?.name === 'AbortError') return null;
      run.error = runError(error, name);
      run.busy = false;
      if (current()) host.onFail(name, run.error);
      return null;
    }).finally(() => {
      run.busy = false;
      signal?.removeEventListener?.('abort', cancelAdmission);
      resolvePlanned(null);
      if (run.reserved && (!current() || (!run.result && run.error?.key !== 'fc.memory'))) host.onReleased?.();
      else if (run.result && current()) host.onWorkReleased?.();
    });
    run.done = done;
    return { planned, done, error: () => run.error, cancel: () => { if (current()) drop(name); } };
  }

  const readBase = (name, op) => (isFftFc(op) && host.fftSourceData ? host.fftSourceData : host.sourceData)(name);

  async function admitEdit(def, replacement) {
    const run = start(def.name, def, { replacement });
    if (!await run.planned) throw run.error() ?? issue('fcEditor.cancelled', { name: def.name });
  }

  function ensure(name) {
    return runs.get(name)?.done ?? (Object.hasOwn(host.defs(), name) ? start(name).done : Promise.resolve(null));
  }

  function drop(name) {
    const run = runs.get(name);
    if (!run) return;
    runs.delete(name);
    run.ctl.abort();
    host.onDetach(name);
    run.result?.dispose();
  }

  function invalidate(name) {
    const children = orderedFcDependents(host.defs(), name, host.zooms());
    for (const child of [...children].reverse()) drop(child);
    drop(name);
    return children;
  }

  function retryMemory({ workOnly = false } = {}) {
    const again = new Set();
    for (const [name, { error }] of runs) {
      if (error?.key === 'fc.memory' && (!workOnly || error.work)) again.add(name);
    }
    for (const name of again) {
      for (const child of orderedFcDependents(host.defs(), name, host.zooms())) {
        if (again.has(runs.get(child)?.blockedOn)) again.add(child);
      }
    }
    for (const name of [...again].reverse()) drop(name);
    return [...again];
  }

  function dropLostRanges(name) {
    const defs = host.defs();
    const zooms = host.zooms();
    const pending = [name];
    const checked = new Set();
    const lost = new Set();
    while (pending.length) {
      const next = pending.pop();
      if (checked.has(next)) continue;
      checked.add(next);
      if (runs.get(next)?.result?.needsRebuild?.()) lost.add(next);
      for (const source of defs[next]?.sources ?? []) pending.push(fcSource(source, zooms));
    }
    if (!lost.size) return false;
    const ordered = dependencyOrder(defs, zooms);
    for (const { name, sources } of ordered) {
      if (sources.some((source) => lost.has(fcSource(source, zooms)))) lost.add(name);
    }
    for (const { name } of ordered.reverse()) if (lost.has(name)) drop(name);
    return true;
  }

  return {
    start, ensure, drop, retryMemory, admitEdit,
    workAvailable: () => host.workBudget.available,
    result: (name) => runs.get(name)?.result ?? null,
    error: (name) => {
      const run = runs.get(name);
      const error = run?.error ?? run?.tileError;
      return error ? issue(error.key, error.vars) : null;
    },
    busy: (name) => runs.get(name)?.busy ?? false,
    revision: (name) => runs.get(name)?.revision ?? 0,
    retryWorker(name) {
      if (dropLostRanges(name)) return true;
      let run = runs.get(name);
      while (run?.blockedOn) {
        name = run.blockedOn;
        run = runs.get(name);
      }
      if (run?.error?.key === FC_WORKER_ERROR ||
          (run?.tileError?.key === FC_WORKER_ERROR && isStreamFc(host.defs()[name]?.op))) {
        for (const child of orderedFcDependents(host.defs(), name, host.zooms()).reverse()) drop(child);
        drop(name);
      } else if (run?.tileError) {
        run.tileError = null;
        run.result?.trace.retryTiles();
      } else return false;
      return true;
    },
    invalidate,
    dispose() {
      const ordered = dependencyOrder(host.defs(), host.zooms()).map((def) => def.name);
      for (const name of [...ordered.reverse(), ...runs.keys()]) drop(name);
    },
  };
}

const equalList = (a, b, equal) => a.length === b.length && a.every((value, i) => equal(value, b[i]));
const equalSection = (a, b) => equalList(a.a, b.a, Object.is) && equalList(a.b, b.b, Object.is);

export function sameRecipe(a, b) {
  return a.op === b.op && a.sources.length === b.sources.length && a.sources.every((s, i) => s === b.sources[i]) &&
    Object.entries(FC_OPERATORS[a.op].params).every(([key, { default: value, type }]) => {
      if (key === 'lengthMode') return fftLengthMode(a.params) === fftLengthMode(b.params);
      const left = a.params?.[key] ?? value;
      const right = b.params?.[key] ?? value;
      if (type === 'numbers') return equalList(left, right, Object.is);
      if (type === 'sections') return equalList(left, right, equalSection);
      return left === right;
    });
}

function copyCoefficients(params, max) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params;
  const copy = { ...params };
  for (const key of ['a', 'b']) if (Array.isArray(copy[key])) copy[key] = copy[key].slice(0, max + 1);
  return copy;
}

function copyRequest(recipe) {
  const { op, sources } = recipe ?? {};
  let params = recipe?.params;
  if (op === 'fir' || op === 'iir') {
    const schema = FC_OPERATORS[op].params;
    params = copyCoefficients(params, schema.b.maxLength);
    if (op === 'iir' && Array.isArray(params?.sections)) {
      params.sections = params.sections.slice(0, schema.sections.maxLength + 1)
        .map((section) => copyCoefficients(section, schema.b.maxLength));
    }
  } else if (params && typeof params === 'object' && !Array.isArray(params)) params = { ...params };
  return { op, sources: Array.isArray(sources) ? [...sources] : sources, params };
}

export function freezeRecipe(def) {
  const params = {};
  for (const [key, { default: value, type }] of Object.entries(FC_OPERATORS[def.op].params)) {
    const raw = def.params?.[key];
    if (!Object.hasOwn(def.params ?? {}, key) || raw === value) continue;
    params[key] = type === 'numbers' ? Object.freeze([...raw])
      : type === 'sections' ? Object.freeze(raw.map(({ a, b }) =>
        Object.freeze({ b: Object.freeze([...b]), a: Object.freeze([...a]) }))) : raw;
  }
  if (isFftFc(def.op)) params.lengthMode = fftLengthMode(def.params);
  return Object.freeze({ name: def.name, op: def.op, sources: Object.freeze([...def.sources]),
    params: Object.freeze(params) });
}

/** Validation and the async side of create/edit; the host records synchronous history steps. */
export function createFcCommands(host, runs) {
  let pending = null;
  const edits = new Map();
  const nextName = () => nextFcName(host.takenNames());
  const cancelled = (name) => issue('fcEditor.cancelled', { name });
  const refuse = (problem) => ({ issue: problem, text: fcStatusText(problem, host.t) });

  const fftSources = new Map();
  const sourceMeta = (name) => {
    const source = host.state.data[name] ?? fftSources.get(name);
    return source ? cachedTraceMeta(source) : null;
  };

  function context() {
    const { fc: defs, zoom: zooms } = host.state;
    const traces = Object.fromEntries(host.baseNames.flatMap((n) => {
      const meta = sourceMeta(n);
      return meta ? [[n, meta]] : [];
    }));
    return { defs, zooms, traces, takenNames: host.takenNames() };
  }

  function describe(def, ctx = context()) {
    return inspectFcDefinition(def, ctx, { provenance: true });
  }

  function check(recipe, edit, name = edit ?? nextName()) {
    const { fc: defs, zoom: zooms, data, failed } = host.state;
    const def = { ...recipe, name };
    const output = (issues, meta = null, changes = []) => ({
      issues, infos: meta?.source2Resampled ? [issue('fc.source2-resampled')] : [],
      meta, changes, loadingNames: [], loading: null,
    });
    if (!editorOps.has(def.op) && !(edit && isSweepFc(def.op) && defs[edit]?.op === def.op)) {
      return output([issue('fc.operator', { name, op: def.op ?? '' })]);
    }
    if (edit && !Object.hasOwn(defs, edit)) return output([issue('fc.source', { name, source: edit })]);

    const visited = new Set();
    const roots = new Set();
    const stack = Array.isArray(def.sources) ? [...def.sources] : [];
    while (stack.length) {
      const root = fcSource(stack.pop(), zooms);
      if (typeof root !== 'string' || visited.has(root)) continue;
      visited.add(root);
      if (Object.hasOwn(defs, root)) stack.push(...defs[root].sources);
      else if (host.baseNames.includes(root)) roots.add(root);
    }
    const fft = isFftFc(def.op) && host.fftSourceData;
    const unread = [...roots].find((n) => fft ? !data[n] && fftSources.get(n) === null : failed[n]);
    if (unread) return output([issue('fc.source-read', { name, source: unread })]);
    const loadingNames = [...roots].filter((n) => !data[n] && !(fft && fftSources.has(n)));
    if (loadingNames.length) {
      const read = fft ? async (n) => { fftSources.set(n, await host.fftSourceData(n)); } : host.sourceData;
      return { ...output([]), loadingNames, loading: Promise.all(loadingNames.map(read)) };
    }

    const ctx = context();
    const { meta, errors } = describe(def, ctx);
    if (!meta) return output(errors);
    const empty = (n, recipe) => issue(recipe.op === 'derivative' ? 'fcEditor.stream.short'
      : recipe.op === 'integral' && recipe.params?.start != null ? 'fcEditor.stream.noStart'
      : isSweepFc(recipe.op) ? 'fcEditor.stream.noOverlap' : 'fc.empty', { name: n });
    if (!meta.count) return output([empty(name, def)]);
    if (!edit) return output([], meta);

    const graph = { ...defs, [name]: def };
    const changes = [];
    for (const n of [name, ...orderedFcDependents(graph, name, zooms)]) {
      const old = host.meta(n);
      const info = n === name ? { meta, errors } : describe(defs[n], { ...ctx, defs: graph });
      const failure = info.errors[0] ?? (!info.meta?.count ? empty(n, n === name ? def : defs[n]) : null);
      if (failure) return output([issue('fcEditor.breaksDependent', {
        name, dependent: n, reason: fcStatusText(failure, host.t),
      })]);
      changes.push({ name: n, old, meta: info.meta });
    }
    return output([], meta, changes);
  }

  // An editor cancel only acts on its own operation, including one still loading notebook traces.
  function cancel(token = pending?.token) {
    if (!pending || pending.token !== token) return;
    pending.cancelled = true;
    if (!pending.committed) pending.run?.cancel();
    pending = null;
  }

  async function create(recipe, { pane, token = {} } = {}) {
    recipe = copyRequest(recipe);
    cancel();
    const request = { token };
    pending = request;
    let name = nextName();
    const active = () => pending === request && !request.cancelled && !host.disposed();
    try {
      let checked = check(recipe, null, name);
      while (checked.loading && active()) {
        await checked.loading;
        name = nextName();
        if (active()) checked = check(recipe, null, name);
      }
      if (!active()) return refuse(cancelled(name));
      if (checked.issues.length) return refuse(checked.issues[0]);
      const def = freezeRecipe({ ...recipe, name });
      request.run = runs.start(name, def, { onPlanned: () => {
        if (!active()) throw cancelled(name);
        if (nextName() !== name) throw issue('fc.collision', { name });
        const current = check(def, null, name);
        if (current.loading || current.issues.length) {
          throw current.issues[0] ?? issue('fc.source', { name, source: def.sources[0] });
        }
        host.commitCreate(def, current.meta, pane);
        request.committed = true;
      } });
      await request.run.planned;
      if (request.committed) return { name };
      if (!active()) return refuse(cancelled(name));
      const error = runs.error(name) ?? issue('fc.failed', { name });
      request.run.cancel();
      return refuse(error);
    } finally {
      if (pending === request) pending = null;
    }
  }

  async function edit(name, recipe, { signal } = {}) {
    if (typeof name !== 'string') name = '';
    if (!Object.hasOwn(host.state.fc, name)) {
      return refuse(issue('fc.source', { name, source: name }));
    }
    const before = host.state.fc[name];
    recipe = copyRequest(recipe);
    const request = {};
    edits.set(name, request);
    const active = () => edits.get(name) === request && !signal?.aborted &&
      !host.disposed() && host.state.fc[name] === before;
    try {
      let checked = check(recipe, name);
      while (checked.loading && active()) {
        await checked.loading;
        if (active()) checked = check(recipe, name);
      }
      if (!active()) return refuse(cancelled(name));
      if (checked.issues.length) return refuse(checked.issues[0]);
      const def = freezeRecipe({ ...recipe, name });
      if (sameRecipe(before, def)) return { ok: true };
      if ([def.op, before.op].some((op) => isFftFc(op) || isIndexedFc(op))) {
        const graph = checked.changes.map(({ name }) => host.state.fc[name]);
        try {
          await runs.admitEdit(def, {
            signal,
            check() {
              if (!active()) throw cancelled(name);
              checked = check(def, name);
              if (checked.issues.length) throw checked.issues[0];
              if (checked.loading || graph.length !== checked.changes.length ||
                  checked.changes.some(({ name }, i) => host.state.fc[name] !== graph[i])) throw cancelled(name);
              return checked.changes.map(({ name }) => name);
            },
            commit: (install) => host.commitEdit(def, checked.changes, install),
          });
          return { ok: true };
        } catch (error) {
          return refuse(active() ? runError(error, name) : cancelled(name));
        }
      }
      host.commitEdit(def, checked.changes);
      return { ok: true };
    } finally {
      if (edits.get(name) === request) edits.delete(name);
    }
  }

  return { check, describe, sourceMeta, create, edit, cancel, cancelEdit: (name) => edits.delete(name), nextName };
}
