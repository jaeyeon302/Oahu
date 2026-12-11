// Let users browse descriptions without changing the editor's current choice.
let nextId = 0;

export function addChoiceDescriptions(select, { browse, describe }) {
  const doc = select.ownerDocument;
  const label = select.closest('label');
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const wrapper = el('div', { className: 'editor-choices' });
  const controls = el('div', { className: 'editor-choice-controls' });
  const toggle = el('button', { type: 'button', className: 'editor-choice-toggle', textContent: browse });
  const id = `editor-choices-${++nextId}`;
  const hint = el('p', { id: id + '-hint', className: 'editor-choice-hint' });
  const list = el('div', { id, className: 'editor-choice-list', hidden: true });
  toggle.setAttribute('aria-controls', id);
  toggle.setAttribute('aria-expanded', 'false');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', browse);
  hint.setAttribute('aria-live', 'polite');
  select.setAttribute('aria-describedby', hint.id);

  const buttons = [];
  let group;
  for (const option of select.options) {
    const description = option.value && describe(option.value, option.disabled);
    if (!description) continue;
    const owner = option.parentElement;
    if (owner !== group && owner.tagName === 'OPTGROUP') {
      list.append(el('p', { className: 'editor-choice-group', textContent: owner.label }));
    }
    group = owner;
    const button = el('button', { type: 'button', value: option.value, disabled: option.disabled });
    button.append(el('strong', { textContent: option.textContent }), el('span', { textContent: description }));
    list.append(button);
    if (!option.disabled) buttons.push(button);
  }

  function sync() {
    const text = select.value ? describe(select.value, select.selectedOptions[0]?.disabled) : '';
    if (hint.textContent !== text) hint.textContent = text;
    hint.hidden = !text;
    for (const button of buttons) {
      if (button.value === select.value) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function focusChoice(button) {
    if (!button) return;
    button.focus({ preventScroll: true });
    const { offsetTop, offsetHeight } = button;
    if (offsetTop < list.scrollTop) list.scrollTop = offsetTop;
    else if (offsetTop + offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = offsetTop + offsetHeight - list.clientHeight;
    }
  }

  function setOpen(open, focus) {
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && focus) focus.focus({ preventScroll: true });
    list.hidden = !open;
    if (open) focusChoice(buttons.find((button) => button.value === select.value) ?? buttons[0]);
  }

  toggle.addEventListener('click', () => setOpen(list.hidden, toggle));
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled || select.disabled) return;
    setOpen(false, select);
    if (select.value !== button.value) {
      select.value = button.value;
      select.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
    }
  });
  wrapper.addEventListener('keydown', (event) => {
    if (list.hidden || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && (list.contains(event.target) || event.target === toggle)) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false, toggle);
      return;
    }
    const at = buttons.indexOf(event.target);
    if (at < 0) return;
    const next = event.key === 'ArrowDown' ? Math.min(buttons.length - 1, at + 1)
      : event.key === 'ArrowUp' ? Math.max(0, at - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
    if (next !== null) {
      event.preventDefault();
      focusChoice(buttons[next]);
    }
  });
  select.addEventListener('change', sync);
  label.before(wrapper);
  controls.append(label, toggle);
  wrapper.append(controls, hint, list);
  sync();
}
