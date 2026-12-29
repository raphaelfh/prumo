/** One note of the report: its name, what it is for and how it stands, over a body that keeps what is typed while it is closed. */
import {ChevronRight} from 'lucide-react';
import {useId, useState, type ReactNode} from 'react';

import {FieldHint} from '@/components/patterns/FieldHint';
import {useUnfinishedInside} from '@/hooks/search/useUnfinishedInside';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

/** The button that folds a row or the whole block. */
export const FOLD =
  'flex min-w-0 items-center gap-1.5 rounded-md text-left font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11';

export function FoldMark({open}: {open: boolean}) {
  return (
    <ChevronRight
      aria-hidden="true"
      strokeWidth={1.5}
      className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
    />
  );
}

/** How a note stands, in words. */
export function NoteState({id, children}: {id: string; children: string}) {
  return (
    <span id={id} className="ml-auto max-w-1/2 rounded-md wrap-anywhere bg-muted px-1.5 py-0.5 text-xs text-foreground">
      {children}
    </span>
  );
}

interface NoteRowProps {
  name: string;
  hint: string;
  state: string;
  /** It holds something, which a print shows even while the row is closed. */
  noted: boolean;
  onUnfinished: OnUnfinished;
  /** `titleId` names the form in it. */
  children: (row: {titleId: string; onUnfinished: OnUnfinished}) => ReactNode;
}

export function NoteRow({name, hint, state, noted, onUnfinished, children}: NoteRowProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const inside = useUnfinishedInside(onUnfinished);
  const titleId = `${id}-title`;
  return (
    <section aria-labelledby={titleId} className="border-t border-border/40 py-1.5 last:pb-0">
      <div className="flex min-h-7 items-center gap-1">
        <h3 className="min-w-0">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            aria-describedby={`${id}-state`}
            className={FOLD}
            onClick={() => setOpen((shown) => !shown)}
          >
            <FoldMark open={open} />
            <span id={titleId}>{name}</span>
          </button>
        </h3>
        <FieldHint label={name} hint={hint} />
        <NoteState id={`${id}-state`}>{!open && inside.unfinished ? t('strategy', 'notFinished') : state}</NoteState>
      </div>
      <div id={`${id}-body`} hidden={!open} data-prints={noted || undefined} className="py-2 pl-5">
        {children({titleId, onUnfinished: inside.onUnfinished})}
      </div>
    </section>
  );
}
