/**
 * Layout-shaped loading states for route-level waits, built from `Skeleton`
 * (frontend-ux §4.2): the shapes match the real page so nothing jumps when it
 * arrives. A blocking spinner stays only where the app does not yet know who
 * the user is (ProtectedRoute, the reset-link and consent checks).
 */
import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';

/** A toolbar + table-like rows: the body of any project section, under the shell's header. */
export function PageSkeleton({label}: {label?: string}) {
  return (
    <div role="status" aria-busy="true" aria-label={label ?? t('common', 'loading')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 p-2">
        <Skeleton className="h-8 w-full max-w-md" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-9 w-full rounded-none" />
        ))}
      </div>
    </div>
  );
}

/** The shell frame before its route chunk arrives: sidebar (from `lg`), then header over body. */
export function ShellSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label={t('common', 'loading')} className="flex h-screen overflow-hidden bg-background">
      <div className="hidden w-[280px] shrink-0 flex-col border-r border-border/40 lg:flex">
        {/* The block stands where the pinned sidebar toggle will. */}
        <div className="flex h-12 shrink-0 items-center border-b border-border/40 px-3">
          <Skeleton className="h-7 w-7" />
        </div>
        <div className="flex flex-col gap-2 p-3">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-7 w-full" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border/40 px-3 lg:px-6">
          <Skeleton className="h-5 w-5 lg:hidden" />
          <Skeleton className="h-[13px] w-40" />
          <Skeleton className="ml-auto h-5 w-5 rounded-full" />
        </div>
        <div className="flex flex-col gap-2 p-2">
          <Skeleton className="h-8 w-full max-w-md" />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-9 w-full rounded-none" />
          ))}
        </div>
      </div>
    </div>
  );
}
