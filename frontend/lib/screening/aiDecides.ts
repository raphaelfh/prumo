/** What the screens say of the AI deciding alone: before a manager lets it, while it does, and taking it back. */
import {t} from '@/lib/copy';
import type {screeningAiOnly} from '@/lib/copy/screeningAiOnly';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {foundText} from '@/lib/screening/aiOnly';
import {count, recordCount} from '@/lib/screening/aiView';
import {isCheckOpen, type Decides} from '@/lib/screening/home';
import type {
  ScreeningAiAcceptance,
  ScreeningAiCheckRead,
  ScreeningAiDecisionsRead,
} from '@/services/screeningAiService';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

type Key = keyof typeof screeningAiOnly;

const say = (key: Key, vars: Record<string, string | number> = {}) => fill(t('screeningAiOnly', key), vars);

/** One sentence by its number; none for none. */
const counted = (n: number, one: Key, many: Key): string[] => {
  if (n === 0) return [];
  return [n === 1 ? say(one) : say(many, {n: count(n), records: recordCount(n)})];
};

/** The criterion the AI excluded by; none while a random check is open, also of a list that was read before it. */
export const criterionOfAi = (row: ScreeningRecordRow, config: ScreeningConfigRead): string | null =>
  isCheckOpen(config) ? null : (row.ai_decision?.criterion ?? null);

/** What an acceptance would do now. `decides`: who does until then. */
export function acceptanceLines(acceptance: ScreeningAiAcceptance, decides: Decides | null): string[] {
  const {exclude, include, person, not_covered: outside, stop_waiting: waiting, affected} = acceptance;
  const [excludes = say('excludesNone')] = counted(exclude ?? 0, 'excludesOne', 'excludes');
  const moved = affected ?? 0;
  return [
    `${excludes} ${say('keeps', {kept: recordCount(include ?? 0), left: recordCount(person ?? 0)})}`,
    ...counted(outside ?? 0, 'notCoveredOne', 'notCovered'),
    ...(decides === 'two_people' ? [[say('oneAnswer'), ...counted(waiting ?? 0, 'haveOneOne', 'haveOne')].join(' ')] : []),
    ...(moved > 0
      ? [moved === 1 ? t('screening', 'affectedNoticeOne') : fill(t('screening', 'affectedNotice'), {n: count(moved)})]
      : []),
  ];
}

/** The checks before the one on the page, newest first. */
export const earlierLines = ({check_id: shown, earlier = []}: ScreeningAiCheckRead): string[] =>
  earlier
    .filter((one) => one.check_id !== shown)
    .map(({number, ended_at: at, answered, kept, dropped, shown_percent: percent}) => {
      const of = {number, date: formatLocalDate(at)};
      return dropped === null || percent === null
        ? say('earlierNone', {...of, kept: count(kept), answered: count(answered)})
        : say('earlierFound', {...of, found: foundText({answered, kept, dropped, shown_percent: percent})});
    });

/** Who let the AI decide and when, and that it stopped. */
export function acceptedLines({by, at, stopped_at: stopped}: NonNullable<ScreeningAiCheckRead['accepted']>): string[] {
  const date = formatLocalDate(at);
  return [
    by === null ? say('acceptedNoName', {date}) : say('accepted', {name: by, date}),
    ...(stopped ? [say('stoppedOn', {date: formatLocalDate(stopped)})] : []),
  ];
}

/** It has records left and is at work, as far as the server knows. */
export const isDeciding = ({to_go: left, paused, stalled}: ScreeningAiDecisionsRead): boolean =>
  left > 0 && !paused && !stalled;

/** How far the AI is, and what it decided once it is done. `isChecking`: a later random check is open. */
export function decidingLine(read: ScreeningAiDecisionsRead, isChecking: boolean): {text: string; canContinue: boolean} {
  const {to_go: left, paused, stalled, excluded, kept, left_to_people: people} = read;
  if (left === 0) {
    const text = say('done', {excluded: recordCount(excluded), kept: recordCount(kept), left: recordCount(people)});
    return {text, canContinue: false};
  }
  let key: Key = 'deciding';
  if (paused) key = isChecking ? 'waits' : 'paused';
  else if (stalled) key = 'stalled';
  return {text: say(key, {records: recordCount(left)}), canContinue: key === 'stalled'};
}

/** What taking the decisions back does. `isInForce`: the AI is who decides now. */
export function takeBackLines(
  {returned, answered, read_at_full_text: readFurther}: ScreeningAiDecisionsRead['take_back'],
  isInForce: boolean,
): string {
  const [returns = say('returnedNone')] = counted(returned, 'returnedOne', 'returned');
  return [
    returns,
    ...counted(answered, 'answeredOne', 'answered'),
    ...counted(readFurther, 'readFurtherOne', 'readFurther'),
    ...(isInForce ? [say('stops')] : []),
    say('noSecondCheck'),
  ].join(' ');
}
