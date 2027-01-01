/**
 * Mobile sidebar (Sheet): the same two states as ProjectSidebar, from the same
 * `deriveSidebarNav`, with no badges and no resize. Navigation writes the URL
 * and closes the drawer.
 *
 * Drawer items are ROWS (`ROW_BASE`), not standard Buttons: they keep the focus ring
 * and a 44px minimum height on touch.
 */
import React, {useEffect} from 'react';
import {useLocation} from 'react-router';
import {Sheet, SheetContent, SheetHeader, SheetTitle} from '@/components/ui/sheet';
import {isRegistrationEntry} from '@/components/protocol/outline';
import {SectionStatus} from '@/components/protocol/SectionStatus';
import {useProtocolOutline} from '@/stores/protocolOutline';
import {ROW_BASE} from './sidebarRow';
import {SidebarSection} from './SidebarSection';
import {SidebarFooter} from './SidebarFooter';
import {BrandMark} from './SidebarBrandHeader';
import {SidebarNavNest} from './SidebarNavNest';
import {deriveSidebarNav, isNestEntry, type SidebarNavEntry} from './sidebarConfig';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {cn} from '@/lib/utils';
import {t} from '@/lib/copy';
import {projectInitial} from '@/lib/projectName';

interface MobileSidebarProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null on `/` and `/settings`: the drawer renders its workspace state. */
  projectId: string | null;
  activeTab: string;
  projectName?: string;
}

export const MobileSidebar: React.FC<MobileSidebarProps> = ({open, onOpenChange, projectId, activeTab, projectName}) => {
  const navigate = useGuardedNavigate();
  const {pathname, search} = useLocation();
  const outline = useProtocolOutline();
  const groups = deriveSidebarNav({projectId, activeTab, pathname, search, outline});

  // The drawer closes when the navigation runs, not when it is asked for: a
  // question about unsaved edits leaves it open, with focus on the item.
  const go = ({path, state}: SidebarNavEntry) => navigate(path, {state}, () => onOpenChange(false));

  // A save that was refused takes the person to the reason, which the drawer would cover.
  useEffect(
    () =>
      useLeaveGuardStore.subscribe(({goTo}) => {
        if (goTo) onOpenChange(false);
      }),
    [onOpenChange],
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        size="narrow"
        onCloseAutoFocus={(event) => {
          // The reason has the focus already: the menu button may not take it.
          if (document.activeElement !== document.body) event.preventDefault();
        }}
      >
        <div className="flex flex-col h-full">
          <SheetHeader className="px-3 py-3 pr-14 border-b border-border/40 shrink-0">
            <div className="flex items-center gap-2.5">
              {projectId !== null ? (
                <div className="h-5 w-5 rounded bg-primary/10 flex items-center justify-center shrink-0 border border-primary/15">
                  <span className="text-[10px] font-semibold text-primary leading-none">
                    {projectInitial(projectName)}
                  </span>
                </div>
              ) : (
                <BrandMark />
              )}
              <SheetTitle className="flex-1 text-left text-[13px] font-medium truncate text-foreground">
                {projectId !== null
                  ? projectName || t('layout', 'defaultProjectName')
                  : t('navigation', 'topbarBrandFull')}
              </SheetTitle>
            </div>
          </SheetHeader>

          <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto">
            {groups.map((group) => (
              <SidebarSection key={group.title} title={group.title}>
                {group.items.map((item) => {
                  const renderItem = (entry: SidebarNavEntry) => {
                    const Icon = entry.icon;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => go(entry)}
                        aria-current={entry.active ? 'page' : undefined}
                        className={cn(
                          ROW_BASE,
                          'h-9 w-full justify-start gap-2.5 px-2.5 transition-colors duration-75',
                          entry.active
                            ? 'bg-muted text-foreground font-medium'
                            : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                        )}
                      >
                        <Icon className={cn('h-4 w-4 shrink-0', entry.active && 'text-foreground')} strokeWidth={1.5} />
                        <span className="text-[13px]">{entry.label}</span>
                        {entry.left !== undefined && <SectionStatus left={entry.left} toRegister={isRegistrationEntry(entry.id)} />}
                      </button>
                    );
                  };
                  return isNestEntry(item) ? (
                    <SidebarNavNest key={item.id} id={item.id} icon={item.icon} label={item.label} active={item.children.some((child) => child.active)}>
                      {item.children.map(renderItem)}
                    </SidebarNavNest>
                  ) : (
                    renderItem(item)
                  );
                })}
              </SidebarSection>
            ))}
          </nav>

          <SidebarFooter onNavigate={() => onOpenChange(false)} />
        </div>
      </SheetContent>
    </Sheet>
  );
};
