/** A project with no references: the same three entry actions as the Articles empty state. */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {ProjectEntryActions} from '@/components/articles/ProjectEntryActions';
import {useImportSelect} from '@/hooks/articles/useImportSelect';
import {t} from '@/lib/copy';

interface OverviewNewProjectProps {
  projectId: string;
  /** A viewer sees the explanation only. */
  canAct: boolean;
  onOpenImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
}

export function OverviewNewProject({projectId, canAct, onOpenImport, onOpenAddArticle}: OverviewNewProjectProps) {
  const selectImport = useImportSelect(onOpenImport);
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-border/40 bg-muted/10 px-4 py-16 text-center">
      <h3 className="text-base font-medium text-foreground">{t('overview', 'newProjectTitle')}</h3>
      <p className="max-w-sm text-[13px] text-muted-foreground">
        {t('overview', canAct ? 'newProjectBody' : 'newProjectViewerBody')}
      </p>
      {canAct && (
        <ProjectEntryActions projectId={projectId} onSelectImport={selectImport} onOpenAddArticle={onOpenAddArticle}/>
      )}
    </section>
  );
}
