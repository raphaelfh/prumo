/** The sentences for how a draft was refused or ended: the start box and the notices say the same. */
import {DraftRefused, REFUSED_AGAIN} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {formatLocalFrom} from '@/lib/format-date';
import {fieldLabel, isFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';

/** What one draft reads; the server's own bound. */
export const DRAFT_LIMIT = 60_000;

/** Why no draft can start now, as the state read says it. */
type EngineBlock = Pick<ProtocolDraftState, 'engine_problem' | 'limit_until'>;

/** The problems a draft can also end with; the limit only ever stops a start. */
const ENGINE = {
  MISSING_API_KEY: 'draftNoEngine',
  ENGINE_RETIRED: 'draftEngineRetired',
  OWN_ENGINE_RETIRED: 'draftOwnEngineRetired',
  LLM_ENDPOINT_UNAVAILABLE: 'draftConnectionUnavailable',
} as const satisfies Record<Exclude<NonNullable<EngineBlock['engine_problem']>, 'PROTOCOL_DRAFT_LIMIT'>, string>;

/** Why a redraw wrote nothing, or a suggestion offered nothing. */
const AGAIN = {
  QUESTION_CHANGED: 'failedQuestionChanged',
  SCREENING_BEGUN: 'failedScreeningBegun',
  PROTOCOL_FINAL: 'failedFinal',
  DRAFTED_AGAIN: 'failedDraftedAgain',
  PROTOCOL_QUESTION_LIMIT: 'failedQuestionLimit',
} as const;

const FAILURES = {
  ...ENGINE,
  TIMEOUT: 'draftTimeout',
  STOPPED: 'draftStopped',
  ACCESS_LOST: 'draftAccessLost',
  INVALID_OUTPUT: 'draftFailed',
  DRAFT_FAILED: 'draftFailed',
} as const satisfies Record<Exclude<NonNullable<ProtocolDraft['error_code']>, keyof typeof AGAIN>, string>;

/** A tab older than the server can be sent a code it does not know: null. */
function knownFailure(code: NonNullable<ProtocolDraft['error_code']>): string | null {
  if (code in AGAIN) return t('protocolAgain', AGAIN[code as keyof typeof AGAIN]);
  return code in FAILURES ? t('protocolStart', FAILURES[code as keyof typeof FAILURES]) : null;
}

const failureSentence = (code: NonNullable<ProtocolDraft['error_code']>): string => knownFailure(code) ?? t('protocolStart', 'draftFailed');

/** How a suggestion failed. No draft was attempted, so it is not spoken of as one. */
export function suggestionFailure(code: ProtocolDraft['error_code']): string {
  if (code === null || code === 'STOPPED' || code === 'INVALID_OUTPUT' || code === 'DRAFT_FAILED') {
    return t('protocolAgain', 'failed');
  }
  return knownFailure(code) ?? t('protocolAgain', 'failed');
}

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

/** Why a draft cannot start, in words; null when it can. */
export function engineSentence({engine_problem: problem, limit_until: until}: EngineBlock): string | null {
  if (problem === null) return null;
  if (problem !== 'PROTOCOL_DRAFT_LIMIT') return t('protocolStart', ENGINE[problem]);
  return fillCopy(t('protocolStart', 'draftLimitReached'), {time: until ? formatLocalFrom(until) : ''});
}

/** What the next draft runs on, and the limit when prumo pays. */
export function runsOnSentence({model, daily_limit: n}: NonNullable<ProtocolDraftState['engine']>): string {
  return fillCopy(t('protocolStart', n === null ? 'draftRunsOn' : 'draftRunsOnPrumo'), {model, n: String(n)});
}

export const isEngineCode = (code: string | null): boolean => code !== null && code in ENGINE;

/** A link that is seen as one at rest, without weight of its own. */
export const QUIET_LINK = 'text-foreground underline underline-offset-4 decoration-border hover:decoration-foreground';

/** The same for a small link in a line of text (`size="xs"`): its words start where the line starts, also once it wraps. */
export const LINE_LINK = `${QUIET_LINK} -ml-2 [@media(pointer:coarse)]:-ml-3`;

export const OUTCOME_CLASS = 'rounded focus-visible:outline-2 focus-visible:outline-ring';

/** A flat line above the document, never a card: what the page must say before anything else. */
export const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/40 px-4 py-2 text-[13px]';

/**
 * What happened to a draft of mine that gave nothing back, said over its text. `canStart`: no draft
 * runs and the engine can be used, so starting over is offered. `overQuestions`: said right above
 * the panel's questions, which are then what is offered.
 */
export function endedSentence(draft: ProtocolDraft, canStart: boolean, overQuestions = false): string {
  // Asked, and nothing left to choose from: a save ended the questions, or the offer of
  // another question ended with its suggestions, and that has more causes than a save.
  if (draft.status === 'asked') {
    return draft.kind === 'suggest' ? t('protocolAgain', 'ended') : t('protocolAsk', 'ended');
  }
  if (draft.status === 'nothing') {
    return draft.replaces ? t('protocolAgain', 'nothingReplaced') : t('protocolStart', 'draftNothing');
  }
  const failure =
    draft.kind === 'suggest' ? suggestionFailure(draft.error_code) : failureSentence(draft.error_code ?? 'DRAFT_FAILED');
  // Refused for what the protocol now is: starting over is not what is offered.
  const startOver = canStart && !REFUSED_AGAIN.some((code) => code === draft.error_code);
  if (startOver && overQuestions) return `${failure} ${t('protocolAgain', 'nothingChanged')}`;
  return `${failure} ${t('protocolStart', startOver ? 'draftStartOver' : 'draftTextKept')}`;
}

/** A refused start in words; null when what the page shows says it by itself. */
export function refusalSentence(error: Error | null): string | null {
  if (!(error instanceof DraftRefused) || error.why === null) return null;
  if (error.why === 'tooMany') return t('protocolStart', 'draftTooMany');
  if (error.why === 'notStarted') return t('protocolStart', 'draftNotStarted');
  // The engine's first: the state it comes in has an `again` key of its own.
  if ('engine_problem' in error.why) return engineSentence(error.why);
  if ('again' in error.why) return t('protocolAgain', AGAIN[error.why.again]);
  return fillCopy(t('protocolAgain', 'limit'), {time: formatLocalFrom(error.why.questionsUntil)});
}
