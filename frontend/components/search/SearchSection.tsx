/** The Search section: every search of the project, with what it brought in. */
import {ErrorState} from '@/components/patterns/ErrorState';
import {SearchList} from '@/components/search/SearchList';
import {SearchListSkeleton} from '@/components/search/SearchListSkeleton';
import {useSearches} from '@/hooks/search/useSearches';
import {t} from '@/lib/copy';
import type {SearchListRead} from '@/services/searchService';

function Searches({data}: {data: SearchListRead}) {
  return (
    <div className="space-y-3">
      {!data.can_review && <p className="max-w-[36em] text-muted-foreground">{t('search', 'readOnly')}</p>}
      {data.searches.length === 0 ? (
        <div className="max-w-[36em] py-6">
          <h2 className="font-medium text-foreground">{t('search', 'emptyTitle')}</h2>
          <p className="text-muted-foreground">{t('search', 'emptyBody')}</p>
        </div>
      ) : (
        <SearchList searches={data.searches} />
      )}
    </div>
  );
}

export function SearchSection({projectId}: {projectId: string}) {
  const {data, isError, refetch} = useSearches(projectId);
  return (
    <div className="p-2 text-[13px]">
      {data ? (
        <Searches data={data} />
      ) : isError ? (
        <ErrorState
          title={t('search', 'loadErrorTitle')}
          message={t('search', 'loadErrorMessage')}
          onRetry={() => void refetch()}
        />
      ) : (
        <SearchListSkeleton />
      )}
    </div>
  );
}
