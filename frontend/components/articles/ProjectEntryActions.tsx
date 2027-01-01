/**
 * The ways to get the first references, for who may add them: Import references (the one import
 * menu), a PubMed search, and Add manually. Where the caller has planned searches, running them
 * takes the place of a new one. Rendered by the Articles empty state and by the Overview's.
 */
import {Import, Search} from 'lucide-react';

import {ImportMenu, type ImportMethod} from '@/components/articles/ImportMenu';
import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button} from '@/components/ui/button';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {searchViewLink} from '@/lib/protocol/view';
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
    <div className="flex flex-wrap items-center justify-center gap-3">
      <ImportMenu projectId={projectId} onSelect={onSelectImport}>
        <Button size="default">
          <Import className="mr-2 h-4 w-4"/>
          {t('articles', 'importReferences')}
        </Button>
      </ImportMenu>
      {onRunPlanned ? (
        <Button size="default" variant="outline" onClick={onRunPlanned}>
          {t('articles', 'runPlanned')}
        </Button>
      ) : (
        <Button asChild size="default" variant="outline">
          <GuardedLink to={searchViewLink(projectId)}>
            <Search className="mr-2 h-4 w-4"/>
            {t('articles', 'emptySearchPubmed')}
          </GuardedLink>
        </Button>
      )}
      <Button size="default" variant="outline" onClick={onOpenAddArticle} disabled={!canEditArticles(role)}>
        {t('articles', 'emptyAddManually')}
      </Button>
    </div>
  );
}
