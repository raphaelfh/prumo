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
  projectName: string;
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
      <Skeleton className="h-8 w-64"/>
      <Skeleton className="mt-2 h-20 w-full"/>
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        <Skeleton className="h-36 w-full"/>
        <Skeleton className="h-36 w-full"/>
      </div>
    </section>
  );
}

export function OverviewTab({projectId, projectName, onOpenImport, onOpenAddArticle}: OverviewTabProps) {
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
      <h2 className="text-2xl font-semibold break-words text-foreground">{projectName}</h2>
      {data.references.total === 0 ? (
        <OverviewNewProject
          projectId={projectId}
          protocol={data.protocol}
          canAct={!readOnly}
          onOpenImport={onOpenImport}
          onOpenAddArticle={onOpenAddArticle}
        />
      ) : readOnly ? (
        <p className="text-[13px] text-muted-foreground">{t('overview', 'viewerNote')}</p>
      ) : (
        <OverviewNextAction data={data}/>
      )}
      {data.references.total > 0 && <OverviewCards data={data}/>}
    </div>
  );
}
