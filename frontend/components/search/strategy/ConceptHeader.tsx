/** The header of a concept, which opens and closes it, and the line that says what waits in it while it is closed. */
import {ChevronRight} from 'lucide-react';
import {useId} from 'react';

import type {ConceptFigures} from '@/hooks/search/useConceptCounts';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {recordsText} from '@/lib/search/recordsText';
import {cn} from '@/lib/utils';

interface ConceptHeaderProps {
  /** Its place in the query, from 1. */
  number: number;
  name: string;
  /** How many it has. */
  terms: number;
  /** What PubMed has for it alone. */
  figure: ReturnType<ConceptFigures['figureOf']>;
  open: boolean;
  /** The part it opens and closes. */
  panelId: string;
  /** Empty while it is open. */
  notes: string[];
  onToggle: () => void;
}

function Figure({figure}: {figure: NonNullable<ConceptHeaderProps['figure']>}) {
  if (figure === 'counting') return <span>{t('strategy', 'counting')}</span>;
  if (figure.count === null) return <span>{t('strategy', 'notCounted')}</span>;
  return (
    <>
      <span className={cn(figure.countEarlier && 'opacity-60')}>{recordsText(figure.count, figure.countEarlier)}</span>{' '}
      <span className="sr-only">{t('strategy', 'alone')}</span>
    </>
  );
}

export function ConceptHeader(props: ConceptHeaderProps) {
  const {number, name, terms, figure, open, panelId, notes, onToggle} = props;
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
          {/* Two lines where the header is narrow: the name keeps half of it. */}
          <span className="flex max-w-1/2 shrink-0 flex-wrap justify-end gap-x-3 text-xs text-muted-foreground tabular-nums">
            <span>{terms === 1 ? t('strategy', 'termsOne') : fill(t('strategy', 'termsMany'), {n: terms})}</span>{' '}
            {figure && <Figure figure={figure} />}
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
