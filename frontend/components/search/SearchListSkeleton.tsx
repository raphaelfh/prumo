/** Rows the size of the list's, so nothing moves when the searches arrive. */
import {Skeleton} from '@/components/ui/skeleton';

export function SearchListSkeleton() {
  return (
    <div data-testid="search-list-skeleton" aria-hidden="true" className="divide-y divide-border/40">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="space-y-1.5 py-2">
          <Skeleton className="h-4 w-full max-w-[36em]" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </div>
  );
}
