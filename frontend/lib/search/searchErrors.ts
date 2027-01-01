/** What a refused or unanswered search request says to the person. */
import type {StrategyReading} from '@/hooks/search/useStrategyRead';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import type {PubmedCheckRead} from '@/services/searchService';

/** Which of the two that a run from Sources stands on could not be read. */
export type SourcesUnread = 'protocol' | 'searches' | 'both';

const UNREAD_COPY = {protocol: 'protocolUnread', searches: 'searchesUnread', both: 'sourcesUnread'} as const;

/** Names what could not be read, and that alone. */
export const sourcesUnreadMessage = (unread: SourcesUnread): string => t('search', UNREAD_COPY[unread]);

/** The press read the protocol and the searches again, and for this reason sent nothing. */
export class RunNotSent extends Error {
  /** What could not be read, when that is the reason. */
  readonly unread: SourcesUnread | null;

  constructor(public reason: 'query' | 'ran' | {unread: SourcesUnread}) {
    const unread = typeof reason === 'string' ? null : reason.unread;
    super(unread ? `unread: ${unread}` : String(reason));
    this.name = 'RunNotSent';
    this.unread = unread;
  }
}

function notSentMessage({reason}: RunNotSent): string {
  if (typeof reason !== 'string') return sourcesUnreadMessage(reason.unread);
  return t('search', reason === 'ran' ? 'ranMeanwhile' : 'protocolChanged');
}

export type RunSource = 'pubmed' | 'clinicaltrials';

/** How a run ended, where nothing else says which one it was. */
export function runEndedMessage(source: RunSource, reason: string): string {
  // A function, so a `$` of a concept's name is not read as a pattern.
  return t(source === 'pubmed' ? 'search' : 'register', 'runEnded').replace('{{message}}', () => reason);
}

/** The strategy is no longer the version the request was about, whoever saved the newer one. */
export const isStrategyChanged = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'STRATEGY_CHANGED';

/** The server cannot write the picked concepts as the register reads them. */
export const isExpressionRefused = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'REGISTER_EXPRESSION_REFUSED';

/** The search found more than one search can bring in. */
export const isTooLarge = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'SEARCH_TOO_LARGE';

/** The search has more records than PubMed lists, so none can be drawn at random. */
export const isRandomTooLarge = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'RANDOM_TOO_LARGE';

/** A 5xx with one of these is the server's answer: it knows nothing was saved. */
const ANSWERED = ['EXTERNAL_SERVICE_ERROR', 'SERVICE_UNAVAILABLE', 'NCBI_EMAIL_NOT_CONFIGURED'];

/** No answer came back, so the write may or may not have happened. */
export function isAnswerLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 0 || error.status === 408) return true;
  return error.status >= 500 && !ANSWERED.includes(error.code);
}

/** The person's quota is spent. By status: a route's own limit answers without the envelope, so without a code. */
export const isRateLimited = (error: unknown): boolean => error instanceof ApiError && error.status === 429;

/** The source did not answer a request that saves nothing, or its answer was lost on the way. */
export const isSourceUnanswered = (error: unknown): boolean =>
  isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');

/** A server without the route: the framework's 404 or 405, not the envelope's "no such project". */
export function isRouteMissing(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 405 || (error.status === 404 && error.code !== 'NOT_FOUND');
}

/** This prumo cannot search now: the route or the address PubMed asks for is missing, or the service is off. */
const isSearchUnavailable = (error: unknown): boolean =>
  isRouteMissing(error) ||
  (error instanceof ApiError && ['NCBI_EMAIL_NOT_CONFIGURED', 'SERVICE_UNAVAILABLE'].includes(error.code));

/** Of a request that saves. One that only reads or counts has `checkFailureMessage`. */
export function searchErrorMessage(error: unknown): string {
  if (error instanceof RunNotSent) return notSentMessage(error);
  if (isAnswerLost(error)) return t('search', 'errLost');
  if (!(error instanceof ApiError)) return t('search', 'errGeneric');
  if (isRateLimited(error)) return t('search', 'errTryLater');
  switch (error.code) {
    case 'NCBI_EMAIL_NOT_CONFIGURED':
    case 'SERVICE_UNAVAILABLE':
      return t('search', 'errUnavailable');
    case 'EXTERNAL_SERVICE_ERROR':
      return t('search', 'errPubmed');
    case 'STRATEGY_CHANGED':
      return t('strategy', 'changedBeforeRun');
    case 'SEARCH_TOO_LARGE': {
      const {count, limit} = error.details ?? {};
      return `${tooLargeMessage(Number(count), Number(limit))} ${t('search', 'tooManySplit')}`;
    }
  }
  // A conflict says what is happening to the search.
  return error.status === 409 ? error.message : t('search', 'errGeneric');
}

/** Why a PubMed run did not happen. Who may not, and what is not there, in the server's own words. */
export function runErrorMessage(error: unknown): string {
  if (isRouteMissing(error)) return t('search', 'errUnavailable');
  return error instanceof ApiError && [403, 404].includes(error.status) ? error.message : searchErrorMessage(error);
}

/** The count, now above the limit, for which the server refused a run. */
export function refusedCount(error: unknown): Pick<PubmedCheckRead, 'count' | 'limit'> | null {
  if (!(error instanceof ApiError) || !isTooLarge(error)) return null;
  const count = Number(error.details?.count);
  const limit = Number(error.details?.limit);
  // Without both there is no count to say.
  return Number.isFinite(count) && Number.isFinite(limit) ? {count, limit} : null;
}

/**
 * Why a run started from PubMed's row did not happen. The row itself offers what to do about too many records.
 * `from`: whose query it was; the count of one that is not the protocol's says so.
 */
export function plannedRunMessage(error: unknown, from: QueryOnOffer['from'] = 'protocol'): string {
  if (isStrategyChanged(error)) return t('search', 'protocolChanged');
  const over = refusedCount(error);
  return over ? tooLargeMessage(over.count, over.limit, from) : runErrorMessage(error);
}

/** Why a count, a check or a look-up failed. It saves nothing, so it never says whether something was saved. */
export function checkFailureMessage(error: unknown, otherwise = searchErrorMessage): string {
  if (isSearchUnavailable(error)) return t('search', 'errCheckUnavailable');
  return isSourceUnanswered(error) ? t('strategy', 'notChecked') : otherwise(error);
}

export function tooLargeMessage(count: number, limit: number, from: QueryOnOffer['from'] = 'protocol'): string {
  return fill(t('search', from === 'working' ? 'workingTooMany' : 'tooMany'), {count: count.toLocaleString('en-US'), limit: limit.toLocaleString('en-US')});
}

const isUnavailable = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'SERVICE_UNAVAILABLE';

/** Why the strategy could not be read. */
export function strategyReadMessage(error: unknown): string {
  // The server says there that a newer prumo saved it, and what to do.
  return isUnavailable(error) ? error.message : t('search', 'loadErrorMessage');
}

/** Why the strategy was not saved. */
export function strategySaveMessage(error: unknown): string {
  if (isAnswerLost(error)) return t('strategy', 'leftNoAnswer');
  if (isUnavailable(error)) return error.message;
  // By status: its code speaks of a run.
  if (error instanceof ApiError && error.status === 409) return t('strategy', 'leftConflict');
  return changeErrorMessage(error);
}

/** A refused correction or withdrawal says why in the server's own words. */
export function changeErrorMessage(error: unknown): string {
  const refused = error instanceof ApiError && [403, 404, 422].includes(error.status);
  return refused ? error.message : searchErrorMessage(error);
}

export function registerTooManyMessage(count: number, limit: number): string {
  return fill(t('register', 'tooMany'), {count: count.toLocaleString('en-US'), limit: limit.toLocaleString('en-US')});
}

/** Whose words may be named: `unnamed` says the reason alone. */
type NamedFrom = Pick<StrategyReading, 'document'> | 'unnamed';

/** A term the server refused, named from the draft: the answer points to it by place, never by text. */
function refusedExpression({details}: ApiError, from: NamedFrom): string {
  const {reason, concept_id, term_index} = details ?? {};
  if (reason === 'too_long') return t('register', 'tooLong');
  if (reason === 'text_strategy') return t('register', 'needsConcepts');
  if (reason === 'unknown_concept') return t('register', 'changed');
  if (from === 'unnamed') return t('register', reason === 'empty_concept' ? 'emptyConceptUnnamed' : 'badCharacterUnnamed');
  const {document} = from;
  const concept = document?.mode === 'blocks' ? document.concepts.find((one) => one.id === concept_id) : undefined;
  if (reason === 'empty_concept') {
    // A function, so a `$` of the name is not read as a pattern.
    return concept ? t('register', 'emptyConcept').replace('{{concept}}', () => concept.name) : t('search', 'errGeneric');
  }
  const term = concept?.terms[Number(term_index)];
  if (!term) return t('search', 'errGeneric');
  const text = term.kind === 'mesh' ? term.heading : term.text;
  return t('register', 'badCharacter').replace('{{term}}', () => text);
}

/** `asked`: a check and a word count save nothing, so only a lost run may have saved the search. */
export function registerErrorMessage(
  error: unknown,
  reading: NamedFrom,
  asked: 'check' | 'words' | 'run',
): string {
  if (asked !== 'run') {
    if (isSearchUnavailable(error)) return t('search', 'errCheckUnavailable');
    if (isSourceUnanswered(error)) return t('register', 'notChecked');
  }
  if (isAnswerLost(error)) return t('search', 'errLost');
  if (!(error instanceof ApiError)) return t('search', 'errGeneric');
  if (isRateLimited(error)) return t('search', 'errTryLater');
  if (isRouteMissing(error)) return t('search', 'errUnavailable');
  switch (error.code) {
    case 'SERVICE_UNAVAILABLE':
      return t('search', 'errUnavailable');
    case 'EXTERNAL_SERVICE_ERROR':
      return t('register', error.details?.reason === 'data_changed' ? 'errDataChanged' : 'errDown');
    case 'STRATEGY_CHANGED':
      return t('register', 'changed');
    case 'REGISTER_EXPRESSION_REFUSED':
      return refusedExpression(error, reading);
    case 'SEARCH_TOO_LARGE': {
      const {count, limit} = error.details ?? {};
      return `${registerTooManyMessage(Number(count), Number(limit))} ${t('register', 'tooManySplit')}`;
    }
  }
  // Who may not, and what is happening to a search, in the server's own words.
  return [403, 404, 409].includes(error.status) ? error.message : t('search', 'errGeneric');
}
