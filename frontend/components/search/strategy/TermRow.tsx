/**
 * One term: its text, how PubMed matches it, its count alone and its menu. A
 * term PubMed leaves out of a query says so, with the ways out.
 */
import {useRef} from 'react';

import {TermMenu} from '@/components/search/strategy/TermMenu';
import {Button} from '@/components/ui/button';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {t} from '@/lib/copy';
import {canBeNearby, type Term} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';

interface TermRowProps {
  term: Term;
  canReview: boolean;
  locked: boolean;
  /** The view is on screen. */
  visible: boolean;
  /** MeSH is being asked. */
  meshPending: boolean;
  count: ReturnType<TermCounts['countOf']>;
  onChange: (next: Term) => void;
  onSynonyms: (heading: string) => void;
  onRemove: () => void;
}

/** A viewer asks PubMed nothing, so only who reviews reads a count. */
function countText(count: TermRowProps['count']): string {
  if (!count) return '';
  if (count === 'counting') return t('strategy', 'counting');
  if (count.status !== 'counted' || count.count === null) return t('strategy', 'notCounted');
  // Left out of the query: the line below says so instead of a figure.
  return count.skipped ? '' : count.count.toLocaleString('en-US');
}

export function TermRow(props: TermRowProps) {
  const {term, canReview, locked, count, onChange, onRemove} = props;
  const menu = useRef<HTMLButtonElement>(null);
  const text = term.kind === 'mesh' ? term.heading : term.text;
  const skipped = count !== undefined && count !== 'counting' && count.skipped;
  const tag = term.kind === 'mesh' ? 'tagMesh' : term.kind === 'nearby' ? 'tagNearby' : 'tagWord';
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 py-0.5 sm:grid-cols-[minmax(9rem,1fr)_auto_auto_auto]">
      <span className="text-foreground">{text}</span>
      <div className="col-start-1 row-start-2 relative flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground sm:col-start-2 sm:row-start-1 sm:justify-end sm:text-right">
        {/* The usual one takes no line of its own on a phone: there it is only read out. */}
        <span className={cn(tag === 'tagWord' && 'max-sm:sr-only')}>{t('strategy', tag)}</span>
        {term.kind === 'mesh' && (
          <span>{t('strategy', (term.narrower ?? true) ? 'narrower' : 'withoutNarrower')}</span>
        )}
      </div>
      {canReview && (
        <>
          <span className="min-w-12 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
            {countText(count)}
          </span>
          <TermMenu
            term={term}
            visible={props.visible}
            disabled={locked}
            meshPending={props.meshPending}
            triggerRef={menu}
            onChange={onChange}
            onSynonyms={props.onSynonyms}
            onRemove={onRemove}
          />
        </>
      )}
      {canReview && skipped && (
        <div className="col-span-full flex flex-wrap items-center gap-x-2 text-xs">
          <p className="text-foreground">{t('strategy', term.kind === 'mesh' ? 'unknownHeading' : 'outsideIndex')}</p>
          {term.kind !== 'mesh' && <p className="text-muted-foreground">{t('strategy', 'outsideIndexWhy')}</p>}
          {term.kind === 'word' && canBeNearby(term.text) && (
            <Button
              variant="outline"
              size="xs"
              disabled={locked}
              onClick={() => {
                // This button goes with the label: the focus moves to what stays.
                menu.current?.focus();
                onChange({kind: 'nearby', text: term.text});
              }}
            >
              {t('strategy', 'matchNearby')}
            </Button>
          )}
          <Button variant="ghost" size="xs" disabled={locked} onClick={onRemove}>
            {t('strategy', 'remove')}
          </Button>
        </div>
      )}
    </li>
  );
}
