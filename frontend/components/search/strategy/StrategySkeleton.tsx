/** The size of the text editor, so nothing moves when the strategy arrives. */
import {Skeleton} from '@/components/ui/skeleton';

export function StrategySkeleton() {
  return (
    <div data-testid="strategy-skeleton" aria-hidden="true" className="max-w-[36em] space-y-2">
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}
