// Lay out the live measurements as part of an exported scope image. Canvas coordinates use CSS
// pixels until the final draw so the same layout works at any PNG pixel ratio.
import { ICON_SHAPES, ROW_LABELS, STAT_ROWS } from './measure-table.js';

const FAMILY = '"Pretendard Variable", "Helvetica Neue", Arial, sans-serif';
export const DEFAULT_STYLE = Object.freeze({
  background: '#FFFFFF', frame: '#E6E6E6', text: '#000000', muted: '#666666',
  font: `400 15px ${FAMILY}`, cornerFont: `700 15px ${FAMILY}`, fontPx: 15, lineH: 18,
  padX: 6, padY: 1, labelEm: 5.2, colEm: 4.5, icon: 12,
  noteFont: '400 12px "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  noteLine: 16, notePadX: 6, notePadBottom: 3,
});

export function imageGrid(model) {
  const rows = ['value', ...(model.stats ? STAT_ROWS : [])];
  return {
    note: [model.settingsNote, model.statusNote ?? model.note].filter(Boolean).join('\n'),
    labels: [ROW_LABELS.corner, ...rows.map((key) => ROW_LABELS[key] ?? key), ROW_LABELS.status],
    columns: model.columns.map((column) => ({
      head: column.head,
      cells: rows.map((row) => column.empty ? '' : column.stale ? '---' : column.cells?.[row] ?? '---'),
      icon: column.empty ? null : column.stale ? 'busy' : column.status?.icon ?? null,
    })),
  };
}

function prefixFit(chars, limit, measure, tail = '') {
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(chars.slice(0, mid).join('') + tail) <= limit) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function fitHead(text, width, measure) {
  if (measure(text) <= width) return text;
  const chars = Array.from(text);
  const cut = prefixFit(chars, width, measure, '…');
  return cut ? chars.slice(0, cut).join('') + '…' : measure('…') <= width ? '…' : '';
}

/** Keep every note line, including a word that must be broken to fit. */
function wrapNote(text, width, measure) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/u).filter(Boolean)) {
      const candidate = line ? line + ' ' + word : word;
      if (measure(candidate) <= width) { line = candidate; continue; }
      if (line) lines.push(line);
      const chars = Array.from(word);
      while (chars.length && measure(chars.join('')) > width) {
        lines.push(chars.splice(0, Math.max(1, prefixFit(chars, width, measure))).join(''));
      }
      line = chars.join('');
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Equal-width columns grouped into bands, each with its own headings and row labels. */
export function layoutMeasureImage(grid, width, measure, style = DEFAULT_STYLE) {
  const { columns, labels } = grid;
  const { font, cornerFont, fontPx, padX, padY, lineH, noteFont, notePadX, noteLine, notePadBottom } = style;
  const rowH = lineH + 2 * padY;
  const labelW = Math.max(style.labelEm * fontPx, ...labels.map((label, i) => measure(label, i ? font : cornerFont) + 2 * padX));
  const available = Math.max(1, width - labelW);
  let floorW = style.colEm * fontPx, headW = 0;
  for (const { head, cells } of columns) {
    headW = Math.max(headW, measure(head, font) + 2 * padX);
    for (const cell of cells) floorW = Math.max(floorW, measure(cell, font) + 2 * padX);
  }
  const perBand = Math.max(1, Math.floor(available / Math.min(available, Math.max(floorW, headW))));
  const colW = Math.max(floorW, available / Math.max(1, Math.min(perBand, columns.length)));
  const heads = columns.map(({ head }) => fitHead(head, colW - 2 * padX, (text) => measure(text, font)));
  const bandHeight = 1 + labels.length * rowH;
  const bands = [];
  for (let at = 0; at < columns.length; at += perBand) {
    const cols = Array.from({ length: Math.min(perBand, columns.length - at) }, (_, i) => at + i);
    bands.push({ y: bands.length * bandHeight, cols });
  }
  const note = wrapNote(grid.note ?? '', Math.max(1, width - 2 * notePadX), (text) => measure(text, noteFont));
  const noteY = bands.length * bandHeight;
  return { width, height: noteY + note.length * noteLine + (note.length ? notePadBottom : 0),
    labelW, colW, rowH, heads, bands, note, noteY };
}

function line(ctx, value, x, top, height, font, fontPx, color, align) {
  if (!value) return;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const box = ctx.measureText('Hg');
  const ascent = box.fontBoundingBoxAscent ?? box.actualBoundingBoxAscent ?? .8 * fontPx;
  const descent = box.fontBoundingBoxDescent ?? box.actualBoundingBoxDescent ?? .2 * fontPx;
  ctx.fillText(value, x, top + (height - ascent - descent) / 2 + ascent);
}

const glyphs = { ok: '✓', warn: '!', busy: '…', off: '⊘' };

function drawIcon(ctx, kind, right, top, rowH, style) {
  const parts = ICON_SHAPES[kind];
  if (!parts) return;
  const size = Math.min(style.icon, rowH);
  if (typeof Path2D !== 'function') {
    line(ctx, glyphs[kind], right, top, rowH, style.font, style.fontPx,
      parts[0].stroke ?? parts[0].fill, 'right');
    return;
  }
  ctx.save();
  try {
    ctx.translate(right - size, top + (rowH - size) / 2);
    ctx.scale(size / 12, size / 12);
    for (const { d, cx, cy, r, fill, stroke, width, lineCap, lineJoin } of parts) {
      const path = new Path2D(d ?? '');
      if (r !== undefined) path.arc(cx, cy, r, 0, Math.PI * 2);
      if (fill && fill !== 'none') { ctx.fillStyle = fill; ctx.fill(path); }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width ?? 1;
        ctx.lineCap = lineCap ?? 'butt';
        ctx.lineJoin = lineJoin ?? 'miter';
        ctx.stroke(path);
      }
    }
  } finally { ctx.restore(); }
}

export function drawMeasureImage(ctx, grid, layout, style = DEFAULT_STYLE, { x = 0, y = 0, scale = 1 } = {}) {
  const { font, cornerFont, fontPx, lineH, padX, padY, text, muted, noteFont, noteLine, notePadX } = style;
  const { width, height, labelW, colW, rowH, heads, bands, note, noteY } = layout;
  ctx.save();
  try {
    ctx.scale(scale, scale);
    ctx.translate(x, y);
    ctx.fillStyle = style.background;
    ctx.fillRect(0, 0, width, height);
    for (const band of bands) {
      ctx.fillStyle = style.frame;
      ctx.fillRect(0, band.y, width, 1);
      const first = band.y + 1;
      for (const [row, label] of grid.labels.entries()) {
        line(ctx, label, padX, first + row * rowH + padY, lineH, row ? font : cornerFont, fontPx, text, 'left');
      }
      for (const [pos, index] of band.cols.entries()) {
        const { cells, icon } = grid.columns[index];
        const right = labelW + (pos + 1) * colW - padX;
        line(ctx, heads[index], right, first + padY, lineH, font, fontPx, text, 'right');
        for (const [row, value] of cells.entries()) {
          line(ctx, value, right, first + (row + 1) * rowH + padY, lineH, font, fontPx, text, 'right');
        }
        drawIcon(ctx, icon, right, first + (grid.labels.length - 1) * rowH, rowH, style);
      }
    }
    for (const [i, text] of note.entries()) {
      line(ctx, text, notePadX, noteY + i * noteLine, noteLine, noteFont, noteLine, muted, 'left');
    }
    return height;
  } finally { ctx.restore(); }
}

const FONT_SAMPLE = 'Measure value mean min max sdev num status P1:- - -(Ia) 0123456789.,-−µmkMGnp VAsHzΩ% 측정값 세그먼트';

export function measureStyle(host) {
  const get = (node) => node && host.ownerDocument.defaultView?.getComputedStyle(node);
  const root = get(host);
  const cell = get(host.querySelector('tbody td'));
  const corner = get(host.querySelector('.measure-corner'));
  const note = get(host.querySelector('.scope-measure-note') ?? host.querySelector('.scope-measure-tip'));
  const length = (value, fallback) => Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback;
  const font = (s, fallback) => s?.fontSize && s.fontFamily
    ? `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}` : fallback;
  const color = (value, fallback) => !value || value === 'transparent' || /rgba\([^)]*,\s*0\s*\)/.test(value) ? fallback : value;
  const d = DEFAULT_STYLE;
  return { ...d, background: color(root?.backgroundColor, d.background), frame: color(root?.borderTopColor, d.frame),
    text: color(root?.color, d.text), muted: color(note?.color, d.muted),
    font: font(cell, d.font), cornerFont: font(corner, d.cornerFont), noteFont: font(note, d.noteFont),
    fontPx: length(cell?.fontSize, d.fontPx), lineH: length(cell?.lineHeight, d.lineH),
    padX: length(cell?.paddingLeft, d.padX), padY: length(cell?.paddingTop, d.padY),
    noteLine: length(note?.lineHeight, d.noteLine) };
}

export async function prepareMeasureImage(table, host, { wait = 3000 } = {}) {
  await table.settled({ timeout: wait }).catch(() => false);
  if (!table.shown()) return null;
  const style = measureStyle(host), doc = host.ownerDocument;
  await Promise.all([style.font, style.cornerFont, style.noteFont].map((font) =>
    doc.fonts?.load(font, FONT_SAMPLE).catch(() => null)));
  const ctx = doc.createElement('canvas').getContext('2d');
  if (!ctx) return null;
  return { style, measure: (text, font) => { ctx.font = font; return ctx.measureText(text).width; } };
}
