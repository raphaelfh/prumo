/** One term: its text, how PubMed matches it, the place of its count, and its removal. */
import {X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {MatchAs} from '@/components/search/strategy/AddTerm';
import {Checkbox} from '@/components/ui/checkbox';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {canBeNearby, type Term} from '@/lib/search/strategyDocument';

interface TermRowProps {
  term: Term;
  canReview: boolean;
  locked: boolean;
  onChange: (next: Term) => void;
  onRemove: () => void;
}

export function TermRow({term, canReview, locked, onChange, onRemove}: TermRowProps) {
  const text = term.kind === 'mesh' ? term.heading : term.text;
  const tag = term.kind === 'mesh' ? 'tagMesh' : term.kind === 'nearby' ? 'tagNearby' : 'tagWord';
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 py-0.5 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
      <span className="break-words text-foreground">{text}</span>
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
      {/* The count of the term goes here. */}
      <span className="min-w-12" />
      {canReview && (
        <IconButton
          data-remove-term
          size="icon-xs"
          label={fill(t('strategy', 'removeTerm'), {term: text})}
          icon={<X />}
          disabled={locked}
          onClick={onRemove}
        />
      )}
    </li>
  );
}
