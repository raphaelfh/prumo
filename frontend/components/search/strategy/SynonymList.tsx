/** The other names MeSH gives a heading just added. Nothing of this list is stored. */
import {Choice} from '@/components/search/strategy/Choice';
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
      <div data-synonyms className="flex flex-wrap items-center gap-1.5 [@media(pointer:coarse)]:gap-3">
        {synonyms.map((synonym) => {
          const name = fill(t('strategy', 'addSynonym'), {term: synonym});
          return (
            <Choice key={synonym} text={synonym} compact={name} short={t('strategy', 'add')} name={name}>
              {(face) => (
                <Button
                  data-synonym
                  variant="outline"
                  size="xs"
                  className="max-w-full"
                  disabled={disabled}
                  onClick={(event) => {
                    // This button goes with the synonym: the focus moves to a neighbour first.
                    const list = event.currentTarget.closest('[data-synonyms]');
                    const all = [...(list?.querySelectorAll<HTMLElement>('button') ?? [])];
                    const at = all.indexOf(event.currentTarget);
                    (all[at + 1] ?? all[at - 1])?.focus();
                    onAdd(synonym);
                  }}
                  {...face}
                />
              )}
            </Choice>
          );
        })}
        <Button variant="ghost" size="xs" onClick={onDismiss}>
          {t('strategy', 'dismiss')}
        </Button>
      </div>
    </div>
  );
}
