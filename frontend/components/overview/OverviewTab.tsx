/**
 * The project Overview: what to do next here, for the caller's role. One projection
 * (`useProjectOverview`) feeds every card and the single next action; it fails or
 * succeeds whole. Hooks sit above every early return.
 */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {ErrorState} from '@/components/patterns/ErrorState';
import {Skeleton} from '@/components/ui/skeleton';
import {ApiError} from '@/integrations/api/client';
import {useProjectOverview} from '@/hooks/project/useProjectOverview';
import {t} from '@/lib/copy';
import {isReadOnly} from '@/lib/screening/records';

import {OverviewCards} from './OverviewCards';
import {OverviewNewProject} from './OverviewNewProject';
import {OverviewNextAction} from './OverviewNextAction';

interface OverviewTabProps {
  projectId: string;
  onOpenImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

function OverviewSkeleton() {
  return (
    <section
      data-testid="overview-loading"
      aria-busy="true"
      aria-label={t('overview', 'loading')}
      className="mx-auto flex max-w-4xl flex-col gap-4 px-6 py-8"
    >
      <Skeleton className="h-5 w-24"/>
      <Skeleton className="h-7 w-56"/>
      <Skeleton className="h-24 w-full"/>
    </section>
  );
}

export function OverviewTab({projectId, onOpenImport, onOpenAddArticle}: OverviewTabProps) {
  const {data, error, isError, refetch} = useProjectOverview(projectId);
  if (data === undefined) {
    if (!isError) return <OverviewSkeleton/>;
    const status = error instanceof ApiError ? error.status : undefined;
    return status === 403 || status === 404 ? (
      <ErrorState title={t('overview', 'forbiddenTitle')} message={t('overview', 'forbiddenBody')}/>
    ) : (
      <ErrorState
        title={t('overview', 'errorTitle')}
        message={t('overview', 'errorBody')}
        onRetry={() => void refetch()}
      />
    );
  }

  const readOnly = isReadOnly(data);
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 py-8">
      <h2 className="text-[15px] font-medium text-foreground">{t('overview', 'title')}</h2>
      {data.references.total === 0 ? (
        <OverviewNewProject
          projectId={projectId}
          canAct={!readOnly}
          onOpenImport={onOpenImport}
          onOpenAddArticle={onOpenAddArticle}
        />
      ) : readOnly ? (
        <p className="text-[13px] text-muted-foreground">{t('overview', 'viewerNote')}</p>
      ) : (
        <OverviewNextAction action={data.next_action}/>
      )}
      {data.references.total > 0 && <OverviewCards data={data}/>}
    </div>
  );
}
