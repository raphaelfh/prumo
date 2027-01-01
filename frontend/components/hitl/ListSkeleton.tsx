import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';

/** A section that is still being read: never an empty list, never a zero. */
export function ListSkeleton({testId}: {testId?: string}) {
  return (
    <div role="status" aria-busy="true" aria-label={t('hitl', 'loading')} className="space-y-3" data-testid={testId}>
      <Skeleton className="h-8 w-full max-w-md" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
