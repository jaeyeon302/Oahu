// The compute runner and trace memory pool report the same translatable admission error.
export const BUDGET_KEY = 'compute.memory-budget';

export function budgetError(bytes, available) {
  return Object.assign(new Error(BUDGET_KEY), { key: BUDGET_KEY, vars: { bytes, available } });
}
