// Settings shared by the measurement editor and its input validation.
import { PAIR_PARAMS, DEFAULT_PAIR_LEVEL } from './measure-pairs.js';
import { HISTOGRAM_PARAMS, histogramArgs } from './histogram-params.js';
import { parseQuantity } from './trace-editor.js';

export const I18N = {
  en: {
    'measure.source1': 'Source 1',
    'measure.source2': 'Source 2',
    'measure.level': 'Level',
    'measure.levelUnit': 'Level unit',
    'measure.levelPercent': 'Percent of amplitude',
    'measure.levelAbsolute': 'Absolute',
    'measure.slope': 'Slope',
    'measure.rising': 'Rising',
    'measure.falling': 'Falling',
    'measure.hysteresis': 'Hysteresis (percent of amplitude)',
    'measure.skewAtLevel': 'Skew at these levels',
    'measure.byIndex': 'Pair segments by number',
    'measure.byIndexHelp': 'Use only when both sources come from the same acquisitions.',
    'measure.histArg.x': 'Position',
    'measure.histArg.percent': 'Percent',
    'measure.histArg.rank': 'Peak rank',
    'measure.invalidLevel': 'Enter a finite level and a percentage from 0 to 100.',
    'measure.invalidHistArg': 'Enter a finite position, a percentage from 0 to 100, or a whole peak rank of at least 1.',
  },
  ko: {
    'measure.source1': '소스 1',
    'measure.source2': '소스 2',
    'measure.level': '레벨',
    'measure.levelUnit': '레벨 단위',
    'measure.levelPercent': '진폭의 퍼센트',
    'measure.levelAbsolute': '절댓값',
    'measure.slope': '기울기',
    'measure.rising': '상승',
    'measure.falling': '하강',
    'measure.hysteresis': '히스테리시스(진폭의 퍼센트)',
    'measure.skewAtLevel': '이 레벨에서 skew 측정',
    'measure.byIndex': '세그먼트를 번호로 짝짓기',
    'measure.byIndexHelp': '두 소스가 같은 획득에서 왔을 때만 쓰세요.',
    'measure.histArg.x': '위치',
    'measure.histArg.percent': '퍼센트',
    'measure.histArg.rank': '봉우리 순위',
    'measure.invalidLevel': '유한한 레벨과 0부터 100까지의 퍼센트를 입력하세요.',
    'measure.invalidHistArg': '유한한 위치, 0부터 100까지의 퍼센트 또는 1 이상의 정수 순위를 입력하세요.',
  },
};

const pairParam = (param) => Object.hasOwn(PAIR_PARAMS, param) ? PAIR_PARAMS[param] : null;
const usesLevels = (param, skewAtLevel) => Boolean(pairParam(param)?.atLevel || (param === 'skew' && skewAtLevel));
const argField = (param) => Object.hasOwn(HISTOGRAM_PARAMS, param) ? HISTOGRAM_PARAMS[param].field : null;
const percent = (v) => Number.isFinite(v) && v >= 0 && v <= 100;
const number = (v) => String(v ?? '').trim() ? Number(v) : NaN;

export function settingsPatch(f, ctx) {
  const { param } = f;
  const error = (key, field) => ({ error: { key, field } });
  if (pairParam(param)) {
    if (!f.source2) return error('measure.invalidSource', 'source2');
    const skewAtLevel = param === 'skew' && Boolean(f.skewAtLevel), levels = [];
    if (usesLevels(param, skewAtLevel)) {
      for (let i = 0; i < 2; i++) {
        const unit = f[`levelUnit${i}`], slope = f[`slope${i}`];
        const value = unit === 'percent' ? number(f[`level${i}`]) : parseQuantity(f[`level${i}`] ?? '', ctx.vUnits?.[i] ?? '');
        const hysteresis = number(f[`hysteresis${i}`]);
        if (!['percent', 'absolute'].includes(unit) || !['rising', 'falling'].includes(slope) ||
            !Number.isFinite(value) || (unit === 'percent' && !percent(value))) return error('measure.invalidLevel', `level${i}`);
        if (!percent(hysteresis)) return error('measure.invalidLevel', `hysteresis${i}`);
        levels.push({ value, unit, slope, hysteresis });
      }
    }
    const custom = levels.some((l) => Object.keys(l).some((key) => l[key] !== DEFAULT_PAIR_LEVEL[key]));
    return { patch: { source2: f.source2, skewAtLevel, levels: custom ? levels : null,
      pairing: f.byIndex ? 'byIndex' : 'verified' } };
  }
  const field = argField(param);
  if (field && f.histArg?.trim()) {
    const value = field === 'x' ? parseQuantity(f.histArg, ctx.unit ?? '') : number(f.histArg);
    const args = histogramArgs(param, { [field]: value });
    return args ? { patch: { args } } : error('measure.invalidHistArg', 'histArg');
  }
  return { patch: {} };
}

export function settingsMarkup(t, textField) {
  const checkbox = (name, label) =>
    `<label class="trace-editor-check"><input type="checkbox" name="${name}"><span>${label}</span></label>`;
  const levelFields = (i) => `<fieldset class="measure-pair-level"><legend>${t(i ? 'measure.source2' : 'measure.source1')}</legend>
    ${textField(`level${i}`, t('measure.level'))}
    <label><span>${t('measure.levelUnit')}</span><select name="levelUnit${i}">
      <option value="percent">${t('measure.levelPercent')}</option><option value="absolute">${t('measure.levelAbsolute')}</option>
    </select></label>
    <label><span>${t('measure.slope')}</span><select name="slope${i}">
      <option value="rising">${t('measure.rising')}</option><option value="falling">${t('measure.falling')}</option>
    </select></label>
    ${textField(`hysteresis${i}`, t('measure.hysteresis'))}
  </fieldset>`;
  return `<div class="measure-pair" hidden>
    <label><span>${t('measure.source2')}</span><select name="source2"></select></label>
    ${checkbox('skewAtLevel', t('measure.skewAtLevel'))}
    <div class="measure-pair-levels">${levelFields(0)}${levelFields(1)}</div>
    <div class="measure-pair-index">
      ${checkbox('byIndex', t('measure.byIndex'))}
      <p class="trace-editor-hint">${t('measure.byIndexHelp')}</p>
    </div>
  </div>${textField('histArg', '')}`;
}

export function bindMeasureSettings(form, o, resolved, addOption) {
  const { record, t } = o, f = form.elements;
  const pair = form.querySelector('.measure-pair'), levels = form.querySelector('.measure-pair-levels');
  const pairing = form.querySelector('.measure-pair-index'), arg = f.histArg.closest('label');
  const sourceLabel = f.source.closest('label').firstElementChild;
  addOption(f.source2, '', t('measure.chooseSource'));
  for (const { name, label } of o.sources) addOption(f.source2, name, label);
  if (record?.source2 && !resolved) addOption(f.source2, record.source2, t('measure.notInNotebook', { name: record.source2 }));
  f.source2.value = resolved ?? record?.source2 ?? '';
  f.skewAtLevel.checked = record?.skewAtLevel ?? false;
  f.byIndex.checked = record?.pairing === 'byIndex';
  for (let i = 0; i < 2; i++) {
    const level = record?.levels?.[i] ?? DEFAULT_PAIR_LEVEL;
    f[`level${i}`].value = String(level.value);
    f[`levelUnit${i}`].value = level.unit;
    f[`slope${i}`].value = level.slope;
    f[`hysteresis${i}`].value = String(level.hysteresis);
  }
  let field = argField(record?.param), pairPending = false;
  f.histArg.value = record?.args?.[field] ?? '';

  return {
    refresh(source, count) {
      const param = f.param.value, source2 = f.source2.value;
      pair.hidden = !pairParam(param);
      sourceLabel.textContent = t(pair.hidden ? 'measure.source' : 'measure.source1');
      f.skewAtLevel.closest('label').hidden = param !== 'skew';
      levels.hidden = !usesLevels(param, f.skewAtLevel.checked);
      const count2 = !pair.hidden && source2 ? o.segmentsOf(source2) : null;
      pairing.hidden = pair.hidden || !source2 || !(count > 1 && count2 > 1);
      pairPending = !pair.hidden && Boolean(source2) && count !== 1 && count2 !== 1 && (count == null || count2 == null);
      if (!pair.hidden) for (const option of f.source2.options) {
        const blocked = option.value && o.timeSource?.(option.value) === false;
        option.hidden = Boolean(blocked && option.value !== source2);
        option.disabled = option.hidden;
      }
      const next = argField(param);
      if (next !== field) {
        field = next;
        f.histArg.value = record?.args?.[field] ?? '';
      }
      arg.hidden = !field;
      if (field) {
        arg.firstElementChild.textContent = t(`measure.histArg.${field}`);
        arg.lastElementChild.textContent = field === 'x' ? o.unitOf(source) ?? '' : field === 'percent' ? '%' : '';
      }
      return { vUnits: levels.hidden || pair.hidden ? [] : [source, source2].map((name) => o.vUnitOf?.(name) ?? '') };
    },
    fields() {
      return {
        source2: f.source2.value, skewAtLevel: f.skewAtLevel.checked, byIndex: (!pairing.hidden || pairPending) && f.byIndex.checked,
        histArg: f.histArg.value,
        ...Object.fromEntries([0, 1].flatMap((i) => ['level', 'levelUnit', 'slope', 'hysteresis'].map((key) =>
          [key + i, f[key + i].value]))),
      };
    },
  };
}
