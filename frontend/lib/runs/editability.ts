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

/** Somebody who only reads sees the answers once the server shows them (`peers_revealed`): when the article is
 * published. Until then there is no answer to show, which is not the same as none given: the form is not drawn. */
export function answersWithheld(runDetail: RunViewResponse | undefined, role: string | null | undefined): boolean {
  return role === 'viewer' && !!runDetail && !runDetail.peers_revealed && runDetail.current_values.length === 0;
}
