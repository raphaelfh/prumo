/** The sentences for how a draft was refused or ended: the start box and the notices say the same. */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';

/** What one draft reads; the server's own bound. */
export const DRAFT_LIMIT = 60_000;

type EngineProblem = NonNullable<ProtocolDraftState['engine_problem']>;

const ENGINE = {
  MISSING_API_KEY: 'draftNoEngine',
  ENGINE_RETIRED: 'draftEngineRetired',
  LLM_ENDPOINT_UNAVAILABLE: 'draftConnectionUnavailable',
} as const satisfies Record<EngineProblem, string>;

const FAILURES = {
  ...ENGINE,
  TIMEOUT: 'draftTimeout',
  STOPPED: 'draftStopped',
  ACCESS_LOST: 'draftAccessLost',
  INVALID_OUTPUT: 'draftFailed',
  DRAFT_FAILED: 'draftFailed',
} as const satisfies Record<NonNullable<ProtocolDraft['error_code']>, string>;

export const engineSentence = (problem: EngineProblem): string => t('protocolStart', ENGINE[problem]);

export const isEngineCode = (code: string | null): boolean => code !== null && code in ENGINE;

/**
 * What happened to a draft of mine that gave nothing back, and that the text is still here.
 * `canStart`: no draft runs and the engine can be used, so starting over is offered.
 */
export function endedSentence(draft: ProtocolDraft, canStart: boolean): string {
  if (draft.status === 'nothing') return t('protocolStart', 'draftNothing');
  const then = t('protocolStart', canStart ? 'draftStartOver' : 'draftTextKept');
  return `${t('protocolStart', FAILURES[draft.error_code ?? 'DRAFT_FAILED'])} ${then}`;
}

/** A refused start in words; null for a 409, which the state read explains by itself. */
export function refusalSentence(error: Error): string | null {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 409) return null;
  return t('protocolStart', status === 429 ? 'draftTooMany' : 'draftNotStarted');
}
