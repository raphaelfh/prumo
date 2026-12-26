/** One term the AI suggested: its text, its kind, what PubMed says of it, and the person's answer. */
import {X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {SuggestionRun} from '@/services/suggestionService';

type Candidate = SuggestionRun['candidates'][number];

interface SuggestedTermRowProps {
  candidate: Candidate;
  /** The concept takes no term now. */
  addDisabled: boolean;
  reasonId?: string;
  onAdd: () => void;
  onDismiss: () => void;
}

/** What is said instead of a figure, or `null`. */
function mark({term, count}: Candidate): string | null {
  if (count.status !== 'counted' || count.count === null) return t('suggest', 'notChecked');
  if (count.skipped) return t('strategy', term.kind === 'mesh' ? 'unknownHeading' : 'outsideIndex');
  return count.count === 0 ? t('suggest', 'zero') : null;
}

/** The columns are those of `TermRow`. */
export function SuggestedTermRow({candidate, addDisabled, reasonId, onAdd, onDismiss}: SuggestedTermRowProps) {
  const {term, count} = candidate;
  const text = term.kind === 'mesh' ? term.heading : term.text;
  const marked = mark(candidate);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 py-0.5 sm:grid-cols-[minmax(9rem,1fr)_auto_auto_auto]">
      <span className="text-foreground wrap-anywhere">{text}</span>
      <span className="col-start-1 row-start-2 text-xs text-muted-foreground sm:col-start-2 sm:row-start-1">
        {t('strategy', term.kind === 'mesh' ? 'tagMesh' : 'tagWord')}
      </span>
      <span className="min-w-12 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
        {marked === null && count.count?.toLocaleString('en-US')}
      </span>
      <div className="flex items-center gap-2">
        <Button
          data-add-suggested
          variant="outline"
          size="xs"
          aria-label={fill(t('strategy', 'addSynonym'), {term: text})}
          aria-describedby={reasonId}
          disabled={addDisabled}
          onClick={onAdd}
        >
          {t('strategy', 'add')}
        </Button>
        <IconButton
          data-dismiss-suggested
          size="icon-xs"
          label={fill(t('suggest', 'dismissTerm'), {term: text})}
          icon={<X />}
          onClick={onDismiss}
        />
      </div>
      {marked && <p className="col-span-full text-xs text-foreground">{marked}</p>}
    </li>
  );
}
