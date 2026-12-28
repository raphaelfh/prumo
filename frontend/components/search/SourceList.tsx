/** The sources in two groups, databases and registers, one row each. */
import {useId} from 'react';

import {SourceRow, type SourceRowActions} from '@/components/search/SourceRow';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import type {SourceGroup} from '@/lib/search/sourceGroups';
import {cn} from '@/lib/utils';

function Section({title, groups, ...row}: {title: string; groups: SourceGroup[]} & SourceRowActions) {
  const headingId = useId();
  const isNarrow = useIsNarrow();
  if (groups.length === 0) return null;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className={cn(SECTION_HEADING, 'mb-1')}>
        {title}
      </h2>
      <ul className={isNarrow ? 'space-y-2' : 'divide-y divide-border/40'}>
        {groups.map((group) => (
          <SourceRow key={group.key} group={group} {...row} />
        ))}
      </ul>
    </section>
  );
}

interface SourceListProps extends SourceRowActions {
  databases: SourceGroup[];
  registers: SourceGroup[];
}

export function SourceList({databases, registers, ...row}: SourceListProps) {
  return (
    <div className="space-y-4">
      <Section title={t('search', 'groupDatabases')} groups={databases} {...row} />
      <Section title={t('search', 'groupRegisters')} groups={registers} {...row} />
    </div>
  );
}
