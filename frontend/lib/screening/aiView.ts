/** What the screens say of the AI match, state by state, and the one step a manager can take. */
import {t} from '@/lib/copy';
import type {screeningAi} from '@/lib/copy/screeningAi';
import {fill} from '@/lib/reporting/fill';
import type {
  ScreeningAiFindingsRead,
  ScreeningAiOffer,
  ScreeningAiOfferRead,
  ScreeningAiOrderRead,
  ScreeningAiProgressRead,
  ScreeningAiResultRead,
} from '@/services/screeningAiService';
import type {ScreeningRecordRow} from '@/services/screeningService';

type Key = keyof typeof screeningAi;
type Verdict = ScreeningAiFindingsRead['findings'][number]['verdict'];

const COUNT = new Intl.NumberFormat('en-US');
export const count = (n: number): string => COUNT.format(n);

const say = (key: Key, vars: Record<string, string | number> = {}) => fill(t('screeningAi', key), vars);

/** `1 record`, `1,204 records`. */
export const recordCount = (n: number): string =>
  n === 1 ? t('reporting', 'mRecordsOne') : fill(t('reporting', 'mRecords'), {n: count(n)});

/** Why there is no match to show. Null when there is one, and when the server says no more than that it is hidden. */
export function resultState(
  result: Pick<ScreeningAiResultRead, 'state'> &
    Partial<Pick<ScreeningAiResultRead, 'why_not_scored' | 'outdated_by'>>,
): string | null {
  if (result.state === 'not_read') return say('stateNotRead');
  if (result.state === 'not_scored') return say(result.why_not_scored === 'failed' ? 'stateFailed' : 'stateNoAbstract');
  if (result.state === 'outdated') return say(result.outdated_by === 'text' ? 'stateText' : 'stateCriteria');
  return null;
}

/** What stands beside a record whose findings and answer do not fit. */
export function unfitText(unfit: ScreeningAiResultRead['unfit'] | undefined): string | null {
  if (!unfit) return null;
  const criteria = unfit.criteria.join('; ');
  if (unfit.kind === 'against') return say(unfit.criteria.length > 1 ? 'unfitAgainstMany' : 'unfitAgainst', {criteria});
  return criteria ? `${say('unfitNothing')} ${say('unfitUnclear', {criteria})}` : say('unfitNothing');
}

/** "Barros 2022. AI match 71.", and why it does not fit the answer. */
export const resultText = (record: string, match: number, why: string | null): string =>
  [say('said', {record, match}), why].filter((part) => part !== null).join(' ');

const VERDICT = {
  met: 'verdictMet',
  not_met: 'verdictNotMet',
  unclear: 'verdictUnclear',
  not_mentioned: 'verdictNotMentioned',
} as const;

export const verdictWord = (verdict: Verdict): string => say(VERDICT[verdict]);

/** Two figures are as exact as the estimate is. */
export function tokensText(n: number): string {
  const rounded = n < 1000 ? n : Number(n.toPrecision(2));
  return rounded >= 1_000_000 ? say('million', {n: rounded / 1_000_000}) : count(rounded);
}

/** The offer as a person agrees to it: what is read and with what; what is left out; how far it goes. */
export function offerLines(offer: ScreeningAiOffer): string[] {
  const {model, records: n, no_abstract: without, price_level: level} = offer;
  const key = say(offer.key_owner === 'user' ? 'onYourKey' : 'onProjectKey');
  const reads = n === 0 ? say('offerLater', {model, key}) : say('offer', {records: recordCount(n), model, key});
  return [
    level === null ? reads : `${reads} ${say('priceLevel', {level})}`,
    ...[countLine(without, 'noAbstract')].filter((line) => line !== null),
    say('offerLimit', {n: count(offer.record_limit)}),
  ];
}

/** "AI has read 312 of 1,664." */
export const readLine = ({read, total}: ScreeningAiProgressRead): string =>
  say('readOf', {n: count(read), total: count(total)});

/** How many records are not read; null for none. */
export function countLine(n: number, key: 'noAbstract' | 'notRead'): string | null {
  if (n === 0) return null;
  if (n === 1) return say(key === 'noAbstract' ? 'noAbstractOne' : 'notReadOne');
  return say(key, {n: count(n)});
}

/** What the page says of the reading; nothing once it is done. */
export function readingLine(progress: ScreeningAiProgressRead): string | null {
  const {state, read, total} = progress;
  if (state === 'reading') return readLine(progress);
  return state === 'stopped' ? say('readingStopped', {n: count(read), total: count(total)}) : null;
}

/** What Setup says of the order while records come by match. */
export function orderLine(order: ScreeningAiOrderRead | undefined, isMissing: boolean): string {
  if (isMissing) return say('orderFailed');
  if (!order) return say('order');
  const {line, above, below} = order;
  const without = count(order.not_scored.length);
  const cut =
    line === null
      ? say('orderScored', {n: count(above.length + below.length), without})
      : say('orderCut', {above: count(above.length), below: count(below.length), without});
  return `${say('order')} ${cut}`;
}

/**
 * The rows by AI match, in groups. A row the order does not know was not read, as far as anybody knows. One group
 * over every row says something only beside a line: on which side all of them stand.
 */
export function groupsByMatch(
  rows: readonly ScreeningRecordRow[],
  {line, above, below}: ScreeningAiOrderRead,
): {name: string | null; rows: ScreeningRecordRow[]}[] {
  const byId = new Map(rows.map((row) => [row.assignment_id, row]));
  const placed = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const row = byId.get(id);
      byId.delete(id);
      return row ? [row] : [];
    });
  const groups = [
    {name: line === null ? say('groupScored') : say('aboveLine'), rows: placed(above)},
    {name: say('belowLine'), rows: placed(below)},
  ];
  const filled = [...groups, {name: say('groupNotScored'), rows: [...byId.values()]}].filter((group) => group.rows.length > 0);
  return filled.length === 1 && line === null ? [{name: null, rows: filled[0].rows}] : filled;
}

export type AiStep =
  | {kind: 'continue'}
  /** Under the consent that stands. */
  | {kind: 'read'; notRead: number}
  /** Under a new one. */
  | {kind: 'consent'; offer: ScreeningAiOffer};

/** The one thing a manager can do about the reading now. */
export function aiStep(progress: ScreeningAiProgressRead, read: ScreeningAiOfferRead | undefined): AiStep | null {
  if (progress.state === 'stopped') {
    if (progress.why === 'no_progress') return {kind: 'continue'};
    return read && read.offer.records > 0 ? {kind: 'consent', offer: read.offer} : null;
  }
  return progress.state === 'done' && read && read.not_read > 0 ? {kind: 'read', notRead: read.not_read} : null;
}

const WHY = {
  no_progress: 'whyNoProgress',
  limit_met: 'whyLimit',
  key_lost: 'whyKeyLost',
  not_manager: 'whyNotManager',
} as const;

/** Why the reading stopped, for who is told; null while it has not. */
export function stateLine(progress: ScreeningAiProgressRead, read: ScreeningAiOfferRead | undefined): string | null {
  if (progress.state !== 'stopped') return null;
  if (progress.why === null) return say('stopped');
  if (progress.why !== 'criteria_changed') return say(WHY[progress.why]);
  const outdated = read?.outdated ?? 0;
  if (outdated === 0) return say('whyCriteria');
  return outdated === 1 ? say('whyCriteriaReadOne') : say('whyCriteriaRead', {n: count(outdated)});
}
