/** One limit being written. It enters the strategy by *Add*, whole and with its reason. */
import {useId, useState} from 'react';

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
import {t} from '@/lib/copy';
import {oneLine, type BlocksStrategy} from '@/lib/search/strategyDocument';

type Limits = NonNullable<BlocksStrategy['limits']>;
/** Dates and languages are written in the panel "Where and when to search". */
export type LimitKind = 'types' | 'humans';
type PublicationType = NonNullable<Limits['types']>['types'][number];

export const LIMIT_COPY = {
  dates: 'limitDates',
  languages: 'limitLanguage',
  types: 'limitType',
  humans: 'limitHumans',
} as const;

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
/** The bound of the server. */
export const MAX_REASON_LENGTH = 300;

/** What is written in the dialog. Its holder keeps it, so it is still there when the dialog comes back on screen. */
export interface LimitValues {
  chosen: string[];
  reason: string;
}

const PROBLEM_COPY = {reason: 'needReason', choice: 'needChoice'} as const;
type Problem = keyof typeof PROBLEM_COPY;

interface LimitDialogProps {
  kind: LimitKind;
  open: boolean;
  values: LimitValues;
  onChange: (change: Partial<LimitValues>) => void;
  /** A conflict waits for its answer: nothing can be added. */
  locked: boolean;
  onClose: () => void;
  onAdd: (limit: Partial<Limits>) => void;
  onCloseAutoFocus: (event: Event) => void;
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
        <LimitForm kind={kind} onClose={onClose} {...form} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted with the dialog's content: what it said of a problem goes with it. */
function LimitForm({kind, values, onChange, locked, onClose, onAdd}: Omit<LimitDialogProps, 'open' | 'onCloseAutoFocus'>) {
  const id = useId();
  const {chosen, reason} = values;
  const [problem, setProblem] = useState<Problem | null>(null);

  const change = (written: Partial<LimitValues>) => {
    onChange(written);
    setProblem(null);
  };

  const add = () => {
    if (locked) return;
    const written = reason.trim();
    const missing = kind === 'types' && chosen.length === 0 ? 'choice' : !written ? 'reason' : null;
    setProblem(missing);
    if (missing) return;
    // In the order listed, whatever the order of the presses.
    if (kind === 'types') onAdd({types: {types: TYPES.filter((name) => chosen.includes(name)), reason: written}});
    else onAdd({humans: {reason: written}});
  };

  const describedBy = (about: Problem) => (problem === about ? `${id}-problem` : undefined);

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
        {kind === 'types' && (
          <div
            role="group"
            aria-label={t('strategy', LIMIT_COPY[kind])}
            aria-describedby={describedBy('choice')}
            className="grid grid-cols-2 gap-2"
          >
            {TYPES.map((choice) => (
              <label key={choice} className="flex items-center gap-1.5">
                <Checkbox
                  checked={chosen.includes(choice)}
                  onCheckedChange={(checked) =>
                    change({chosen: checked === true ? [...chosen, choice] : chosen.filter((name) => name !== choice)})
                  }
                />
                {choice}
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
            onChange={(event) => change({reason: oneLine(event.target.value)})}
          />
        </div>
        {problem && (
          <p id={`${id}-problem`} role="alert" className="text-destructive">
            {t('strategy', PROBLEM_COPY[problem])}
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
