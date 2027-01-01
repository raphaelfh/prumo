import {isShown} from '@/lib/isShown';

/** The header controls focus is sent to when the control that held it has gone (Save after a save, a banner button after its choice). */
export const VERSIONS_BUTTON_ID = 'protocol-versions-button';
export const MORE_BUTTON_ID = 'protocol-more-button';
export const EXPORT_BUTTON_ID = 'protocol-export-button';
export const CONNECT_BUTTON_ID = 'protocol-connect-button';
export const MARK_BUTTON_ID = 'protocol-mark-button';
export const SAVE_BUTTON_ID = 'protocol-save-button';
/** The line that says what a clash asks and why Save waits: Save points at it. */
export const CLASH_NOTICE_ID = 'protocol-clash-notice';
export const CLASH_FIRST_BUTTON_ID = 'protocol-clash-first';
/** The start box's heading: where the focus goes when the box takes the document's place. */
export const START_HEADING_ID = 'protocol-start-heading';
/** The line that says a draft runs: where the focus goes when a redraw takes its button away. */
export const RUNNING_LINE_ID = 'protocol-running-line';

/** Focus the first of these controls that the bar draws and that is on: `focus()` does nothing on one that is off. */
function focusFirstShown(ids: string[]): void {
  for (const id of ids) {
    const element = document.getElementById(id);
    if (element && isShown(element) && !element.matches(':disabled')) {
      element.focus();
      return;
    }
  }
}

export const focusSave = (): void => document.getElementById(SAVE_BUTTON_ID)?.focus();

/**
 * After a save that was refused: the first field in error, or the first choice of a conflict. A refusal
 * that names no field of the page leaves nowhere to go: back to Save.
 */
export function focusAfterRefusal(refusal: 'invalid' | 'clash', goToFirstError: () => boolean): void {
  if (refusal === 'invalid') {
    if (!goToFirstError()) focusSave();
    return;
  }
  const banner = document.getElementById(CLASH_FIRST_BUTTON_ID);
  if (banner) banner.focus();
  else focusSave();
}

/** Focus the Versions button, or the More actions menu when the bar has folded it away. */
export function focusVersionsControl(): void {
  focusFirstShown([VERSIONS_BUTTON_ID, MORE_BUTTON_ID]);
}

/** The More actions menu, or Versions where the menu has nothing to hold and is not drawn. */
export function focusMoreControl(): void {
  focusFirstShown([MORE_BUTTON_ID, VERSIONS_BUTTON_ID]);
}

/** The same for Connect AI agent. */
export function focusConnectControl(): void {
  focusFirstShown([CONNECT_BUTTON_ID, MORE_BUTTON_ID]);
}

/**
 * The same for Mark as final and Record amendment. While the button is there and on, a bar that folded
 * it has its item in More actions; once it is gone or off, Versions.
 */
export function focusMarkControl(): void {
  const mark = document.getElementById(MARK_BUTTON_ID);
  const offered = mark !== null && !mark.matches(':disabled');
  focusFirstShown(offered ? [MARK_BUTTON_ID, MORE_BUTTON_ID] : [VERSIONS_BUTTON_ID, MORE_BUTTON_ID]);
}
