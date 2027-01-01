/**
 * Sidebar footer user menu: avatar + dropdown with Profile/Settings, the way to the Team page for
 * a manager inside a project, the ways to report, cite and contribute, and Sign out.
 * Profile shows a toast until a real flow backs it.
 */
import React, {useRef, useState} from 'react';
import {ArrowUpRight, ChevronDown, CodeXml, Folder, LogOut, MessageSquare, Quote, Settings, UserPlus, User as UserIcon} from 'lucide-react';
import {FeedbackDialog} from '@/components/feedback/FeedbackDialog';
import {REPO_URL} from '@/lib/citation';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useSignOut} from '@/hooks/useSignOut';
import {toast} from 'sonner';
import {Avatar, AvatarFallback, AvatarImage} from '@/components/ui/avatar';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {useUserProfile} from '@/hooks/useNavigation';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {useShellLocation} from '@/hooks/useShellLocation';
import {t} from '@/lib/copy';
import {isProjectManager} from '@/types/project';

interface UserMenuProps {
  collapsed?: boolean;
  /** Runs after one of the menu's items has navigated, not when it is asked to. */
  onNavigate?: () => void;
}

export const UserMenu: React.FC<UserMenuProps> = ({collapsed, onNavigate}) => {
  const {user} = useUserProfile();
  const {projectId} = useShellLocation();
  const {data: projects} = useProjectsQuery();
  const navigate = useGuardedNavigate();
  const handleSignOut = useSignOut();
  // Outside the menu's content, so that the form outlives the closing menu.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const feedbackAsked = useRef(false);

  if (!user) return null;

  const project = projects?.find(({id}) => id === projectId);
  const canInvite = project !== undefined && isProjectManager(project, user.id);

  // The form opens once the menu has closed and the trigger has focus again:
  // a dialog gives focus back to whatever had it when it opened.
  const openFeedbackAfterClose = (event: Event) => {
    if (!feedbackAsked.current) return;
    feedbackAsked.current = false;
    event.preventDefault();
    triggerRef.current?.focus();
    setFeedbackOpen(true);
  };

  const showPlaceholder = (label: string) => toast.info(`${label}: ${t('layout', 'comingSoonTitle').toLowerCase()}`);

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          aria-haspopup="menu"
          className="flex items-center gap-2.5 w-full h-8 px-2.5 rounded-md text-left text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors duration-75"
        >
          <Avatar className="h-6 w-6 shrink-0 border border-border/40">
            <AvatarImage src={user.avatar} alt={user.name} />
            <AvatarFallback className="text-[9px] bg-muted">{user.initials}</AvatarFallback>
          </Avatar>
          {!collapsed && (
            <>
              <span className="text-[13px] truncate flex-1 min-w-0">{user.name}</span>
              <ChevronDown className="h-3.5 w-3.5 ml-auto text-muted-foreground shrink-0" strokeWidth={1.5} />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-64 p-1 shadow-elev-popover border-border/50" onCloseAutoFocus={openFeedbackAfterClose}>
        <DropdownMenuLabel className="font-normal px-2 py-1.5 flex items-center gap-2">
          <Avatar className="h-7 w-7 border border-border/40">
            <AvatarImage src={user.avatar} alt={user.name} />
            <AvatarFallback className="text-[10px] bg-muted">{user.initials}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium leading-tight text-foreground truncate">{user.name}</p>
            <p className="text-[12px] leading-tight text-muted-foreground truncate">{user.email}</p>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="bg-border/30" />
        <DropdownMenuItem onClick={() => navigate('/', undefined, onNavigate)} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <Folder className="mr-2 h-4 w-4" strokeWidth={1.5} />
          {t('layout', 'backToProjects')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => showPlaceholder(t('layout', 'profile'))} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <UserIcon className="mr-2 h-4 w-4" strokeWidth={1.5} />
          {t('layout', 'profile')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate('/settings', undefined, onNavigate)} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <Settings className="mr-2 h-4 w-4" strokeWidth={1.5} />
          <span className="flex-1">{t('layout', 'settings')}</span>
          <KbdBadge keys={['mod', ',']} />
        </DropdownMenuItem>
        {canInvite && (
          <DropdownMenuItem onClick={() => navigate(`/projects/${projectId}?tab=settings&section=team`, undefined, onNavigate)} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
            <UserPlus className="mr-2 h-4 w-4" strokeWidth={1.5} />
            {t('invitations', 'formTitle')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator className="bg-border/30" />
        <DropdownMenuItem onClick={() => { feedbackAsked.current = true; }} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <MessageSquare className="mr-2 h-4 w-4 shrink-0" strokeWidth={1.5} />
          {t('layout', 'reportOrSuggest')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate('/settings?tab=about', undefined, onNavigate)} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <Quote className="mr-2 h-4 w-4 shrink-0" strokeWidth={1.5} />
          {t('layout', 'citeOrContribute')}
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            <CodeXml className="mr-2 h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="flex-1">{t('layout', 'openSourceOnGitHub')}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
            <span className="sr-only">, {t('about', 'opensNewTab')}</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={handleSignOut} className="px-2 py-1.5 rounded-md text-[13px] focus:bg-muted/60">
          <LogOut className="mr-2 h-4 w-4" strokeWidth={1.5} />
          <span className="flex-1">{t('layout', 'signOut')}</span>
          <KbdBadge keys={['mod', '⇧', 'Q']} />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {feedbackOpen && <FeedbackDialog open onOpenChange={setFeedbackOpen} />}
    </>
  );
};

