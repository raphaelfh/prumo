/**
 * Loading state of the Articles page: a toolbar-height bar and table rows, so
 * a slow read never looks like an empty project.
 */
import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';

export function ArticlesListSkeleton() {
  return (
    <div role="status" aria-label={t('articles', 'listLoading')} className="flex flex-col">
      <Skeleton className="h-10 w-full rounded-none"/>
      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
        <Skeleton key={i} className="mt-px h-9 w-full rounded-none"/>
      ))}
    </div>
  );
}
