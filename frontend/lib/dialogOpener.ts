/**
 * A dialog opened by state has no trigger to give the focus back to: keep what
 * opened it, and return there when it closes.
 */

/** What is opening something now: the focused control, or for a menu item the menu's button. */
export function focusedOpener(): HTMLElement | null {
  let opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // A menu item is gone once its menu closes. A submenu's button is an item too.
  let menu = opener?.closest('[role="menu"]');
  while (menu) {
    opener = document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
    menu = opener?.closest('[role="menu"]');
  }
  return opener;
}

/** For a dialog's `onCloseAutoFocus`: the opener, or `fallback` once that is gone or disabled. */
export function returnFocus(event: Event, opener: HTMLElement | null, fallback?: () => HTMLElement | null | undefined) {
  event.preventDefault();
  const usable = opener?.isConnected && !opener.matches(':disabled');
  (usable ? opener : fallback?.())?.focus();
}
