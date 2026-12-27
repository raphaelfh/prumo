/**
 * The dates and languages of a strategy with concepts, each with its reason. A whole limit enters the
 * strategy as it is written; what is not whole yet is held by the view, and never sent.
 */
import {useId, useRef, type ReactNode} from 'react';

import {MAX_REASON_LENGTH} from '@/components/search/strategy/LimitDialog';
import {Checkbox} from '@/components/ui/checkbox';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {fieldId, PLAN_PREFIX} from '@/lib/protocol/fields';
import {fill} from '@/lib/reporting/fill';
import {overOf, writtenFrom, type Limits, type Over} from '@/lib/search/limitOver';
import {oneLine, type BlocksStrategy} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

type Language = NonNullable<Limits['languages']>['languages'][number];

const LANGUAGES: Language[] = [
  'english',
  'portuguese',
  'spanish',
  'french',
  'german',
  'italian',
  'chinese',
  'japanese',
  'korean',
  'russian',
  'polish',
  'turkish',
];
/** The bounds of the server. */
const FIRST_DAY = '1800-01-01';
const LAST_DAY = '3000-12-31';

type DateBox = 'from' | 'to';
interface Written {
  over: Over;
  reason: string;
  /** Its limit was just taken off by emptying it: the reason stays in sight for another value, and asks for none. */
  takenOff?: boolean;
}
interface WrittenDates extends Written {
  from: string;
  to: string;
  /** The boxes with a date typed in part. Such a box reads as empty: it must not be dropped unsaid. */
  part: DateBox[];
}
interface WrittenLanguages extends Written {
  chosen: Language[];
}

/** What is written and not in the strategy; null where the strategy says it all. */
export interface HeldLimits {
  dates: WrittenDates | null;
  languages: WrittenLanguages | null;
}
export const NOTHING_HELD: HeldLimits = {dates: null, languages: null};

/** The person has taken this version of the strategy: what they hold is written over it now. */
export function heldOver({dates, languages}: HeldLimits, {limits}: BlocksStrategy, saved: StrategyRead | null): HeldLimits {
  return {
    dates: dates && {...dates, over: overOf(limits?.dates, saved)},
    languages: languages && {...languages, over: overOf(limits?.languages, saved)},
  };
}

const PROBLEM_COPY = {reason: 'needReason', choice: 'needChoice', date: 'needDate', part: 'partDate'} as const;
type Problem = keyof typeof PROBLEM_COPY;
export type LimitProblems = {[kind in keyof HeldLimits]: Problem | null};
export const NO_PROBLEM: LimitProblems = {dates: null, languages: null};

const noDate = ({from, to, part}: WrittenDates) => !from && !to && part.length === 0;

function datesProblem(dates: WrittenDates): Problem | null {
  const {from, to, part, reason} = dates;
  if (part.length > 0) return 'part';
  const outside = [from, to].some((day) => day !== '' && (day < FIRST_DAY || day > LAST_DAY));
  if (noDate(dates) || outside || (from !== '' && to !== '' && from > to)) return 'date';
  return reason.trim() ? null : 'reason';
}

function languagesProblem({chosen, reason}: WrittenLanguages): Problem | null {
  if (chosen.length === 0) return 'choice';
  return reason.trim() ? null : 'reason';
}

/** What keeps each held limit out of the strategy. */
export function limitProblems({dates, languages}: HeldLimits): LimitProblems {
  return {
    dates: dates && !dates.takenOff ? datesProblem(dates) : null,
    languages: languages && !languages.takenOff ? languagesProblem(languages) : null,
  };
}

interface StrategyLimitsProps {
  document: BlocksStrategy;
  /** The version of the strategy the document stands on. */
  saved: StrategyRead | null;
  held: HeldLimits;
  onHold: (held: Partial<HeldLimits>) => void;
  /** What *Done* said of them. */
  problems: LimitProblems;
  /** A conflict waits for its answer, or the person may only read. */
  locked: boolean;
  onEdit: StrategyDraft['edit'];
}

export function StrategyLimits({document, saved, held, onHold, problems, locked, onEdit}: StrategyLimitsProps) {
  const id = useId();
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const limits = document.limits ?? {};
  /** A limit somebody else changed since it was begun is not written over unseen: the save then meets a conflict. */
  const edit = (change: Partial<Limits>, kind: keyof HeldLimits, over: Over) =>
    onEdit({...document, limits: {...limits, ...change}}, writtenFrom(over, limits[kind]));

  const dates: WrittenDates = held.dates ?? {
    from: limits.dates?.from_date ?? '',
    to: limits.dates?.to_date ?? '',
    reason: limits.dates?.reason ?? '',
    part: [],
    over: overOf(limits.dates, saved),
  };
  const languages: WrittenLanguages = held.languages ?? {
    chosen: limits.languages?.languages ?? [],
    reason: limits.languages?.reason ?? '',
    over: overOf(limits.languages, saved),
  };

  /** A reason with nothing to limit: held, unless it is blank too. */
  const reasonAlone = <T extends Written>(next: T, before: Written, taken: boolean, change: Partial<Written>): T | null =>
    next.reason.trim() ? {...next, takenOff: taken || (before.takenOff === true && change.reason === undefined)} : null;

  const partial = (): DateBox[] =>
    ([['from', fromRef], ['to', toRef]] as const).flatMap(([name, {current}]) => (current?.validity.badInput ? [name] : []));

  const writeDates = (change: Partial<WrittenDates>) => {
    const next: WrittenDates = {...dates, ...change, part: partial(), takenOff: false};
    if (noDate(next)) {
      const taken = Boolean(limits.dates) && edit({dates: null}, 'dates', dates.over);
      return onHold({dates: reasonAlone(taken ? {...next, over: overOf(null, saved)} : next, dates, taken, change)});
    }
    const whole = {from_date: next.from || null, to_date: next.to || null, reason: next.reason};
    onHold({dates: datesProblem(next) === null && edit({dates: whole}, 'dates', dates.over) ? null : next});
  };
  // The browser tells nobody of a date begun or given up in part: it is asked when its box is left.
  const leaveDate = () => {
    if (partial().join() !== dates.part.join()) writeDates({});
  };

  const writeLanguages = (change: Partial<WrittenLanguages>) => {
    const next: WrittenLanguages = {...languages, ...change, takenOff: false};
    if (next.chosen.length === 0) {
      const taken = Boolean(limits.languages) && edit({languages: null}, 'languages', languages.over);
      return onHold({languages: reasonAlone(taken ? {...next, over: overOf(null, saved)} : next, languages, taken, change)});
    }
    const whole = {languages: next.chosen, reason: next.reason};
    onHold({languages: languagesProblem(next) === null && edit({languages: whole}, 'languages', languages.over) ? null : next});
  };

  const datesProblemId = `${id}-dates-problem`;
  const languagesProblemId = `${id}-languages-problem`;
  /** A date in part is about its own box; the other problems of the dates are about both. */
  const badBox = (name: DateBox) => problems.dates === 'date' || (problems.dates === 'part' && dates.part.includes(name));
  const boxes = [
    {name: 'from', label: t('protocolSearch', 'publishedFrom'), field: 'protocol_metadata.search_date_from'},
    {name: 'to', label: t('protocolSearch', 'publishedTo'), field: 'protocol_metadata.search_date_to'},
  ] as const;
  const partNames = boxes.filter(({name}) => dates.part.includes(name)).map(({label}) => label);
  const languagesId = `${id}-languages`;

  return (
    <>
      <div role="group" aria-label={t('protocolSearch', 'dates')} className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          {boxes.map(({name, label, field}) => {
            const boxId = fieldId(field, PLAN_PREFIX);
            return (
              <div key={name} className="space-y-1.5">
                <Label htmlFor={boxId}>{label}</Label>
                <Input
                  ref={name === 'from' ? fromRef : toRef}
                  id={boxId}
                  type="date"
                  size="sm"
                  min={FIRST_DAY}
                  max={LAST_DAY}
                  disabled={locked}
                  aria-invalid={badBox(name)}
                  aria-describedby={badBox(name) ? datesProblemId : undefined}
                  value={dates[name]}
                  onChange={(event) => writeDates({[name]: event.target.value})}
                  onBlur={leaveDate}
                />
              </div>
            );
          })}
        </div>
        <Reason
          label={t('protocolSearch', 'datesReason')}
          placeholder={t('protocolSearch', 'datesReasonHint')}
          value={dates.reason}
          onChange={(reason) => writeDates({reason})}
          locked={locked}
          problemId={problems.dates === 'reason' ? datesProblemId : undefined}
        />
        {problems.dates && (
          <ProblemLine id={datesProblemId}>
            {fill(t('strategy', PROBLEM_COPY[problems.dates]), {name: partNames.join(', ')})}
          </ProblemLine>
        )}
      </div>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <p id={languagesId} className="font-medium text-foreground">
            {t('protocolSearch', 'languages')}
          </p>
          <div
            role="group"
            aria-labelledby={languagesId}
            aria-describedby={problems.languages === 'choice' ? languagesProblemId : undefined}
            className="grid grid-cols-2 gap-2 sm:grid-cols-3 [@media(pointer:coarse)]:gap-y-0"
          >
            {LANGUAGES.map((language, index) => (
              // On touch the whole row is the target, so the box needs none of its own over the next.
              <label key={language} className="flex items-center gap-1.5 [@media(pointer:coarse)]:min-h-11">
                <Checkbox
                  className="[@media(pointer:coarse)]:after:hidden"
                  // "Go to field" for the languages comes to the first of them.
                  id={index === 0 ? fieldId('protocol_metadata.language_restrictions', PLAN_PREFIX) : undefined}
                  disabled={locked}
                  checked={languages.chosen.includes(language)}
                  onCheckedChange={(checked) =>
                    writeLanguages({
                      // In the order listed, whatever the order of the presses.
                      chosen: LANGUAGES.filter((one) => (one === language ? checked === true : languages.chosen.includes(one))),
                    })
                  }
                />
                {t('strategy', language)}
              </label>
            ))}
          </div>
        </div>
        <Reason
          label={t('protocolSearch', 'languagesReason')}
          placeholder={t('protocolSearch', 'languagesReasonHint')}
          value={languages.reason}
          onChange={(reason) => writeLanguages({reason})}
          locked={locked}
          problemId={problems.languages === 'reason' ? languagesProblemId : undefined}
        />
        {problems.languages && (
          <ProblemLine id={languagesProblemId}>{t('strategy', PROBLEM_COPY[problems.languages])}</ProblemLine>
        )}
      </div>
    </>
  );
}

function ProblemLine({id, children}: {id: string; children: ReactNode}) {
  return (
    <p id={id} role="alert" className="text-destructive">
      {children}
    </p>
  );
}

interface ReasonProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (reason: string) => void;
  locked: boolean;
  /** The line that says what is wrong with it. */
  problemId: string | undefined;
}

function Reason({label, placeholder, value, onChange, locked, problemId}: ReasonProps) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        size="sm"
        placeholder={placeholder}
        maxLength={MAX_REASON_LENGTH}
        disabled={locked}
        aria-invalid={problemId !== undefined}
        aria-describedby={problemId}
        value={value}
        onChange={(event) => onChange(oneLine(event.target.value))}
      />
    </div>
  );
}
