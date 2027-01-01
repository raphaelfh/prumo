/** A question's row on the run form: its DOM id, and bringing the person to it. */
import { coordKey, type Coord } from '@/lib/runs/coord';
import { scrollIntoPane } from '@/lib/runs/paneScroll';

export const questionRowId = ({ instanceId, fieldId }: Coord) => `review-question-${coordKey(instanceId, fieldId)}`;

/** In document order the value control comes first, before history and disposition buttons. */
const FOCUSABLE = ['input', 'textarea', 'select', 'button'].map((tag) => `${tag}:not([disabled])`).join(',');

/**
 * Scrolls a question to the middle of its pane, clear of the sticky headers,
 * and focuses it: the row (single-key shortcuts keep working there) or the
 * control to type into. False when the row is not on the form. `onRecentre` runs
 * just before the second scroll a section that is still opening needs.
 */
export function landOnQuestion(question: Coord, focus: 'row' | 'control', onRecentre?: () => void): boolean {
  const row = document.getElementById(questionRowId(question));
  if (!row) return false;
  scrollIntoPane(row, 'center');
  // The scroll above owns the movement: focus that scrolls too lands the row against the edge.
  const target = focus === 'control' ? (row.querySelector<HTMLElement>(FOCUSABLE) ?? row) : row;
  // focusVisible: after a mouse click the browser would hide where the focus went.
  target.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  // A section that is still opening has not reached its height, so the pane
  // stops short of the question: centre it again when it has.
  const opening = row.closest('[role="region"]')?.getAnimations?.() ?? [];
  if (opening.length > 0) {
    const recentre = () => {
      if (!row.contains(document.activeElement)) return;
      onRecentre?.();
      scrollIntoPane(row, 'center');
    };
    // In a frame of its own: the scroll spy counts frames to know a scroll that is not the reader's.
    void Promise.allSettled(opening.map((animation) => animation.finished)).then(() => requestAnimationFrame(recentre));
  }
  return true;
}
