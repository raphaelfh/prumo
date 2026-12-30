/** What the screens say of the random check, state by state, and the one step it has. */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {screeningCheck} from '@/lib/copy/screeningCheck';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import {screeningErrorMessage} from '@/lib/screening/errors';
import type {ScreeningAiAcceptance, ScreeningAiCheckRead} from '@/services/screeningAiService';

type Key = keyof typeof screeningCheck;

const say = (key: Key, vars: Record<string, string | number> = {}) => fill(t('screeningCheck', key), vars);

/** How many kept records a check needs. */
const NEEDED = 10;

const counted = (n: number, one: Key, many: Key) => (n === 1 ? say(one) : say(many, {n: count(n)}));

export const isOpen = ({state}: Pick<ScreeningAiCheckRead, 'state'>): boolean =>
  state === 'open' || state === 'paused' || state === 'ready';

const short = ({kept}: ScreeningAiCheckRead) => say('short', {kept});

export const progressText = (check: ScreeningAiCheckRead): string =>
  say('progress', {short: short(check), answered: count(check.answered)});

interface CheckLineText {
  text: string;
  /** `gap`: open the first record the person passed. `result`: end the check and see it. `close`: end it without one. */
  step: 'gap' | 'result' | 'close' | null;
}

/** The line of an open check. */
export function checkLine(check: ScreeningAiCheckRead, canManage: boolean): CheckLineText {
  if (check.state === 'paused') {
    return {text: canManage ? `${say('paused')} ${say('pausedHow')}` : say('paused'), step: null};
  }
  if (check.state === 'ready') {
    if (check.kept < NEEDED) return {text: say('tooFew'), step: canManage ? 'close' : null};
    return canManage ? {text: say('tenKept'), step: 'result'} : {text: `${say('tenKept')} ${say('managerSees')}`, step: null};
  }
  const passed = check.waiting_for_me?.length ?? 0;
  const progress = progressText(check);
  if (passed > 0) return {text: `${progress} ${counted(passed, 'passedOne', 'passedMany')}`, step: 'gap'};
  return {text: check.waits_for_others ? `${progress} ${say('waitsForOthers')}` : progress, step: null};
}

/** Said once after an answer, and in the answer bar. The count stands still while the person
 *  left out a record; without the name of the check it stays one line there. */
export function saidAfterAnswer(check: ScreeningAiCheckRead, canManage: boolean): string {
  if (check.state === 'paused') return say('paused');
  if (check.state !== 'ready') {
    const skipped = check.waiting_for_me?.length ?? 0;
    return skipped > 0 ? say('skipped', {kept: check.kept, n: count(skipped)}) : short(check);
  }
  if (check.kept < NEEDED) return say('tooFew');
  return `${say('tenKept')} ${say(canManage ? 'youSee' : 'managerSees')}`;
}

interface Found {
  answered: number;
  kept: number;
  dropped: number;
  shown_percent: number;
}

/** The result itself, with its bound. */
export function foundText({answered, kept, dropped, shown_percent: percent}: Found): string {
  let droppedKey: Key = 'dropped';
  if (dropped === 0) droppedKey = 'droppedNone';
  else if (dropped === kept) droppedKey = 'droppedAll';
  return [
    say('kept', {kept: count(kept), answered: count(answered)}),
    say(droppedKey, {n: count(dropped)}),
    say(dropped === 0 ? 'boundNone' : 'bound', {percent}),
  ].join(' ');
}

/** What a finished check found, and what stands beside it only when it is so. Empty without a result. */
export function resultLines({result, number, left_the_review: left}: ScreeningAiCheckRead): string[] {
  if (!result) return [];
  const {placed_before: placed, seen_before: seen, at} = result;
  return [
    foundText(result),
    say('holdsFor', {date: formatLocalDate(at)}),
    ...(placed > 0 ? [counted(placed, 'placedOne', 'placedMany')] : []),
    ...(seen > 0 ? [counted(seen, 'seenOne', 'seenMany')] : []),
    ...(left > 0 ? [counted(left, 'leftOne', 'leftMany')] : []),
    ...(number && number > 1 ? [say('again', {number})] : []),
  ];
}

/** Of a start, and of letting the AI decide. */
type WhyNot = NonNullable<ScreeningAiCheckRead['why_not'] | ScreeningAiAcceptance['why_not']>;

const WHY: Record<Exclude<WhyNot, 'check_open'>, Key> = {
  ai_off: 'whyAiOff',
  no_full_text: 'whyNoFullText',
  no_criteria: 'whyNoCriteria',
  deciding: 'whyDeciding',
  not_read: 'whyNotRead',
  too_few: 'whyTooFew',
  criteria_changed: 'whyCriteriaChanged',
  few_left: 'whyFewLeft',
};
/** Those of a write alone. */
const REFUSED: Record<string, Key> = {
  ...WHY,
  paused: 'whyPaused',
  waiting: 'whyWaiting',
  ended: 'whyEnded',
  no_result: 'whyNoResult',
  stopped: 'whyStopped',
};

/** Why a check cannot start, or the AI cannot decide by it. */
export const whyNotText = (why: WhyNot): string =>
  why === 'check_open' ? t('screening', 'errAiCheckOpen') : say(WHY[why]);

/** Somebody else ended the check first. */
export const isEndedElsewhere = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'SCREENING_AI_CHECK_NOT_READY' && error.details?.why === 'ended';

/** Why a write of the check, or of what the AI decides by it, was refused. */
export function checkErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError) || error.code !== 'SCREENING_AI_CHECK_NOT_READY') return screeningErrorMessage(error);
  const why = error.details?.why;
  if (why === 'check_open') return whyNotText(why);
  return typeof why === 'string' && Object.hasOwn(REFUSED, why) ? say(REFUSED[why]) : screeningErrorMessage(error);
}
