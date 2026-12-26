/**
 * Project switcher in the sidebar header.
 * Controlled `open` state allows external triggers (⌘K).
 */
import React, {useRef, useState} from 'react';
import {ChevronDown, Folder, Loader2, Plus, RefreshCw} from 'lucide-react';
import {PIN_ROOM} from './pinRoom';
import {ROW_BASE} from './sidebarRow';
import {cn} from '@/lib/utils';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useProjectsList} from '@/hooks/useProjectsList';
import {useCreateProject} from '@/hooks/useCreateProject';
import {projectInitial} from '@/lib/projectName';
import {useSingleKeys} from '@/lib/singleKeys';
import {AddProjectDialog} from '@/components/project/AddProjectDialog';
import {t} from '@/lib/copy';

interface SidebarHeaderProps {
  projectName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Leave room in the row for the shell's pinned sidebar toggle. */
  pinnedToggle?: boolean;
}

export const SidebarHeader: React.FC<SidebarHeaderProps> = ({projectName, open, onOpenChange, pinnedToggle}) => {
  const {projects, loading, isError, retry, switchProject} = useProjectsList();
  const navigate = useGuardedNavigate();
  const singleKeys = useSingleKeys();
  const [showAddDialog, setShowAddDialog] = useState(false);
  const switcher = useRef<HTMLButtonElement>(null);
  const {create, isCreating} = useCreateProject(() => setShowAddDialog(false));

  return (
    <div className={cn('h-12 flex items-center px-3 border-b border-border/40', pinnedToggle && PIN_ROOM.sidebarRow)}>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            ref={switcher}
            type="button"
            aria-keyshortcuts={singleKeys ? 'G S' : undefined}
            className={cn(ROW_BASE, 'h-8 w-full justify-start gap-2 px-2 transition-colors group')}
          >
            <div className="h-5 w-5 rounded bg-primary/10 flex items-center justify-center shrink-0 border border-primary/15">
              <span className="text-[10px] font-semibold text-primary leading-none">
                {projectInitial(projectName)}
              </span>
            </div>
            <div className="min-w-0 flex-1 text-left">
              <h2 className="text-[13px] font-medium truncate text-foreground/80">
                {projectName || t('layout', 'defaultProjectName')}
              </h2>
            </div>
            <ChevronDown className="h-3 w-3 text-muted-foreground" />
            <KbdBadge keys={['G', 'S']} variant="sequence" className="ml-1" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[260px] p-1 shadow-elev-popover border-border/50">
          {loading ? (
            // A plain `<div>` here is an invalid child of Radix's `role="menu"`
            // container (which only owns menuitem/group-role children).
            // `DropdownMenuLabel` is Radix's non-interactive-content construct
            // for exactly this case.
            <DropdownMenuLabel className="flex items-center justify-center gap-2 p-4 font-normal">
              <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-hidden="true" />
              {/* The spinner had no accessible name at all. sr-only, never
                  `hidden` — `hidden` strips it from the a11y tree
                  (.claude/rules/frontend.md). */}
              <span className="sr-only">{t('layout', 'loadingProjects')}</span>
            </DropdownMenuLabel>
          ) : (
            <>
              {isError ? (
                // A failed read must never render as an empty list: without
                // this branch the menu is byte-identical to "you have no
                // projects", on every route the sidebar is mounted on, and on
                // `/projects/:id` the hub's ErrorState is not mounted to say
                // otherwise. This is the switcher's replacement for the toast
                // that `useProjectsList` used to fire.
                <>
                  <DropdownMenuLabel role="alert" className="text-[13px] font-normal text-muted-foreground">
                    {t('pages', 'dashboardCouldNotLoadProjects')}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={(event) => {
                      // Keep the menu open — the retry resolves in place.
                      event.preventDefault();
                      retry();
                    }}
                    className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60"
                  >
                    <RefreshCw className="h-3.5 w-3.5 mr-2" strokeWidth={1.5} />
                    <span>{t('patterns', 'errorTryAgain')}</span>
                  </DropdownMenuItem>
                </>
              ) : projects.length === 0 ? (
                <DropdownMenuLabel className="text-[13px] font-normal text-muted-foreground">
                  {t('layout', 'switcherNoProjects')}
                </DropdownMenuLabel>
              ) : (
                projects.map((project) => (
                  <DropdownMenuItem
                    key={project.id}
                    onClick={() => switchProject(project.id)}
                    className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60"
                  >
                    <div className="h-4 w-4 rounded bg-primary/10 flex items-center justify-center shrink-0 border border-primary/15 mr-2">
                      <span className="text-[9px] font-semibold text-primary leading-none">
                        {projectInitial(project.name)}
                      </span>
                    </div>
                    <span className="truncate">{project.name}</span>
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator className="bg-border/30" />
              <DropdownMenuItem
                onClick={() => setShowAddDialog(true)}
                className="px-2 py-1.5 rounded-md text-[13px] text-primary focus:bg-primary/5 focus:text-primary"
              >
                <Plus className="h-3.5 w-3.5 mr-2" />
                <span>{t('layout', 'createNewProject')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => navigate('/')}
                className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60"
              >
                <Folder className="h-3.5 w-3.5 mr-2" strokeWidth={1.5} />
                <span>{t('layout', 'backToProjects')}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AddProjectDialog
        open={showAddDialog}
        onOpenChange={setShowAddDialog}
        onCreate={create}
        isCreating={isCreating}
        opener={switcher}
      />
    </div>
  );
};

