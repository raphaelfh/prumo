/** The header of a concept, which opens and closes it, and the line that says what waits in it while it is closed. */
import {ChevronRight} from 'lucide-react';
import {useId} from 'react';

import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {cn} from '@/lib/utils';

interface ConceptHeaderProps {
  /** Its place in the query, from 1. */
  number: number;
  name: string;
  /** How many it has. */
  terms: number;
  open: boolean;
  /** The part it opens and closes. */
  panelId: string;
  /** Empty while it is open. */
  notes: string[];
  onToggle: () => void;
}

export function ConceptHeader({number, name, terms, open, panelId, notes, onToggle}: ConceptHeaderProps) {
  const notesId = useId();
  return (
    <div>
      <h3>
        <button
          type="button"
          data-concept-header
          aria-expanded={open}
          aria-controls={panelId}
          aria-describedby={notesId}
          onClick={onToggle}
          className="relative flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left hover:bg-muted/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [@media(pointer:coarse)]:min-h-11"
        >
          <span className="grid size-5 shrink-0 place-items-center rounded-sm bg-muted text-xs font-medium text-foreground tabular-nums">
            <span className="sr-only">{fill(t('strategy', 'numberedConcept'), {n: number})}</span>
            <span aria-hidden="true">{number}</span>
          </span>{' '}
          <span className="min-w-0 flex-1 font-medium text-foreground">{name}</span>{' '}
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {terms === 1 ? t('strategy', 'termsOne') : fill(t('strategy', 'termsMany'), {n: terms})}
          </span>
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.5}
            className={cn('size-3.5 shrink-0 text-muted-foreground', open && 'rotate-90')}
          />
        </button>
      </h3>
      {/* Always there, so that what comes into it is read out. In line with the name. */}
      <p id={notesId} role="status" className="pl-8 text-xs text-muted-foreground empty:sr-only">
        {notes.join(' · ')}
      </p>
    </div>
  );
}
