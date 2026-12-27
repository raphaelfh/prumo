/** One limit being written. It enters the strategy by *Add*, whole and with its reason. */
import {useId, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {oneLine, type BlocksStrategy} from '@/lib/search/strategyDocument';

type Limits = NonNullable<BlocksStrategy['limits']>;
export type LimitKind = keyof Limits;
type Language = NonNullable<Limits['languages']>['languages'][number];
type PublicationType = NonNullable<Limits['types']>['types'][number];

export const LIMIT_COPY = {
  dates: 'limitDates',
  languages: 'limitLanguage',
  types: 'limitType',
  humans: 'limitHumans',
} as const;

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
/** PubMed's own names, sent as they are shown. */
const TYPES: PublicationType[] = [
  'Randomized Controlled Trial',
  'Controlled Clinical Trial',
  'Clinical Trial',
  'Multicenter Study',
  'Comparative Study',
  'Observational Study',
  'Validation Study',
  'Systematic Review',
  'Meta-Analysis',
  'Review',
  'Case Reports',
  'Guideline',
];
/** The bounds of the server: the years of a date and the length of a reason. */
const FIRST_DAY = '1800-01-01';
const LAST_DAY = '3000-12-31';
const MAX_REASON_LENGTH = 300;

const PROBLEM_COPY = {reason: 'needReason', choice: 'needChoice', date: 'needDate', part: 'partDate'} as const;
type Problem = keyof typeof PROBLEM_COPY;

interface LimitDialogProps {
  kind: LimitKind;
  open: boolean;
  /** A conflict waits for its answer: nothing can be added. */
  locked: boolean;
  onClose: () => void;
  onAdd: (limit: Partial<Limits>) => void;
  onCloseAutoFocus: (event: Event) => void;
  onUnfinished: OnUnfinished;
}

export function LimitDialog({kind, open, onClose, onCloseAutoFocus, ...form}: LimitDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="sm"
        onCloseAutoFocus={onCloseAutoFocus}
        // Only *Humans* has a description.
        {...(kind !== 'humans' && {'aria-describedby': undefined})}
      >
        <LimitForm kind={kind} open={open} onClose={onClose} {...form} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted with the dialog's content, so each opening starts empty. */
function LimitForm({kind, open, locked, onClose, onAdd, onUnfinished}: Omit<LimitDialogProps, 'onCloseAutoFocus'>) {
  const id = useId();
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The date boxes typed in part, when that is the problem. */
  const [partial, setPartial] = useState<('from' | 'to')[]>([]);
  // A closed dialog may stay mounted while it fades: it holds nothing any more.
  useUnfinished(open && [from, to, ...chosen, reason].some((value) => value.trim() !== ''), onUnfinished);

  const badDates = () =>
    (!from && !to) ||
    (from !== '' && to !== '' && from > to) ||
    [from, to].some((day) => day !== '' && (day < FIRST_DAY || day > LAST_DAY));

  const add = () => {
    if (locked) return;
    const written = reason.trim();
    // A date typed in part reads as none: it must not be dropped unsaid.
    const inPart = (
      [
        ['from', fromRef.current],
        ['to', toRef.current],
      ] as const
    ).flatMap(([name, input]) => (input?.validity.badInput ? [name] : []));
    setPartial(inPart);
    const missing = inPart.length
      ? 'part'
      : kind === 'dates' && badDates()
        ? 'date'
        : (kind === 'languages' || kind === 'types') && chosen.length === 0
          ? 'choice'
          : !written
            ? 'reason'
            : null;
    setProblem(missing);
    if (missing) return;
    // In the order listed, whatever the order of the presses.
    if (kind === 'dates') onAdd({dates: {from_date: from || null, to_date: to || null, reason: written}});
    else if (kind === 'languages') {
      onAdd({languages: {languages: LANGUAGES.filter((name) => chosen.includes(name)), reason: written}});
    } else if (kind === 'types') {
      onAdd({types: {types: TYPES.filter((name) => chosen.includes(name)), reason: written}});
    } else onAdd({humans: {reason: written}});
  };

  const describedBy = (about: Problem) => (problem === about ? `${id}-problem` : undefined);
  /** A date in part is about its own box; the other problems of the dates are about both. */
  const badBox = (name: 'from' | 'to') => problem === 'date' || (problem === 'part' && partial.includes(name));
  const choices = kind === 'languages' ? LANGUAGES : kind === 'types' ? TYPES : [];
  const dates = [
    {name: 'from', ref: fromRef, value: from, set: setFrom},
    {name: 'to', ref: toRef, value: to, set: setTo},
  ] as const;

  return (
    <form
      noValidate
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t('strategy', LIMIT_COPY[kind])}</DialogTitle>
        {kind === 'humans' && <DialogDescription>{t('strategy', 'limitHumansHelp')}</DialogDescription>}
      </DialogHeader>
      <DialogBody className="space-y-3 text-[13px]">
        {kind === 'dates' && (
          <div className="grid grid-cols-2 gap-2">
            {dates.map(({name, ref, value, set}) => (
              <div key={name} className="grid gap-2">
                <Label htmlFor={`${id}-${name}`}>{t('strategy', name)}</Label>
                <Input
                  ref={ref}
                  id={`${id}-${name}`}
                  type="date"
                  size="sm"
                  min={FIRST_DAY}
                  max={LAST_DAY}
                  aria-invalid={badBox(name)}
                  aria-describedby={badBox(name) ? `${id}-problem` : undefined}
                  value={value}
                  onChange={(event) => {
                    set(event.target.value);
                    setProblem(null);
                  }}
                />
              </div>
            ))}
          </div>
        )}
        {choices.length > 0 && (
          <div
            role="group"
            aria-label={t('strategy', LIMIT_COPY[kind])}
            aria-describedby={describedBy('choice')}
            className="grid grid-cols-2 gap-2"
          >
            {choices.map((choice) => (
              <label key={choice} className="flex items-center gap-1.5">
                <Checkbox
                  checked={chosen.includes(choice)}
                  onCheckedChange={(checked) => {
                    setChosen((now) => (checked === true ? [...now, choice] : now.filter((n) => n !== choice)));
                    setProblem(null);
                  }}
                />
                {kind === 'languages' ? t('strategy', choice as Language) : choice}
              </label>
            ))}
          </div>
        )}
        <div className="grid gap-2">
          <Label htmlFor={`${id}-reason`}>{t('strategy', 'reason')}</Label>
          <Input
            id={`${id}-reason`}
            size="sm"
            maxLength={MAX_REASON_LENGTH}
            aria-invalid={problem === 'reason'}
            aria-describedby={describedBy('reason')}
            value={reason}
            onChange={(event) => {
              setReason(oneLine(event.target.value));
              setProblem(null);
            }}
          />
        </div>
        {problem && (
          <p id={`${id}-problem`} role="alert" className="text-destructive">
            {fill(t('strategy', PROBLEM_COPY[problem]), {name: partial.map((name) => t('strategy', name)).join(', ')})}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t('common', 'cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={locked}>
          {t('strategy', 'add')}
        </Button>
      </DialogFooter>
    </form>
  );
}
