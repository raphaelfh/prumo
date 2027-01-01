/**
 * Creating a project from either entry point (the hub and the sidebar switcher): one press makes one
 * project, and the idea typed for it moves into it. `records` opens Articles; the two other choices
 * open Protocol, with a note of what that page does on arrival. A failed create toasts and keeps the
 * text where it is. Somebody who went elsewhere while it was made stays there: nothing opens or starts.
 */
import {useQueryClient, type QueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {t} from '@/lib/copy';
import {projectNameOf} from '@/lib/projectName';
import {resolveProjectSection} from '@/lib/projectSection';
import {createProject} from '@/services/projectsService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {
  AccountChanged,
  claimCreation,
  clearStartText,
  creationLeft,
  forThisAccount,
  keepStartText,
  NEW_PROJECT,
  NEW_PROJECT_NAME,
  setArrival,
  startTextOf,
  useCreating,
} from '@/stores/protocolStartText';

/** What was chosen in the dialog. The idea itself is read from the start-text store. */
export type NewProject = {how: 'draft' | 'hand'} | {how: 'records'; name: string};
/** What became of it. `protocolOpened`: the Protocol page is opening, and takes the focus. */
export type Creation = 'failed' | 'created' | 'protocolOpened';

interface Surroundings {
  userId: string;
  queryClient: QueryClient;
  navigate: ReturnType<typeof useGuardedNavigate>;
  onCreated?: () => void;
}

/**
 * The page the address bar names. It names a page whose code still loads before the router renders
 * it, which is when `leaveCreation` would hear of it.
 */
function shownPlace(): string {
  const {pathname, search} = window.location;
  return pathname.startsWith('/projects/') ? `${pathname} ${resolveProjectSection(new URLSearchParams(search))}` : pathname;
}

/** Creates once, moves the idea into the project and goes there. Rejects with `AccountChanged`. */
async function createAndOpen(request: NewProject, {userId, queryClient, navigate, onCreated}: Surroundings): Promise<Creation> {
  const pressedAt = shownPlace();
  const name = request.how === 'records' ? request.name.trim() : projectNameOf(startTextOf(NEW_PROJECT));
  const result = await forThisAccount(createProject(name));
  const list = {queryKey: projectsListKey(userId)};
  if (!result.ok) {
    toast.error(`${t('pages', 'dashboardErrorCreating')}: ${result.error.message}`);
    // If only the answer was lost, the project shows up there.
    void queryClient.invalidateQueries(list);
    return 'failed';
  }
  toast.success(t('pages', 'dashboardProjectCreated'));
  await forThisAccount(queryClient.invalidateQueries(list));
  const {projectId} = result.data;
  keepStartText(projectId, startTextOf(NEW_PROJECT));
  clearStartText(NEW_PROJECT);
  clearStartText(NEW_PROJECT_NAME);
  onCreated?.();
  if (creationLeft() || shownPlace() !== pressedAt) return 'created';
  if (request.how === 'records') {
    navigate(`/projects/${projectId}?tab=articles`);
    return 'created';
  }
  // Stays 'created' while the question about unsaved edits is open.
  let creation: Creation = 'created';
  navigate(`/projects/${projectId}?tab=protocol`, undefined, () => {
    setArrival(projectId, request.how);
    // The page takes the focus, not the button that asked.
    useLeaveGuardStore.setState({asker: null});
    creation = 'protocolOpened';
  });
  return creation;
}

export function useCreateProject(onCreated?: () => void): {create: (request: NewProject) => Promise<Creation>; isCreating: boolean} {
  const {user} = useAuth();
  const queryClient = useQueryClient();
  const navigate = useGuardedNavigate();
  const isCreating = useCreating();

  const create = async (request: NewProject): Promise<Creation> => {
    if (!user?.id) {
      toast.error(t('pages', 'dashboardAuthRequired'));
      return 'failed';
    }
    // Held until the landing.
    const release = claimCreation();
    if (!release) return 'failed';
    const creation = await createAndOpen(request, {userId: user.id, queryClient, navigate, onCreated}).catch(
      (error: unknown): Creation => {
        // The next account hears nothing of it.
        if (!(error instanceof AccountChanged)) toast.error(t('pages', 'dashboardErrorCreating'));
        return 'failed';
      },
    );
    release();
    return creation;
  };

  return {create, isCreating};
}
