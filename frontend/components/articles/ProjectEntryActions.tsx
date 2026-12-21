/**
 * The three ways to start a project with no references: Import references (the
 * one import menu), Add manually, and a plain link to plan eligibility first.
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
}

export function ProjectEntryActions({projectId, onSelectImport, onOpenAddArticle}: ProjectEntryActionsProps) {
  const {role} = useProjectMemberRole(projectId);
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-3">
        <ImportMenu projectId={projectId} onSelect={onSelectImport}>
          <Button
            size="default"
            className="px-6 text-[13px] font-medium rounded-lg bg-foreground text-background hover:bg-foreground/90 transition-colors shadow-xs"
          >
            <Import className="mr-2 h-4 w-4"/>
            {t('articles', 'importReferences')}
          </Button>
        </ImportMenu>
        <Button
          size="default"
          variant="outline"
          onClick={onOpenAddArticle}
          disabled={!canEditArticles(role)}
          className="px-6 text-[13px] font-medium rounded-lg border-border/50 hover:bg-muted/50 transition-colors"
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
