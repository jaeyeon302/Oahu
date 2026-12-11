// Menu buttons of the top bar ("Open ▾", "Save ▾"), with desktop menu-bar behaviour and the WAI-ARIA
// menu button pattern:
//   - a click opens a menu (not hover); while one is open, moving the pointer onto another menu
//     button of the group opens that one instead
//   - the button has aria-haspopup="menu" and aria-expanded; the list is role="menu" with
//     role="menuitem" items, or "menuitemcheckbox" ones with aria-checked (a 3D pane's view
//     menu, xyzpane.js); aria-disabled items can be reached but do nothing
//   - ArrowDown / ArrowUp / Home / End move between items, ArrowLeft / ArrowRight go to the
//     neighbouring menu, Enter / Space activate (items are buttons), Escape closes and returns the
//     focus to the button, Tab leaves the menu (and closes it), a press outside closes it
// Keys pressed inside an open menu do not reach the page's other shortcuts.

/** @type {{close: (o?: {restoreFocus?: boolean}) => void}|null} */
let current = null;

/** The items of a menu. */
const ITEM = '[role="menuitem"], [role="menuitemcheckbox"]';

/** Whether a menu of any group is open (e.g. to keep tool shortcuts out while it is). */
export function isMenuOpen() {
  return current !== null;
}

/**
 * Wire a group of menu buttons.
 * @param {{button: HTMLElement, menu: HTMLElement}[]} entries   in visual order
 * @param {Object} [o]
 * @param {(index:number) => void} [o.onOpen]                   before a menu is shown (enable items)
 * @param {(item:HTMLElement) => void} [o.onSelect]             an enabled item was activated (after
 *                                                              the menu closed)
 * @returns {{close: () => void, isOpen: () => boolean, dispose: () => void}}
 */
export function createMenus(entries, o = {}) {
  const doc = entries[0].button.ownerDocument;
  let openIndex = -1;
  const items = (i) => [...entries[i].menu.querySelectorAll(ITEM)];
  const disabled = (item) => item.getAttribute('aria-disabled') === 'true';

  for (const { button, menu } of entries) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
    for (const item of menu.querySelectorAll(ITEM)) item.tabIndex = -1;
  }

  function focusItem(i, which) {
    const list = items(i);
    if (!list.length) return;
    const at = which === 'last' ? list.length - 1 : 0;
    list[at].focus({ preventScroll: true });
  }

  function open(i, which = 'first') {
    if (openIndex === i) { focusItem(i, which); return; }
    close({ restoreFocus: false });
    current?.close({ restoreFocus: false }); // another group's menu
    o.onOpen?.(i);
    openIndex = i;
    current = handle;
    entries[i].menu.hidden = false;
    entries[i].button.setAttribute('aria-expanded', 'true');
    focusItem(i, which);
  }

  function close({ restoreFocus = false } = {}) {
    if (openIndex < 0) return;
    const { button, menu } = entries[openIndex];
    openIndex = -1;
    if (current === handle) current = null;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus({ preventScroll: true });
  }

  const handle = { close };

  const listeners = [];
  const listen = (node, event, listener) => {
    node.addEventListener(event, listener);
    listeners.push(() => node.removeEventListener(event, listener));
  };
  entries.forEach(({ button, menu }, i) => {
    listen(button, 'click', () => {
      if (openIndex === i) close({ restoreFocus: true });
      else open(i);
    });
    listen(button, 'keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        open(i, e.key === 'ArrowUp' ? 'last' : 'first');
      }
    });
    // Menu-bar behaviour: with a menu open, pointing at another menu button switches to it.
    listen(button, 'pointerenter', (e) => {
      if (e.pointerType !== 'touch' && openIndex >= 0 && openIndex !== i) open(i);
    });
    listen(menu, 'click', (e) => {
      const item = e.target.closest(ITEM);
      if (!item || !menu.contains(item)) return;
      if (disabled(item)) { item.focus({ preventScroll: true }); return; }
      close({ restoreFocus: true });
      o.onSelect?.(item);
    });
    listen(menu, 'keydown', (e) => {
      // Tab leaves the menu: from its button, to the next (or previous) control of the page.
      if (e.key === 'Tab') { close({ restoreFocus: true }); return; }
      e.stopPropagation(); // keep tool shortcuts, annotation keys... out of the menu
      if (e.isComposing) return;
      const list = items(i);
      const at = list.indexOf(doc.activeElement);
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) {
        e.preventDefault();
        list[(at + step + list.length) % list.length]?.focus({ preventScroll: true });
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        list[e.key === 'Home' ? 0 : list.length - 1]?.focus({ preventScroll: true });
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + entries.length) % entries.length;
        if (next !== i) open(next);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close({ restoreFocus: true });
      }
    });
  });

  // A press outside the buttons and menus closes the open menu; so does the focus leaving them
  // (e.g. Tab from the last item), and Escape while the focus is elsewhere (opened by pointing).
  const inside = (node) => entries.some(({ button, menu }) => button.contains(node) || menu.contains(node));
  const pointerDown = (e) => { if (openIndex >= 0 && !inside(e.target)) close(); };
  const focusIn = (e) => { if (openIndex >= 0 && !inside(e.target)) close(); };
  const keyDown = (e) => {
    if (openIndex >= 0 && e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  };
  doc.addEventListener('pointerdown', pointerDown, true);
  doc.addEventListener('focusin', focusIn);
  doc.addEventListener('keydown', keyDown);

  return {
    close,
    isOpen: () => openIndex >= 0,
    dispose() {
      close();
      for (const remove of listeners) remove();
      doc.removeEventListener('pointerdown', pointerDown, true);
      doc.removeEventListener('focusin', focusIn);
      doc.removeEventListener('keydown', keyDown);
    },
  };
}
