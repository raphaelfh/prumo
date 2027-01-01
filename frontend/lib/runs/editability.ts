import type { RunViewResponse } from '@/hooks/runs/types';

/**
 * Single editability invariant (spec 2026-07-02 D1): the form is editable
 * exactly when autosave persists — both derive from this predicate so the
 * UI can never accept input the backend will drop. Absent/unknown stages
 * (still loading, cancelled) are read-only.
 */
export function isRunEditable(stage: string | null | undefined): boolean {
  return stage === 'extract';
}

/** Whether this person may answer here at all, whatever the stage: not a viewer, and not in an article
 * that was removed as a duplicate before work on it began. The server refuses both. */
export function mayAnswer(runDetail: RunViewResponse | undefined, role: string | null | undefined): boolean {
  return role !== 'viewer' && runDetail?.removed_duplicate?.takes_answers !== false;
}
