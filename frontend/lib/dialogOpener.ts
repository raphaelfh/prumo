/**
 * A dialog opened by state has no trigger to give the focus back to: keep what
 * opened it, and return there when it closes.
 */

/** What is opening something now: the focused control, or for a menu item the menu's button. */
export function focusedOpener(): HTMLElement | null {
  // The body has the focus when nothing does, as after a click in Safari, which focuses no button.
  const active = document.activeElement;
  let opener = active instanceof HTMLElement && active !== document.body ? active : null;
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

/**
 * A region that can take the focus until it loses it. With a permanent tabIndex it would take the
 * focus from every click on what it holds that is not focusable, a button in Safari included.
 */
export function focusableUntilBlur(region: HTMLElement | null): HTMLElement | null {
  if (!region) return null;
  region.tabIndex = -1;
  region.addEventListener('blur', () => region.removeAttribute('tabindex'), {once: true});
  return region;
}
