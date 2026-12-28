/** The header of a concept, which opens and closes it, and the line that says what waits in it while it is closed. */
import {ChevronRight} from 'lucide-react';
import {useId} from 'react';

import {ConceptChip} from '@/components/search/strategy/ConceptChip';
import type {ConceptFigures} from '@/hooks/search/useConceptCounts';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {classesOf, type ConceptSign} from '@/lib/search/conceptSigns';
import {recordsText} from '@/lib/search/recordsText';
import {cn} from '@/lib/utils';

interface ConceptHeaderProps {
  sign: ConceptSign;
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
      <span>{recordsText(figure.count, figure.countEarlier)}</span>{' '}
      <span className="sr-only">{t('strategy', 'alone')}</span>
    </>
  );
}

export function ConceptHeader(props: ConceptHeaderProps) {
  const {sign, terms, figure, open, panelId, notes, onToggle} = props;
  const notesId = useId();
  const {fill: hue, hover} = classesOf(sign.hue);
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
          // On the fill every text is `foreground`: muted grey is too weak there.
          className={cn(
            'relative flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [@media(pointer:coarse)]:min-h-11',
            hue,
            hover,
            open && 'rounded-b-none',
          )}
        >
          <span className="sr-only">{fill(t('strategy', 'numberedConcept'), {n: sign.number})}</span>
          <ConceptChip sign={sign} on="fill" />{' '}
          {/* On a phone the figures stand under the name; beside it, the name keeps half of the header. */}
          <span className="flex min-w-0 flex-1 flex-col @[30rem]/strategy:flex-row @[30rem]/strategy:items-center @[30rem]/strategy:gap-2">
            <span className="min-w-0 flex-1 font-medium text-foreground">{sign.name}</span>{' '}
            <span className="flex shrink-0 flex-wrap gap-x-3 text-xs font-normal text-foreground tabular-nums @[30rem]/strategy:max-w-1/2 @[30rem]/strategy:justify-end">
              <span>{terms === 1 ? t('strategy', 'termsOne') : fill(t('strategy', 'termsMany'), {n: terms})}</span>{' '}
              {figure && <Figure figure={figure} />}
            </span>
          </span>
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.5}
            className={cn('size-3.5 shrink-0 text-foreground', open && 'rotate-90')}
          />
        </button>
      </h3>
      {/* Always there, so that what comes into it is read out. In line with the name, and clear of the ring of the header. */}
      <p id={notesId} role="status" className="pt-1 pl-8 text-xs text-muted-foreground empty:sr-only">
        {notes.join(' · ')}
      </p>
    </div>
  );
}
