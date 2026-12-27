/**
 * One term: its text, how PubMed matches it, its count alone and its removal. A
 * term PubMed leaves out of a query says so, with the ways out.
 */
import {X} from 'lucide-react';
import {useRef} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {canBeNearby, type Term} from '@/lib/search/strategyDocument';

/** How a text is matched. */
function MatchAs({
  kind,
  disabled,
  onChange,
}: {
  kind: 'word' | 'nearby';
  disabled: boolean;
  onChange: (kind: 'word' | 'nearby') => void;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={t('strategy', 'matchAs')}
      value={kind}
      disabled={disabled}
      // Pressing the chosen one asks for nothing.
      onValueChange={(next) => {
        if (next === 'word' || next === 'nearby') onChange(next);
      }}
    >
      <ToggleGroupItem value="word">{t('strategy', 'exactPhrase')}</ToggleGroupItem>
      <ToggleGroupItem value="nearby">{t('strategy', 'tagNearby')}</ToggleGroupItem>
    </ToggleGroup>
  );
}

interface TermRowProps {
  term: Term;
  canReview: boolean;
  locked: boolean;
  count: ReturnType<TermCounts['countOf']>;
  onChange: (next: Term) => void;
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

export function TermRow({term, canReview, locked, count, onChange, onRemove}: TermRowProps) {
  const removeButton = useRef<HTMLButtonElement>(null);
  const text = term.kind === 'mesh' ? term.heading : term.text;
  const skipped = count !== undefined && count !== 'counting' && count.skipped;
  const tag = term.kind === 'mesh' ? 'tagMesh' : term.kind === 'nearby' ? 'tagNearby' : 'tagWord';
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 py-0.5 sm:grid-cols-[minmax(9rem,1fr)_auto_auto_auto]">
      <span className="text-foreground">{text}</span>
      <div className="col-start-1 row-start-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground sm:col-start-2 sm:row-start-1">
        {canReview && term.kind !== 'mesh' && canBeNearby(term.text) ? (
          <MatchAs
            kind={term.kind}
            disabled={locked}
            onChange={(kind) => onChange({kind, text: term.text})}
          />
        ) : (
          <span>{t('strategy', tag)}</span>
        )}
        {term.kind === 'mesh' &&
          (canReview ? (
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={term.narrower ?? true}
                disabled={locked}
                onCheckedChange={(checked) => onChange({...term, narrower: checked === true})}
              />
              {t('strategy', 'narrower')}
            </label>
          ) : (
            (term.narrower ?? true) && <span>{t('strategy', 'narrower')}</span>
          ))}
      </div>
      <span className="min-w-12 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
        {canReview && countText(count)}
      </span>
      {canReview && (
        <IconButton
          ref={removeButton}
          data-remove-term
          size="icon-xs"
          label={fill(t('strategy', 'removeTerm'), {term: text})}
          icon={<X />}
          disabled={locked}
          onClick={onRemove}
        />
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
                removeButton.current?.focus();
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
