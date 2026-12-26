/** Rows the size of the list's, cards on a phone as there, so nothing moves when the searches arrive. */
import {Skeleton} from '@/components/ui/skeleton';
import {useIsNarrow} from '@/hooks/use-mobile';

export function SearchListSkeleton() {
  const isNarrow = useIsNarrow();
  return (
    <div
      data-testid="search-list-skeleton"
      aria-hidden="true"
      className={isNarrow ? 'space-y-2' : 'divide-y divide-border/40'}
    >
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className={isNarrow ? 'space-y-1.5 rounded-lg border border-border/40 p-3' : 'space-y-1.5 py-2'}>
          <Skeleton className="h-4 w-full max-w-[36em]" />
          {/* A card stacks name, count and status; a row has them on one line. */}
          {isNarrow && <Skeleton className="h-4 w-20" />}
          {isNarrow && <Skeleton className="h-4 w-40" />}
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </div>
  );
}
