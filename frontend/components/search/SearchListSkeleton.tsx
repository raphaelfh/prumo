/** Two groups of rows the size of the list's, cards on a phone as there, so nothing moves when the searches arrive. */
import {Skeleton} from '@/components/ui/skeleton';
import {useIsNarrow} from '@/hooks/use-mobile';

export function SearchListSkeleton() {
  const isNarrow = useIsNarrow();
  return (
    <div data-testid="search-list-skeleton" aria-hidden="true" className="space-y-4">
      {[3, 2].map((rows) => (
        <div key={rows}>
          <Skeleton className="mb-1 h-4 w-20" />
          <div className={isNarrow ? 'space-y-2' : 'divide-y divide-border/40'}>
            {Array.from({length: rows}, (_, index) =>
              isNarrow ? (
                <div key={index} className="space-y-2 rounded-lg border border-border/40 p-3">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-8 w-28" />
                </div>
              ) : (
                <div key={index} className="flex items-center gap-3 py-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="ml-auto h-7 w-28" />
                </div>
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
