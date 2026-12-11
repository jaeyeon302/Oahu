// Budget and tile keys for bounded Fc Pane alignment.
export function reservePaneSamples(pool, planOf, cap, bytesFor, minimum) {
  for (;;) {
    const plan = planOf(cap);
    const bytes = bytesFor(plan);
    if (!pool || !plan.count) return { plan, token: null };
    if (Number.isSafeInteger(bytes) && bytes <= pool.available && plan.count >= Math.min(minimum, plan.total)) {
      return { plan, token: pool.reserve(bytes) };
    }
    if (plan.count <= minimum || cap <= minimum) return null;
    cap = Math.max(minimum, Math.floor(plan.count / 2));
  }
}

export function paneTileKey(plan) {
  return plan?.spans.map((span) => {
    if (!span || span.wide) return '';
    const { trace, start, end } = span;
    return trace.rawTiles?.rangeKey?.(start, end) ?? '';
  }).join('|') ?? '';
}

export function paneReadBytes(plan) {
  return Math.max(0, ...plan.spans.map((span) => {
    if (!span || span.wide || span.trace.resident || !span.trace.rawTiles) return 0;
    const { start, end, trace } = span;
    const samples = trace.header === null ? Math.min(65536, end - start) : end - start;
    const width = trace.sampleBytes ?? (trace.header?.word ? 2 : 1);
    // A tiled Fc can hold a packed range and a conversion buffer at once.
    return samples * width * (trace.header === null ? 2 : 1);
  }));
}

export function fcAxisNotes(names, statusOf, t, loaded) {
  const notes = [];
  for (const name of new Set(names)) {
    const status = statusOf?.(name);
    if (!status) continue;
    const key = status.format === 'complex' ? 'xy.fcRealAxis' : status.format === 'envelope' ? 'xy.fcFloorAxis' : null;
    if (key) notes.push(t(key, { name }));
    if (status.error) notes.push(t('xy.fcFailed', { name }));
    else if (status.busy || !loaded(name)) notes.push(t('xy.fcWorking', { name }));
  }
  return notes;
}
