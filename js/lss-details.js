// Display the saved names and settings, without mapping them to O‘ahu computations.
import { mathDefs, measureDefs } from './lss-defs.js';

export const I18N = {
  en: {
    'lss.details.math': 'Math definition saved by the instrument',
    'lss.details.measurements': 'Measurements saved by the instrument',
    'lss.details.operator': 'Operator',
    'lss.details.sources': 'Sources',
    'lss.details.equation': 'Equation',
    'lss.details.stageSetting': 'Stage {stage} · {setting}',
    'lss.details.slot': 'Slot',
    'lss.details.engine': 'Engine',
    'lss.details.view': 'Shown',
  },
  ko: {
    'lss.details.math': '장비에 저장된 수학 트레이스 정의',
    'lss.details.measurements': '장비에 저장된 측정 설정',
    'lss.details.operator': '연산자',
    'lss.details.sources': '소스',
    'lss.details.equation': '수식',
    'lss.details.stageSetting': '{stage}단계 · {setting}',
    'lss.details.slot': '슬롯',
    'lss.details.engine': '측정 엔진',
    'lss.details.view': '표시 여부',
  },
};

/** Read only the fields used by the Traces tab. Display properties alone are not definitions. */
export function savedTraceDefinitions(setup) {
  const math = new Map();
  for (const { name, operators, sources, equation, setup: groups } of mathDefs(setup)) {
    const settings = Object.entries(groups).flatMap(([group, values]) => {
      const stage = group.slice('Operator'.length, -'Setup'.length);
      return Object.entries(values).map(([setting, value]) => ({ stage, setting, value }));
    });
    if (operators.length || sources.length || equation || settings.length) {
      math.set(name, { operators, sources, equation, settings });
    }
  }
  const measurements = measureDefs(setup).slots
    .filter(({ empty, engine, sources }) => !empty && (engine || sources.length))
    .map(({ slot, engine, sources, view }) => ({ slot, engine, sources, view }));
  return { math, measurements };
}

/** Match standard F trace names the same way as mathDefs, including case and leading zeroes. */
export function savedMathDefinition(math, traceName) {
  const match = /^F0*([1-9]\d*)$/i.exec(traceName);
  return match ? math.get(`F${match[1]}`) : undefined;
}
