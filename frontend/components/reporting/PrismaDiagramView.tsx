/**
 * Reporting > Diagram. Draws the server's PRISMA counts as a flow figure, or,
 * when the server reports a broken identity, a warning instead: a wrong figure
 * in a publication is worse than none, and the client never repairs numbers.
 */
import {useRef} from 'react';
import {Download} from 'lucide-react';
import {Link} from 'react-router';
import {toast} from 'sonner';

import {PrismaFlowDiagram} from '@/components/reporting/PrismaFlowDiagram';
import {ErrorState} from '@/components/patterns/ErrorState';
import {isAsked, SameStudyQuestion} from '@/components/prisma/SameStudyQuestion';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useProject} from '@/contexts/ProjectContext';
import {usePrismaCounts} from '@/hooks/screening/usePrismaCounts';
import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {projectFileName} from '@/lib/projectSlug';
import {rasterizePng, serializeSvg, svgBlob} from '@/lib/reporting/exportFigure';
import {buildFlow} from '@/lib/reporting/flow';

export function PrismaDiagramView({projectId}: {projectId: string}) {
  const query = usePrismaCounts(projectId);
  const figureRef = useRef<HTMLDivElement>(null);
  const {project} = useProject();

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
        <h2 className="text-sm font-semibold text-foreground">{t('reporting', 'diagramBrokenTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">
          {t('reporting', 'diagramBrokenBody').replace('{{names}}', counts.invariant_violations.join(', '))}
        </p>
      </div>
    );
  }

  // A figure of zeros is nothing to publish. Any other figure of it comes from one of these two.
  if (counts.identified_total === 0 && counts.externally_selected === 0) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-3 px-4 py-12 text-center">
        <h2 className="text-sm font-semibold text-foreground">{t('reporting', 'diagramEmptyTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">{t('reporting', 'diagramEmptyBody')}</p>
        <Button asChild size="sm">
          <Link to={`/projects/${projectId}?tab=articles`}>{t('reporting', 'diagramEmptyAction')}</Link>
        </Button>
      </div>
    );
  }

  const flow = buildFlow(counts);
  const exportSvg = () => {
    const svg = figureRef.current?.querySelector('svg');
    if (!svg) return;
    triggerDownload(svgBlob(serializeSvg(svg)), projectFileName(project?.name, 'prisma-flow.svg'));
  };
  const exportPng = () => {
    const svg = figureRef.current?.querySelector('svg');
    if (!svg) return;
    void rasterizePng(serializeSvg(svg), flow.width, flow.height).then(
      (blob) => triggerDownload(blob, projectFileName(project?.name, 'prisma-flow.png')),
      () => toast.error(t('reporting', 'downloadError')),
    );
  };
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6">
      {isAsked(counts) && <SameStudyQuestion projectId={projectId} counts={counts} />}
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={exportSvg}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {t('reporting', 'downloadSvg')}
        </Button>
        <Button variant="ghost" size="sm" onClick={exportPng}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {t('reporting', 'downloadPng')}
        </Button>
      </div>
      <div ref={figureRef} className="overflow-x-auto rounded-md border border-border/50 bg-white p-3">
        <PrismaFlowDiagram flow={flow} />
      </div>
      <ul aria-label={t('reporting', 'diagramTextAlternative')} className="sr-only">
        {flow.alt.map((sentence, i) => (
          <li key={`${i}-${sentence}`}>{sentence}</li>
        ))}
      </ul>
    </div>
  );
}
