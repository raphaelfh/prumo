/** What the screens without a strategy are made of: a block, the protocol's text, one part of the question. */
import {useId, type ReactNode} from 'react';

import {ClampedText} from '@/components/patterns/ClampedText';
import {ConceptChip} from '@/components/search/strategy/ConceptChip';
import {Checkbox} from '@/components/ui/checkbox';
import {Skeleton} from '@/components/ui/skeleton';
import type {Hue} from '@/lib/search/conceptHues';
import {cn} from '@/lib/utils';
import type {StrategyPageRead} from '@/services/strategyService';

export type QuestionPart = StrategyPageRead['concepts'][number];

interface StartBlockProps {
  title: string;
  lead?: ReactNode;
  /** The block to begin with. */
  tinted?: boolean;
  children?: ReactNode;
}

export function StartBlock({title, lead, tinted = false, children}: StartBlockProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('grid gap-3 rounded-lg p-4', tinted ? 'bg-info/10' : 'border')}>
      <div>
        <h3 id={id} className="text-sm font-semibold text-foreground">{title}</h3>
        {lead && <div className="text-muted-foreground">{lead}</div>}
      </div>
      {children}
    </section>
  );
}

export function ProtocolText({text}: {text: string}) {
  return (
    <div className="min-w-0 rounded-md border bg-background px-3 py-2">
      <ClampedText text={text} className="font-mono text-xs/5 wrap-anywhere" />
    </div>
  );
}

/** What the protocol has is still being read. */
export function StartSkeleton() {
  return (
    <div data-testid="start-skeleton" aria-hidden="true" className="grid gap-3 rounded-lg border p-4">
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

const ROW = 'grid items-start gap-x-2.5 gap-y-0.5 border-t py-2 first:border-t-0 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-3';

interface PartRowProps {
  part: QuestionPart;
  /** Its place in the strategy it would start; `null` while it is not taken. */
  number: number | null;
  hue: Hue | null;
  /** Absent for who only reads. */
  tick?: {disabled: boolean; describedBy?: string; onChange: (on: boolean) => void};
}

export function PartRow({part, number, hue, tick}: PartRowProps) {
  const id = useId();
  const off = number === null;
  const said = (
    <>
      <ConceptChip sign={{number, hue}} on="page" />
      <span id={`${id}-name`} className={cn('min-w-0 font-medium wrap-anywhere', off ? 'text-muted-foreground' : 'text-foreground')}>
        {part.name}
      </span>
      <span
        id={`${id}-text`}
        className={cn(
          'min-w-0 whitespace-pre-wrap wrap-anywhere @[36rem]/strategy:col-start-auto',
          tick ? 'col-start-3' : 'col-start-2',
          off ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {part.description}
      </span>
    </>
  );
  if (!tick) {
    return <div className={cn(ROW, 'grid-cols-[1.25rem_1fr] @[36rem]/strategy:grid-cols-[1.25rem_9rem_1fr]')}>{said}</div>;
  }
  return (
    <label
      className={cn(ROW, 'grid-cols-[1rem_1.25rem_1fr] @[36rem]/strategy:grid-cols-[1rem_1.25rem_9rem_1fr]')}
    >
      <Checkbox
        className="mt-0.5"
        checked={!off}
        disabled={tick.disabled}
        aria-labelledby={`${id}-name`}
        aria-describedby={cn(`${id}-text`, tick.describedBy)}
        onCheckedChange={(on) => tick.onChange(on === true)}
      />
      {said}
    </label>
  );
}
