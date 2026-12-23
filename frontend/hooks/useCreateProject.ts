/**
 * Creating a project from either entry point (the hub and the sidebar
 * switcher): one rule for the success path. A created project is opened once,
 * on its bare URL (the Articles section); a failed create toasts and reports
 * `false` so the dialog stays open with what the user typed.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {t} from '@/lib/copy';
import {createProject} from '@/services/projectsService';

export function useCreateProject(onCreated?: () => void) {
  const {user} = useAuth();
  const queryClient = useQueryClient();
  const navigate = useGuardedNavigate();
  const [isCreating, setIsCreating] = useState(false);

  const create = async (data: {name: string; description?: string}): Promise<boolean> => {
    if (!user?.id) {
      toast.error(t('pages', 'dashboardAuthRequired'));
      return false;
    }
    setIsCreating(true);
    const result = await createProject(data.name, data.description);
    setIsCreating(false);
    if (!result.ok) {
      toast.error(`${t('pages', 'dashboardErrorCreating')}: ${result.error.message}`);
      return false;
    }
    toast.success(t('pages', 'dashboardProjectCreated'));
    await queryClient.invalidateQueries({queryKey: projectsListKey(user.id)});
    onCreated?.();
    navigate(`/projects/${result.data.projectId}`);
    return true;
  };

  return {create, isCreating};
}
