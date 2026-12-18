/**
 * Advanced settings — PDF parsing and Danger zone.
 * Keywords, eligibility criteria, and study designs live in Project → Protocol.
 */

import {useState} from 'react';
import {useNavigate} from 'react-router';
import {useQueryClient} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {Trash2} from 'lucide-react';
import {deleteProject} from '@/services/projectSettingsService';
import {ApiError} from '@/integrations/api/client';
import {useAuth} from '@/contexts/AuthContext';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {useMyConnections} from '@/hooks/user/useLlmConnections';
import {useProjectConnections} from '@/hooks/project/useProjectConnections';
import {toast} from 'sonner';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import type {Json} from '@/integrations/supabase/types';
import {t} from '@/lib/copy';
import {HighQualityParsingToggle} from './HighQualityParsingToggle';

interface AdvancedProjectShape {
  name?: string;
  settings: Json;
}

interface AdvancedSettingsSectionProps {
    project: AdvancedProjectShape;
    projectId: string;
    /** Disables the parsing toggle and Delete project action for non-managers. Defaults to false. */
    isManager?: boolean;
}

export function AdvancedSettingsSection({
    project,
    projectId,
    isManager = false,
}: AdvancedSettingsSectionProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {user} = useAuth();

  const currentParserType: 'standard' | 'llamaparse' =
    (project.settings as { parsing?: { type?: 'standard' | 'llamaparse' } } | null | undefined)
      ?.parsing?.type === 'llamaparse'
      ? 'llamaparse'
      : 'standard';
  const myConnections = useMyConnections();
  const projectConnections = useProjectConnections(isManager ? projectId : null);
  const hasLlamaCloud = (rows: {provider: string; has_api_key: boolean}[] | undefined) =>
    Boolean(rows?.some((c) => c.provider === 'llama_cloud' && c.has_api_key));
  const hasLlamaCloudKey = hasLlamaCloud(myConnections.data) || hasLlamaCloud(projectConnections.data);

  const handleDeleteProject = async () => {
    setIsDeleting(true);
    const result = await deleteProject(projectId);
    setIsDeleting(false);

    if (!result.ok) {
      console.error('Error deleting project:', result.error);
      if (result.error instanceof ApiError && result.error.status === 403) {
        toast.error(t('project', 'advancedErrorDeletingMessage'));
        return;
      }
      toast.error(`${t('project', 'advancedErrorDeleting')}: ${result.error.message ?? ''}`);
      return;
    }
    toast.success(t('project', 'advancedProjectDeleted'));
    if (user?.id) void queryClient.invalidateQueries({queryKey: projectsListKey(user.id)});
    navigate('/');
  };

  return (
    <SettingsPage>
      <SettingsGroup>
        <HighQualityParsingToggle
          projectId={projectId}
          currentType={currentParserType}
          hasLlamaCloudKey={hasLlamaCloudKey}
          disabled={!isManager}
        />
      </SettingsGroup>

      <SettingsGroup title={t('project', 'advancedCardDangerTitle')} tone="danger">
        <SettingsRow label={t('project', 'advancedDeleteProjectHeading')} hint={t('project', 'advancedDeleteProjectWarning')}>
          {({describedBy}) => (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={!isManager} aria-describedby={describedBy} className="w-fit">
                  <Trash2 className="mr-2 h-4 w-4" strokeWidth={1.5} />
                  {t('project', 'advancedDeleteProjectButton')}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-destructive">
                    {t('project', 'advancedConfirmDeleteTitle')}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="space-y-2">
                    <p>
                      {t('project', 'advancedConfirmDeleteDescription')}{' '}
                      <strong>&quot;{project.name}&quot;</strong>.
                    </p>
                    <p>{t('project', 'advancedConfirmDeleteList')}</p>
                    <p className="font-medium text-destructive">{t('project', 'advancedConfirmDeleteFinal')}</p>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDeleteProject} disabled={isDeleting} variant="destructive">
                    {isDeleting ? t('project', 'advancedDeleting') : t('project', 'advancedConfirmDeleteButton')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  );
}
