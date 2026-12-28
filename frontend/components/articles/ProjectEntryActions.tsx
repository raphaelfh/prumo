/**
 * The ways to start a project with no references: Import references (the one
 * import menu), Run planned searches where the caller offers it, Add manually,
 * and a plain link to plan eligibility first.
 * Rendered by the Articles empty state and by the Overview's new-project state.
 */
import {Import} from 'lucide-react';
import {Link} from 'react-router';

import {ImportMenu, type ImportMethod} from '@/components/articles/ImportMenu';
import {Button} from '@/components/ui/button';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {canEditArticles} from '@/types/project';

interface ProjectEntryActionsProps {
  projectId: string;
  onSelectImport: (method: ImportMethod) => void;
  onOpenAddArticle: () => void;
  /** Opens Sources; absent where nothing is planned, or the person may not run it. */
  onRunPlanned?: () => void;
}

export function ProjectEntryActions({projectId, onSelectImport, onOpenAddArticle, onRunPlanned}: ProjectEntryActionsProps) {
  const {role} = useProjectMemberRole(projectId);
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-3">
        <ImportMenu projectId={projectId} onSelect={onSelectImport}>
          <Button size="default">
            <Import className="mr-2 h-4 w-4"/>
            {t('articles', 'importReferences')}
          </Button>
        </ImportMenu>
        {onRunPlanned && (
          <Button size="default" variant="outline" onClick={onRunPlanned}>
            {t('articles', 'runPlanned')}
          </Button>
        )}
        <Button
          size="default"
          variant="outline"
          onClick={onOpenAddArticle}
          disabled={!canEditArticles(role)}
        >
          {t('articles', 'emptyAddManually')}
        </Button>
      </div>
      <Link
        to={{search: '?tab=protocol&section=eligibility'}}
        className="text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {t('articles', 'emptyPlanEligibility')}
      </Link>
    </div>
  );
}
