import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {searchSourceLabel} from '@/lib/search/sources';
import type {components} from '@/types/api/schema';

/** Says that the project already has this file, since when, and under which search. */
export function FileSeenNotice({seen}: {seen: components['schemas']['RisFileSeen'] | undefined}) {
  if (!seen?.imported_at) return null;
  const {imported_at, search} = seen;
  const source = search && searchSourceLabel(search.source, search.source_label);
  return (
    <p className="wrap-anywhere text-[13px] text-foreground" role="status">
      {t('search', 'fileSeen').replace('{{date}}', formatLocalDate(imported_at))}
      {source && ` ${t('search', 'fileSeenSource').replace('{{source}}', () => source)}`}
    </p>
  );
}
