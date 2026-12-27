/**
 * The protocol's screening criteria on the full-text record (spec §9): a collapsed
 * "Criteria (n)" disclosure. Nothing renders with no criteria.
 */
import {ChevronRight} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {t} from '@/lib/copy';

export interface ScreeningCriteria {
  inclusion: string[];
  exclusion: string[];
}

function CriteriaGroup({title, items}: {title: string; items: string[]}) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-[13px] text-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function CriteriaLists({criteria}: {criteria: ScreeningCriteria}) {
  return (
    <div className="flex flex-col gap-3">
      <CriteriaGroup title={t('screening', 'criteriaInclusion')} items={criteria.inclusion} />
      <CriteriaGroup title={t('screening', 'criteriaExclusion')} items={criteria.exclusion} />
    </div>
  );
}

export function CriteriaPanel({criteria}: {criteria: ScreeningCriteria}) {
  const count = criteria.inclusion.length + criteria.exclusion.length;
  if (count === 0) return null;

  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button size="sm" variant="ghost" className="group -ml-2 text-muted-foreground">
          <ChevronRight
            className="mr-1 h-4 w-4 transition-transform duration-75 group-data-[state=open]:rotate-90"
            strokeWidth={1.5}
          />
          {t('screening', 'criteriaToggle').replace('{{n}}', String(count))}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2 pb-1">
        <CriteriaLists criteria={criteria} />
      </CollapsibleContent>
    </Collapsible>
  );
}
