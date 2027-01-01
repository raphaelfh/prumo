/**
 * Pure gate that decides what ExtractionFullScreen renders from the
 * loading/error/data flags of its hooks.
 *
 * Background (#324 regression): the run-open form sources entity_types from the
 * server RunView (``runDetail``) rather than a live template read. When the
 * session-open or RunView fetch fails — or simply has not resolved yet —
 * ``runDetail`` is absent and the derived ``entity_types`` is ``[]``. The page
 * used to render the "No fields for extraction" empty state in that case,
 * masking a failed / in-flight run-open as a (false) "template has no fields".
 *
 * This gate makes the distinction explicit: ``'no-fields'`` is only reported
 * when the run is actually LOADED and genuinely carries no entity types. A
 * missing run is either ``'loading'`` (still resolving) or ``'run-error'``
 * (open/fetch failed) — never a silent empty state.
 *
 * No hooks, no side-effects, no copy — safe to unit-test and import anywhere.
 */

import type { NoForm } from '@/lib/runs/openFailure';

export type ExtractionViewState =
  | {kind: 'loading'}
  | {kind: 'load-error'}
  | {kind: 'no-form'; reason: NoForm}
  | {kind: 'run-error'; message: string | null}
  | {kind: 'no-fields'}
  | {kind: 'ready'};

export interface ExtractionViewStateInput {
  /** Page bootstrap (templates/worklist) is still loading. */
  bootstrapLoading: boolean;
  /** Bootstrap found the project's form. */
  hasTemplate: boolean;
  /** The article is in the project's list. One removed as a duplicate is not, and its run may still open. */
  listed: boolean;
  /** The RunView (``runDetail``) is present — the run has loaded. */
  runDetailLoaded: boolean;
  /** Session-open error message, if the open() call failed. */
  sessionError: string | null;
  /** Why there is no form to open, when that is no failure. */
  noForm: NoForm | null;
  /** The RunView fetch (``useRun``) is in an error state. */
  runError: boolean;
  /** Optional RunView error message for display. */
  runErrorMessage?: string | null;
  /** Number of questions in the loaded RunView: a form may hold an empty section. */
  questionsCount: number;
}

export function resolveExtractionViewState(
  input: ExtractionViewStateInput,
): ExtractionViewState {
  if (input.bootstrapLoading) {
    return {kind: 'loading'};
  }
  if (!input.hasTemplate) {
    return {kind: 'load-error'};
  }

  // The run/session has not produced a RunView yet. Distinguish a real failure
  // (surface it, with retry) from work still in flight (keep the loader) —
  // never fall through to the "no fields" empty state here.
  if (!input.runDetailLoaded) {
    if (input.noForm) return {kind: 'no-form', reason: input.noForm};
    if (input.sessionError || input.runError) {
      if (!input.listed) return {kind: 'load-error'};
      return {kind: 'run-error', message: input.sessionError ?? input.runErrorMessage ?? null};
    }
    return {kind: 'loading'};
  }

  // RunView is loaded from here on; the form hydrates from it in the same render.
  if (input.questionsCount === 0) {
    return {kind: 'no-fields'};
  }
  return {kind: 'ready'};
}
