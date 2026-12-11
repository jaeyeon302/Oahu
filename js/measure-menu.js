// Actions on the measurement column headers.
import { createMenus } from './menu.js';
import { isFcName } from './fc-model.js';
import { EVENT_PARAMS } from './measure-params.js';
import { timeSource } from './measure-pairs.js';

const OPS = ['trend', 'track', 'histogram'];

export function eventMenuState(col, readSource, ctx, busy) {
  const all = (key, vars) => Object.fromEntries(OPS.map((op) => [op, { key, vars }]));
  if (busy) return all('fc.events.counting', busy);
  if (!Object.hasOwn(EVENT_PARAMS, col.param)) return all('measure.menu.notAvailable');
  const source = readSource();
  if (isFcName(source.src ?? (source.name && ctx.sourceOf(source.name)))) return all('measure.menu.notAvailable');
  if (source.status) {
    const prefix = source.status === 'no-source' ? 'measure' : 'compute';
    return all(`${prefix}.status.${source.status}`, source.vars);
  }
  const { kind } = EVENT_PARAMS[col.param];
  if (kind !== 'scalar' && !timeSource(source, ctx)) return all('measure.menu.needsTime');
  return { trend: null, histogram: null, track: kind === 'event' ? null : { key: 'measure.menu.needsEvents' } };
}

export function createMeasureMenus(host, headers, { t, state, onEdit, onMakeFc }) {
  if (!headers.length) return null;
  const doc = host.ownerDocument;
  const entries = headers.map(({ button, slot }) => {
    const menu = doc.createElement('div');
    menu.className = 'measure-head-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-labelledby', button.id);
    const items = [...OPS, 'edit'].map((op) => {
      const item = doc.createElement('button'), title = doc.createElement('span'), why = doc.createElement('span');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      why.className = 'measure-menu-why';
      item.append(title, why);
      menu.append(item);
      return { item, title, why, op };
    });
    host.append(menu);
    return { slot, button, menu, items };
  });
  let active = null;
  function refresh(entry) {
    const reasons = state(entry.slot);
    for (const { item, title, why, op } of entry.items) {
      const reason = op === 'edit' ? null : reasons[op] ?? (onMakeFc ? null : { key: 'measure.menu.fcUnavailable' });
      const label = t(`measure.menu.${op}`);
      if (title.textContent !== label) title.textContent = label;
      if (reason) item.setAttribute('aria-disabled', 'true');
      else item.removeAttribute('aria-disabled');
      why.hidden = !reason;
      const explanation = reason ? t(reason.key, reason.vars) : '';
      if (why.textContent !== explanation) why.textContent = explanation;
    }
  }
  const group = createMenus(entries, {
    onOpen(i) {
      active = entries[i];
      refresh(active);
      const { menu, button } = active;
      const { clientWidth, clientHeight } = doc.documentElement;
      menu.hidden = false;
      menu.style.left = '4px';
      const rect = button.getBoundingClientRect();
      const width = menu.offsetWidth, height = menu.offsetHeight;
      const left = Math.max(4, Math.min(rect.right - width, clientWidth - width - 4));
      const top = rect.bottom + height <= clientHeight - 4 ? rect.bottom : rect.top - height;
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(Math.max(4, Math.min(top, clientHeight - height - 4)))}px`;
    },
    onSelect(item) {
      const { op } = active.items.find((entry) => entry.item === item);
      if (op === 'edit') onEdit(active.slot, active.button);
      else onMakeFc?.(op, active.slot);
    },
  });
  const close = () => group.close({ restoreFocus: true });
  host.addEventListener('scroll', close, { passive: true });
  doc.defaultView?.addEventListener('resize', close);
  return {
    close: group.close,
    refresh() { if (group.isOpen()) refresh(active); },
    dispose() {
      group.dispose();
      for (const { menu } of entries) menu.remove();
      host.removeEventListener('scroll', close);
      doc.defaultView?.removeEventListener('resize', close);
    },
  };
}
