/**
 * Loading shapes of the run screens (extraction, quality assessment), from
 * `Skeleton`: `RunFormSkeleton` is the form column's field rows,
 * `RunScreenSkeleton` adds the run header and the reader pane, so the split
 * workspace is in place before its data is.
 */
import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';

export function RunFormSkeleton({label}: {label: string}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="space-y-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-8 w-full" />
        </div>
      ))}
    </div>
  );
}

export function RunScreenSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border/40 px-3 lg:px-6">
        <Skeleton className="h-5 w-5" />
        <Skeleton className="h-[13px] w-56" />
        <Skeleton className="ml-auto h-7 w-20" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 p-4">
          <RunFormSkeleton label={t('pages', 'extractionScreenLoading')} />
        </div>
        <div className="hidden w-1/2 shrink-0 border-l border-border/40 bg-muted/30 p-3 lg:block">
          <Skeleton className="h-full w-full" />
        </div>
      </div>
    </div>
  );
}
