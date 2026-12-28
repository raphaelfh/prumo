/** The state of a source: an icon and its words on a soft fill. The words alone say it, the colour only helps. */
import {CalendarClock, Check, CircleX, LoaderCircle, Minus, TriangleAlert, type LucideIcon} from 'lucide-react';

import type {SourceTone} from '@/lib/search/rowStatus';
import {cn} from '@/lib/utils';

const LOOK: Record<SourceTone, {icon: LucideIcon; ink: string; fill: string}> = {
  planned: {icon: CalendarClock, ink: 'text-info', fill: 'bg-info/10'},
  running: {icon: LoaderCircle, ink: 'text-info', fill: 'bg-info/10'},
  done: {icon: Check, ink: 'text-success', fill: 'bg-success/10'},
  attention: {icon: TriangleAlert, ink: 'text-warning', fill: 'bg-warning/10'},
  failed: {icon: CircleX, ink: 'text-destructive', fill: 'bg-destructive-text/10'},
  plain: {icon: Minus, ink: 'text-muted-foreground', fill: 'bg-muted'},
};

/** The icon alone, for a line that stands on the page. */
export function StateIcon({tone}: {tone: SourceTone}) {
  const {icon: Icon, ink} = LOOK[tone];
  return <Icon className={cn('mt-0.5 size-3.5 shrink-0', ink)} strokeWidth={1.5} aria-hidden="true" />;
}

export function SourceState({tone, children}: {tone: SourceTone; children: string}) {
  return (
    <p className={cn('inline-flex items-start gap-1.5 rounded-md px-1.5 py-0.5 text-foreground', LOOK[tone].fill)}>
      <StateIcon tone={tone} />
      {/* On the baseline of the pill, so that the name and the date beside it stand on the same line. */}
      <span className="self-baseline wrap-anywhere">{children}</span>
    </p>
  );
}
