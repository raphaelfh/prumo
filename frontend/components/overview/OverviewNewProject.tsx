/** A project with no references: how to get some, and how far the protocol is. */
import {Link} from 'react-router';

import type {ImportMethod} from '@/components/articles/ImportMenu';
import {ProjectEntryActions} from '@/components/articles/ProjectEntryActions';
import {COARSE_HIT} from '@/components/ui/touch';
import {useImportSelect} from '@/hooks/articles/useImportSelect';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {count} from './OverviewPhaseGroups';

interface OverviewNewProjectProps {
  projectId: string;
  protocol: ProjectOverviewRead['protocol'];
  /** A viewer is told who adds references, and is offered nothing. */
  canAct: boolean;
  onOpenImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

export function OverviewNewProject({
  projectId,
  protocol,
  canAct,
  onOpenImport,
  onOpenAddArticle,
}: OverviewNewProjectProps) {
  const selectImport = useImportSelect(onOpenImport);
  const left = protocol.needed_missing;
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-border/40 bg-muted/10 px-4 py-16 text-center">
      <h3 className="text-base font-medium text-foreground">{t('overview', 'newProjectTitle')}</h3>
      <p className="max-w-sm text-[13px] text-muted-foreground">
        {t('articles', canAct ? 'listStartByImporting' : 'viewerCannotAdd')}
      </p>
      {canAct && (
        <ProjectEntryActions projectId={projectId} onSelectImport={selectImport} onOpenAddArticle={onOpenAddArticle}/>
      )}
      <p className="text-[13px] text-muted-foreground">
        {left === 0 ? t('overview', 'newProjectProtocolDone') : count('newProjectProtocol', left, 'newProjectProtocolOne')}{' '}
        <Link
          to={{search: '?tab=protocol'}}
          className={cn(
            'relative inline-block rounded-sm text-foreground underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
            COARSE_HIT,
          )}
        >
          {t('overview', 'openProtocol')}
        </Link>
      </p>
    </section>
  );
}
