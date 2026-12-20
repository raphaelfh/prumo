/**
 * Reporting > Diagram. Draws the server's PRISMA counts as a flow figure, or,
 * when the server reports a broken identity, a warning instead: a wrong figure
 * in a publication is worse than none, and the client never repairs numbers.
 */
import {PrismaFlowDiagram} from '@/components/reporting/PrismaFlowDiagram';
import {ErrorState} from '@/components/patterns/ErrorState';
import {Skeleton} from '@/components/ui/skeleton';
import {usePrismaCounts} from '@/hooks/screening/usePrismaCounts';
import {t} from '@/lib/copy';
import {buildFlow} from '@/lib/reporting/flow';

export function PrismaDiagramView({projectId}: {projectId: string}) {
  const query = usePrismaCounts(projectId);

  if (query.isPending) {
    return (
      <section aria-busy="true" aria-label={t('reporting', 'diagramLoading')} className="flex flex-col gap-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-48 w-full" />
      </section>
    );
  }
  if (query.isError) {
    return <ErrorState message={t('reporting', 'diagramError')} onRetry={() => void query.refetch()} />;
  }

  const counts = query.data;
  if (counts.invariant_violations.length > 0) {
    return (
      <div role="alert" className="mx-auto my-6 flex max-w-xl flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-4">
        <h2 className="text-sm font-medium text-foreground">{t('reporting', 'diagramBrokenTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">
          {t('reporting', 'diagramBrokenBody').replace('{{names}}', counts.invariant_violations.join(', '))}
        </p>
      </div>
    );
  }

  const flow = buildFlow(counts);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6">
      <div className="overflow-x-auto rounded-md border border-border/50 bg-white p-3">
        <PrismaFlowDiagram flow={flow} />
      </div>
      <ul aria-label={t('reporting', 'diagramTextAlternative')} className="sr-only">
        {flow.alt.map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
      </ul>
    </div>
  );
}
