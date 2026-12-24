/** The header controls focus is sent to when the control that held it has gone (Save after a save, a banner button after its choice). */
export const VERSIONS_BUTTON_ID = 'protocol-versions-button';
export const MORE_BUTTON_ID = 'protocol-more-button';
export const CONNECT_BUTTON_ID = 'protocol-connect-button';
/** The line that says what a clash asks and why Save waits: Save points at it. */
export const CLASH_NOTICE_ID = 'protocol-clash-notice';
export const CLASH_FIRST_BUTTON_ID = 'protocol-clash-first';
/** The start box's heading: where the focus goes when the box takes the document's place. */
export const START_HEADING_ID = 'protocol-start-heading';

/** Drawn: no ancestor is `display: none`, which is how the header folds a control at a narrow width. */
export function isShown(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/** Focus the first of these controls that the bar draws. */
function focusFirstShown(ids: string[]): void {
  for (const id of ids) {
    const element = document.getElementById(id);
    if (element && isShown(element)) {
      element.focus();
      return;
    }
  }
}

/** Focus the Versions button, or the More actions menu when the bar has folded it away. */
export function focusVersionsControl(): void {
  focusFirstShown([VERSIONS_BUTTON_ID, MORE_BUTTON_ID]);
}

/** The same for Connect AI agent. */
export function focusConnectControl(): void {
  focusFirstShown([CONNECT_BUTTON_ID, MORE_BUTTON_ID]);
}
