/** The Measure header is the drag handle; every data cell in a slot is a drop target. */
export function bindMeasureDrag(table, { canCopy, onCopy }) {
  const doc = table.ownerDocument, win = doc.defaultView;
  let drag = null, highlight = [], target = null, clickTimer = null;

  function slotAt(node) {
    const cell = node?.closest?.('th[data-slot], td[data-slot]');
    return cell && table.contains(cell) ? cell.dataset.slot : null;
  }

  function setDropTarget(slot) {
    if (target === slot) return;
    for (const cell of highlight) cell.classList.remove('measure-copy-target');
    target = slot;
    highlight = slot === null ? [] : [...table.querySelectorAll('th[data-slot], td[data-slot]')]
      .filter((cell) => cell.dataset.slot === slot);
    for (const cell of highlight) cell.classList.add('measure-copy-target');
  }

  function clearClick() {
    if (clickTimer !== null) win.clearTimeout(clickTimer);
    clickTimer = null;
    doc.removeEventListener('click', blockPointerClick, true);
  }

  function blockPointerClick(event) {
    if (!event.detail) return; // Keyboard activation still opens the header's menu.
    event.preventDefault();
    event.stopImmediatePropagation();
    clearClick();
  }

  function reset() {
    drag = null;
    setDropTarget(null);
    doc.removeEventListener('pointermove', move, true);
    doc.removeEventListener('pointerup', up, true);
    doc.removeEventListener('pointercancel', cancel, true);
    doc.removeEventListener('keydown', escape, true);
    win.removeEventListener('blur', reset);
  }

  function over(event) {
    const slot = slotAt(doc.elementFromPoint(event.clientX, event.clientY));
    return slot && canCopy(drag.slot, slot) ? slot : null;
  }

  function move(event) {
    if (event.pointerId !== drag?.id || drag.cancelled) return;
    if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.active = true;
    event.preventDefault();
    setDropTarget(over(event));
  }

  function up(event) {
    if (event.pointerId !== drag?.id) return;
    const { slot, active, cancelled } = drag;
    const destination = active && !cancelled ? over(event) : null;
    reset();
    if (active) {
      clearClick();
      doc.addEventListener('click', blockPointerClick, true);
      clickTimer = win.setTimeout(clearClick, 0);
    }
    if (destination) onCopy(slot, destination);
  }

  function cancel(event) {
    if (event.pointerId === drag?.id) reset();
  }

  function escape(event) {
    if (event.key !== 'Escape' || !drag?.active) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    drag.cancelled = true;
    setDropTarget(null);
  }

  function down(event) {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    const handle = event.target.closest?.('thead button.measure-head[data-slot]');
    if (!handle || !table.contains(handle)) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, slot: handle.dataset.slot };
    doc.addEventListener('pointermove', move, { capture: true, passive: false });
    doc.addEventListener('pointerup', up, true);
    doc.addEventListener('pointercancel', cancel, true);
    doc.addEventListener('keydown', escape, true);
    win.addEventListener('blur', reset);
  }

  table.addEventListener('pointerdown', down);
  return {
    slotAt, setDropTarget,
    reset,
    dispose() {
      reset();
      clearClick();
      table.removeEventListener('pointerdown', down);
    },
  };
}
