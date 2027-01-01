/**
 * Search the project's reports (the cached library list) and pick one. Nothing is listed
 * before the user types. The current report and the reports removed as duplicates are never
 * offered; a report already in a study is listed as unavailable with its study named.
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
import {useRemovedDuplicateIds} from '@/hooks/screening/useDuplicateGroups';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {t} from '@/lib/copy';
import {MAX_SEARCH_RESULTS, searchReports} from '@/lib/studies';
import type {LibraryArticle} from '@/lib/libraryArticle';
import {recordName} from '@/lib/screening/recordMeta';

/** "Barros 2018": what tells two reports with the same title apart. */
const byWhom = ({authors, publication_year: year}: LibraryArticle) =>
  recordName(authors?.[0] ?? null, year, year === null ? '' : String(year));

interface ReportPickerProps {
  projectId: string;
  /** The report whose panel this is: never a candidate. */
  currentId: string;
  /** Article id -> label of the study it is already in. */
  linkedLabels: ReadonlyMap<string, string>;
  /** More reports never offered (for example the ones already flagged with the current one). */
  excludeIds?: ReadonlySet<string>;
  /** The search text: held by the dialog, whose content goes while Sources is shown. */
  query: string;
  onQueryChange: (query: string) => void;
  selectedId: string | null;
  onSelect: (article: LibraryArticle) => void;
}

export function ReportPicker({
  projectId,
  currentId,
  linkedLabels,
  excludeIds,
  query,
  onQueryChange,
  selectedId,
  onSelect,
}: ReportPickerProps) {
  const library = useLibraryArticlesQuery(projectId);
  // The library list carries no duplicate flag.
  const removed = useRemovedDuplicateIds(projectId);

  if (library.isPending || removed.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={t('studies', 'libraryLoading')} className="flex flex-col gap-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (library.isError || removed.isError) {
    return (
      <ErrorState
        title={t('studies', 'libraryErrorTitle')}
        message={t('studies', 'libraryErrorMessage')}
        onRetry={() => {
          if (library.isError) void library.refetch();
          if (removed.isError) void removed.refetch();
        }}
      />
    );
  }

  const excluded = new Set(removed.data.article_ids);
  excluded.add(currentId);
  excludeIds?.forEach((id) => excluded.add(id));
  const matches = searchReports(library.data, query, excluded);
  const typed = query.trim() !== '';
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t('studies', 'searchLabel')}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      {!typed && <p className="text-[13px] text-muted-foreground">{t('studies', 'searchHint')}</p>}
      {typed && matches.length === 0 && <p className="text-[13px] text-muted-foreground">{t('studies', 'noMatch')}</p>}
      {matches.length > 0 && (
        <ul aria-label={t('studies', 'matchesLabel')} className="-m-1 flex max-h-48 flex-col gap-1 overflow-y-auto p-1">
          {matches.map((article) => {
            const studyLabel = linkedLabels.get(article.id);
            return (
              <li key={article.id} className="flex flex-col">
                <Button
                  type="button"
                  variant={article.id === selectedId ? 'secondary' : 'ghost'}
                  className="w-full justify-start text-left"
                  aria-pressed={article.id === selectedId}
                  aria-describedby={studyLabel === undefined ? undefined : `report-reason-${article.id}`}
                  disabled={studyLabel !== undefined}
                  title={article.title}
                  onClick={() => onSelect(article)}
                >
                  <span className="min-w-0 truncate">{article.title || t('studies', 'untitled')}</span>{' '}
                  <span className="ml-auto max-w-2/5 shrink-0 truncate pl-2 font-normal text-muted-foreground">{byWhom(article)}</span>
                </Button>
                {studyLabel !== undefined && (
                  <span id={`report-reason-${article.id}`} className="px-3 pb-1 text-xs text-muted-foreground">
                    {t('studies', 'alreadyInStudy').replace('{{label}}', studyLabel)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {matches.length >= MAX_SEARCH_RESULTS && (
        <p className="text-[13px] text-muted-foreground">{t('studies', 'searchCapped')}</p>
      )}
    </div>
  );
}
