/** The sentences for how a draft was refused or ended: the start box and the notices say the same. */
import {DraftRefused} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {fieldLabel, isFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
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

const SKIPPED = [
  ['not_in_text', 'noticeSkippedNotInText'],
  ['too_long', 'noticeSkippedTooLong'],
  ['invalid', 'noticeSkippedInvalid'],
  // Stored without a reason.
  [null, 'noticeSkipped'],
] as const satisfies readonly (readonly [ProtocolDraft['skipped'][number]['reason'], string])[];

/** What a draft left empty: one sentence per reason, with the fields it holds for. */
export function skippedSentences(draft: ProtocolDraft, labels: ProtocolRead['labels']): string[] {
  return SKIPPED.flatMap(([reason, copyKey]) => {
    const fields = draft.skipped.filter((item) => item.reason === reason).map(({key}) => key);
    const names = fields.filter(isFieldKey).map((key) => fieldLabel(key, labels));
    return names.length > 0 ? [fillCopy(t('protocolStart', copyKey), {labels: names.join(', ')})] : [];
  });
}

export const engineSentence = (problem: EngineProblem): string => t('protocolStart', ENGINE[problem]);

export const isEngineCode = (code: string | null): boolean => code !== null && code in ENGINE;

export const OUTCOME_CLASS = 'rounded focus-visible:outline-2 focus-visible:outline-ring';

/**
 * What happened to a draft of mine that gave nothing back, said over its text. `canStart`: no draft
 * runs and the engine can be used, so starting over is offered.
 */
export function endedSentence(draft: ProtocolDraft, canStart: boolean): string {
  if (draft.status === 'nothing') return t('protocolStart', 'draftNothing');
  const failure = t('protocolStart', FAILURES[draft.error_code ?? 'DRAFT_FAILED']);
  return `${failure} ${t('protocolStart', canStart ? 'draftStartOver' : 'draftTextKept')}`;
}

/** A refused start in words; null when what the page shows says it by itself. */
export function refusalSentence(error: Error | null): string | null {
  if (!(error instanceof DraftRefused) || error.why === null) return null;
  if (error.why === 'tooMany') return t('protocolStart', 'draftTooMany');
  if (error.why === 'notStarted') return t('protocolStart', 'draftNotStarted');
  return engineSentence(error.why);
}
