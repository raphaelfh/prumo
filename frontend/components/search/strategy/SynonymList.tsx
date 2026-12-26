/** The other names MeSH gives a heading just added. Nothing of this list is stored. */
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';

interface SynonymListProps {
  /** Those the concept does not have yet. */
  synonyms: string[];
  disabled: boolean;
  onAdd: (synonym: string) => void;
  onDismiss: () => void;
}

export function SynonymList({synonyms, disabled, onAdd, onDismiss}: SynonymListProps) {
  return (
    <div className="grid gap-1">
      <p className="text-muted-foreground">{t('strategy', 'synonyms')}</p>
      <div className="flex flex-wrap items-center gap-1">
        {synonyms.map((synonym) => (
          <Button
            key={synonym}
            data-synonym
            variant="outline"
            size="xs"
            className="max-w-full"
            disabled={disabled}
            onClick={(event) => {
              // This button goes with the synonym: the focus moves to a neighbour first.
              const all = [...(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('button') ?? [])];
              const at = all.indexOf(event.currentTarget);
              (all[at + 1] ?? all[at - 1])?.focus();
              onAdd(synonym);
            }}
          >
            <span className="truncate">{fill(t('strategy', 'addSynonym'), {term: synonym})}</span>
          </Button>
        ))}
        <Button variant="ghost" size="xs" onClick={onDismiss}>
          {t('strategy', 'dismiss')}
        </Button>
      </div>
    </div>
  );
}
