/**
 * The run screens' keyboard bindings, in ONE place.
 *
 * `useRunShortcuts` binds from here and the header's `HelpDialog` renders from here, so
 * a binding cannot exist on one screen while the help panel advertises
 * something else — which is exactly what happened before this file: the help
 * panel promised next/prev on both run screens while only extraction bound them.
 */

type RunShortcutId = 'palette' | 'nextPrev' | 'jumpNext' | 'aiFoundNothing' | 'togglePdf' | 'sectionNav' | 'sidebar' | 'esc';

type RunShortcutCopyKey =
  | 'shortcutPalette'
  | 'shortcutNextPrev'
  | 'shortcutJumpNext'
  | 'shortcutAiFoundNothing'
  | 'shortcutTogglePdf'
  | 'shortcutSectionNav'
  | 'shortcutSidebar'
  | 'shortcutEsc';

export interface RunShortcut {
  id: RunShortcutId;
  /** Display combo, rendered by KbdBadge. */
  combo: string;
  /** Key in the `runs` copy namespace describing what the shortcut does. */
  copyKey: RunShortcutCopyKey;
}

/**
 * Horizontal pager keys — previous / next, matching the header chevrons.
 * Matched by `event.key` through `useKeyboardShortcuts`, whose bare-chord
 * matcher rejects Alt/Ctrl: where `[` or `]` needs AltGr/Option (German
 * QWERTZ, Mac AZERTY) the keys never fire, and the Worklist buttons still page.
 */
export const ARTICLE_PREV_KEY = '[';
export const ARTICLE_NEXT_KEY = ']';

export const RUN_SHORTCUTS: readonly RunShortcut[] = [
  { id: 'palette', combo: '⌘K', copyKey: 'shortcutPalette' },
  { id: 'nextPrev', combo: `${ARTICLE_PREV_KEY} / ${ARTICLE_NEXT_KEY}`, copyKey: 'shortcutNextPrev' },
  { id: 'jumpNext', combo: '⌘↵', copyKey: 'shortcutJumpNext' },
  { id: 'aiFoundNothing', combo: '⌘⇧↵', copyKey: 'shortcutAiFoundNothing' },
  { id: 'togglePdf', combo: '⌘⇧B', copyKey: 'shortcutTogglePdf' },
  { id: 'sectionNav', combo: '⌘\\', copyKey: 'shortcutSectionNav' },
  { id: 'sidebar', combo: '⌘B', copyKey: 'shortcutSidebar' },
  { id: 'esc', combo: 'Esc', copyKey: 'shortcutEsc' },
];
