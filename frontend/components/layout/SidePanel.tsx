/**
 * The one right panel of a page: several views, one at a time. A page holds its
 * state (`useSidePanel`) and passes the views; the content goes through a portal
 * into `AppShell`, so it keeps the page's context and state. The shell draws the
 * toggle. Under 800px a view covers everything below the header, on the same tree:
 * the page behind is inert, the focus moves into the panel, and closing returns it.
 *
 * Where the page has a main view (`useSidePanel`'s `start`), the other views are
 * visits: Escape and Close go back to it, and Escape on it is left to the page.
 *
 * A view stays mounted once shown, also while the panel is closed: a view that
 * must not request anything unseen checks `panel.open` and `panel.view`.
 *
 * See docs/superpowers/design-system/sidebar-and-panels.md §10.
 */
import {type MouseEvent, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ChevronDown, type LucideIcon} from 'lucide-react';

import {PanelToggleButton} from '@/components/layout/PanelToggleButton';
import {PIN_ROOM} from '@/components/layout/pinRoom';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {KbdBadge, type KbdKey} from '@/components/ui/kbd-badge';
import {ResizablePanel} from '@/components/ui/resizable-panel';
import {
  useSetPanelToggle,
  useSetSidePanelDocked,
  useSidePanelSlot,
  useSidePanelSlotRef,
} from '@/contexts/HeaderActionsContext';
import {useSidebar} from '@/contexts/SidebarContext';
import {useIsBelowDesktop, useIsPanelCover} from '@/hooks/use-mobile';
import {isDialogOpen, isTypingTarget, useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {fitSidePanel, SIDE_PANEL, type SidePanelState, useShellWidths} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import {focusedOpener} from '@/lib/dialogOpener';
import {cn} from '@/lib/utils';

export interface SidePanelView {
  id: string;
  label: string;
  icon: LucideIcon;
  /** The key the page binds for this view, shown beside its name. */
  shortcut?: KbdKey[];
  /** Where the panel would cover the page, the page draws this view itself: the panel neither shows nor blocks. */
  inPage?: boolean;
  /** Drawn by the page and chosen in the view menu, it takes the focus itself. */
  onChosenInPage?: () => void;
  /** The heading while the view asks something: in the place of the view menu, and it takes the focus itself. */
  heading?: ReactNode;
  content: ReactNode;
}

interface SidePanelProps {
  panel: SidePanelState;
  views: SidePanelView[];
}

const TOUCH = '[@media(pointer:coarse)]:min-h-11';

// A mouse press on the toggle leaves focus where it is.
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** The shell's side: where a page's panel is portalled to. */
export function SidePanelSlot() {
  return <div ref={useSidePanelSlotRef()} className="contents" />;
}

/** A page without views has no panel and no toggle. */
export function SidePanel({panel, views}: SidePanelProps) {
  return views.length > 0 ? <PagePanel panel={panel} views={views} /> : null;
}

function PagePanel({panel, views}: SidePanelProps) {
  const slot = useSidePanelSlot();
  const cover = useIsPanelCover();
  const belowDesktop = useIsBelowDesktop();
  const {sidebarCollapsed, sidebarAside, setSidebarAside} = useSidebar();
  const widths = useShellWidths(slot, {
    // Below `lg` the sidebar is a drawer and takes no room.
    sidebarKept: !belowDesktop && (!sidebarCollapsed || sidebarAside),
    sidebarShown: !sidebarCollapsed,
  });
  const fit = fitSidePanel(widths.frame, widths.sidebar);
  const stepAside = panel.open && !cover && fit.aside;
  const view = views.find((candidate) => candidate.id === panel.view);
  // `shown` is what the panel draws; an in-page view leaves it empty while it stays open.
  const shown = panel.open && !(cover && view?.inPage);
  const atStart = panel.start !== null && panel.view === panel.start;
  const visiting = panel.open && panel.start !== null && !atStart;

  const closeRef = useRef(panel.close);
  const toggleRef = useRef(panel.toggle);
  useEffect(() => {
    closeRef.current = panel.close;
    toggleRef.current = panel.toggle;
  });
  useLayoutEffect(() => {
    if (!stepAside) return;
    // The panel is open here, so this closes it, also from a visit.
    setSidebarAside({close: () => toggleRef.current()});
    return () => setSidebarAside(null);
  }, [stepAside, setSidebarAside]);

  useSetSidePanelDocked(panel.open && !cover);

  // A view mounts when first shown and then stays, hidden.
  const [seen, setSeen] = useState<string[]>([]);
  if (panel.open && view && !seen.includes(view.id)) setSeen([...seen, view.id]);

  // Choosing a view moves the focus to its heading; toggling does not.
  const heading = useRef<HTMLHeadingElement>(null);
  const lastChosen = useRef(panel.chosen);
  const focusHeading = () => heading.current?.focus({preventScroll: true});
  useEffect(() => {
    if (lastChosen.current === panel.chosen) return;
    lastChosen.current = panel.chosen;
    focusHeading();
  }, [panel.chosen]);
  // The view menu gives the focus back to its button as it closes: the heading takes it there.
  const picked = useRef(false);

  // A covering panel, or a visit, borrows the focus: remember who had it.
  const covering = shown && cover;
  const borrows = covering || visiting;
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!borrows) return;
    const inside = document.getElementById(panel.id)?.contains(document.activeElement);
    opener.current = inside ? null : focusedOpener();
  }, [borrows, panel.id]);

  // Covering, the page behind takes neither focus nor clicks. On close this frees it
  // before the effect below gives the focus back.
  useLayoutEffect(() => {
    if (!covering) return;
    const inside = document.getElementById(panel.id)?.contains(document.activeElement);
    const page = slot?.parentElement?.querySelector('main');
    page?.setAttribute('inert', '');
    if (!inside) focusHeading();
    return () => page?.removeAttribute('inert');
  }, [covering, slot, panel.id]);

  // Closing, or ending a visit, with the focus inside hands it to who had it, else to the toggle.
  const toggle = useRef<HTMLSpanElement>(null);
  const ended = !shown || atStart;
  const asks = view?.heading !== undefined;
  useLayoutEffect(() => {
    if (!ended) return;
    // The view that is back asks: the focus is on its question.
    if (shown && asks) {
      opener.current = null;
      return;
    }
    const element = document.getElementById(panel.id);
    const from = opener.current;
    opener.current = null;
    const active = document.activeElement;
    // A click on the panel's bare surface leaves the focus nowhere, on the body.
    const lost = from !== null && active === document.body;
    if (!lost && !element?.contains(active)) return;
    // Chosen from the panel's own menu, it goes with the panel.
    const usable = from?.isConnected && !from.matches(':disabled') && (shown || !element?.contains(from));
    (usable ? from : toggle.current?.querySelector('button'))?.focus();
  }, [ended, shown, asks, panel.id]);

  useSetPanelToggle(
    <span ref={toggle} role="presentation" className="flex" onMouseDown={keepFocus}>
      <PanelToggleButton
        side="right"
        pressed={panel.open}
        onToggle={panel.toggle}
        ariaLabel={t('layout', 'sidePanelToggle')}
        shortcut={['mod', '⇧', 'B']}
      />
    </span>,
  );

  useKeyboardShortcuts({
    bindings: [{type: 'chord', key: 'b', mod: true, shift: true, ignoreRepeat: true, handler: panel.toggle}],
    enabled: true,
  });

  // Escape leaves the view before anything the page does with it: capture phase,
  // and it yields to an overlay, a tooltip and a text field. The main view is no visit.
  const escapes = panel.open && !atStart;
  useEffect(() => {
    if (!escapes) return;
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented || isDialogOpen() || isTypingTarget(event)) return;
      if (document.querySelector('[role="tooltip"]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKeyDownCapture, {capture: true});
    return () => window.removeEventListener('keydown', onKeyDownCapture, {capture: true});
  }, [escapes]);

  if (!slot) return null;

  return createPortal(
    <ResizablePanel
      key={panel.id}
      id={panel.id}
      side="left"
      defaultWidth={SIDE_PANEL.width}
      minWidth={SIDE_PANEL.min}
      maxWidth={fit.max}
      snapCollapseAt={0}
      collapsed={!shown}
      keepMounted
      collapsible={false}
      arrowsFollowSide
      homeEndKeys
      resetOnDoubleClick
      coarseTarget
      cover={cover}
      ariaLabel={view?.label ?? t('layout', 'sidePanel')}
      handleLabel={t('layout', 'sidePanelResize')}
      tooltipLabel={t('layout', 'sidePanelResizeHint')}
      className={cn(
        'bg-sidebar',
        cover ? 'absolute inset-x-0 top-12 bottom-0 z-[var(--z-header)]' : 'border-l border-border/40',
      )}
    >
      <div className="flex h-full flex-col">
        {/* Level with the header. Docked, the pinned toggle lies over its right end. */}
        <div
          className={cn(
            'flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/40 pl-2',
            cover ? 'pr-2' : PIN_ROOM.panelRow,
          )}
        >
          {view?.heading}
          {view && !view.heading && (
            <h2 ref={heading} tabIndex={-1} className="min-w-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className={cn('max-w-full gap-1', TOUCH)}>
                    <span className="truncate">{view.label}</span>
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  onCloseAutoFocus={(event) => {
                    if (!picked.current) return;
                    picked.current = false;
                    event.preventDefault();
                    if (shown) focusHeading();
                    else view.onChosenInPage?.();
                  }}
                >
                  <DropdownMenuRadioGroup
                    value={view.id}
                    onValueChange={(next) => {
                      picked.current = true;
                      panel.show(next);
                    }}
                  >
                    {views.map((candidate) => (
                      <DropdownMenuRadioItem key={candidate.id} value={candidate.id} className={TOUCH}>
                        {candidate.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </h2>
          )}
          {!view && (
            <h2
              ref={heading}
              tabIndex={-1}
              className="rounded-md pl-1 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('layout', 'sidePanelViews')}
            </h2>
          )}
          {cover ? (
            <Button variant="ghost" size="sm" className={cn('ml-auto', TOUCH)} onClick={panel.close}>
              {t('layout', 'sidePanelClose')}
            </Button>
          ) : null}
        </div>
        {view ? null : (
          <ul className="space-y-0.5 p-2">
            {views.map((candidate) => (
              <li key={candidate.id}>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn('w-full justify-start gap-2.5', TOUCH)}
                  onClick={() => panel.show(candidate.id)}
                >
                  <candidate.icon strokeWidth={1.5} aria-hidden="true" />
                  <span className="truncate">{candidate.label}</span>
                  {candidate.shortcut ? <KbdBadge keys={candidate.shortcut} className="ml-auto" /> : null}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {views
          .filter((candidate) => seen.includes(candidate.id) && !(cover && candidate.inPage))
          .map((candidate) => (
            <div key={candidate.id} hidden={candidate.id !== view?.id} className="min-h-0 flex-1 overflow-y-auto">
              {candidate.content}
            </div>
          ))}
      </div>
    </ResizablePanel>,
    slot,
  );
}
