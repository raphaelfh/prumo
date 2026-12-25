/** The searches in two groups, databases and registers, each newest first. */
import {useId} from 'react';

import {SearchListRow} from '@/components/search/SearchListRow';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useIsNarrow} from '@/hooks/use-mobile';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {SearchRow} from '@/services/searchService';

/** The newest live search of each source: only that one says how long ago it was. */
function latestOfEachSource(newestFirst: SearchRow[]): Set<string> {
  const bySource = new Map<string, string>();
  for (const row of newestFirst) {
    const source = `${row.source}:${row.source_label ?? ''}`;
    if (!row.withdrawn_at && !bySource.has(source)) bySource.set(source, row.id);
  }
  return new Set(bySource.values());
}

function Group({title, rows, latest}: {title: string; rows: SearchRow[]; latest: Set<string>}) {
  const headingId = useId();
  const isNarrow = useIsNarrow();
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className={cn(SECTION_HEADING, 'mb-1')}>
        {title}
      </h2>
      <ul className={isNarrow ? 'space-y-2' : 'divide-y divide-border/40'}>
        {rows.map((row) => (
          <SearchListRow key={row.id} row={row} isLatest={latest.has(row.id)} />
        ))}
      </ul>
    </section>
  );
}

export function SearchList({searches}: {searches: SearchRow[]}) {
  // Stable: searches of one day keep the server's order, newest logged first.
  const newestFirst = [...searches].sort((a, b) => b.searched_on.localeCompare(a.searched_on));
  const latest = latestOfEachSource(newestFirst);
  return (
    <div className="space-y-4">
      <Group
        title={t('search', 'groupDatabases')}
        rows={newestFirst.filter((row) => row.kind === 'database')}
        latest={latest}
      />
      <Group
        title={t('search', 'groupRegisters')}
        rows={newestFirst.filter((row) => row.kind === 'register')}
        latest={latest}
      />
    </div>
  );
}
