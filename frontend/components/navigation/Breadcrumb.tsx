/**
 * Route-derived breadcrumb for the shell's top bar.
 *
 *   /               → Projects
 *   /settings       → Settings
 *   /projects/:id   → <project name> › <section>   (section keeps its info tooltip;
 *                     the protocol's Search view is named Search)
 *
 * This replaces three ad-hoc title treatments — the Topbar brand block, the
 * Topbar section title and the `/settings` page title — with one
 * (ledger 2026-09-07T14:50Z). Reads the URL, never ProjectContext: the bar now
 * renders above ProjectProvider.
 *
 * A page inside a section may ask for a way back (`useSetHeaderBack`): it takes
 * the crumbs' place.
 *
 * The root has FOUR states, not two. `project?.name` being `undefined` covers
 * a read still in flight, a read that FAILED, and an id the caller's list does
 * not contain — and collapsing them into one `aria-hidden` shimmer leaves this
 * landmark permanently empty to a screen reader whenever the list read fails,
 * with the hub's ErrorState not mounted on `/projects/:id` to say otherwise.
 * The switcher (`SidebarHeader`) owns the retry; this bar only has to name
 * what happened.
 */
import React, {useLayoutEffect, useRef} from 'react';
import {ChevronLeft, ChevronRight, Info} from 'lucide-react';
import {cn} from '@/lib/utils';
import {useLocation} from 'react-router';
import {Button} from '@/components/ui/button';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {TruncatedText} from '@/components/runs/header/TruncatedText';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {tabIdToLabel} from '@/components/layout/sidebarConfig';
import {getSectionViews, hasWideViews, sectionDescriptionKey} from '@/components/layout/sectionViews';
import {type HeaderBack, useHeaderBack} from '@/contexts/HeaderActionsContext';
import {useSidebar} from '@/contexts/SidebarContext';
import {t} from '@/lib/copy';
import {isShown} from '@/lib/isShown';
import {viewOf} from '@/lib/protocol/view';

type BreadcrumbRoot = {kind: 'loading'} | {kind: 'text'; text: string};

/**
 * How the root crumb folds: `text` for the name, which stays for screen
 * readers, `box` for the chevron and the shimmer. `wide` is Screening, whose
 * tabs leave no room for the name under 1024px. The widths are the
 * bar's own (container `headerbar`); each string has one class that unfolds,
 * so no two compete.
 */
const ROOT_FOLD = {
  usual: {
    onlyHere: {
      text: 'sr-only @[50rem]/headerbar:not-sr-only',
      box: 'hidden @[50rem]/headerbar:block',
    },
    inSidebar: {
      text: 'sr-only max-lg:@[50rem]/headerbar:not-sr-only',
      box: 'hidden max-lg:@[50rem]/headerbar:block',
    },
  },
  wide: {
    onlyHere: {
      text: 'sr-only @[64rem]/headerbar:not-sr-only',
      box: 'hidden @[64rem]/headerbar:block',
    },
    inSidebar: {text: 'sr-only', box: 'hidden'},
  },
};

/** Focus the sidebar's control that this window draws: the pinned toggle, or the hamburger. */
function focusSidebarControl() {
  const controls = document.querySelectorAll<HTMLElement>(
    'button[data-sidebar-control], [data-sidebar-control] button',
  );
  Array.from(controls).find(isShown)?.focus();
}

/**
 * One crumb. A cut crumb is a Tab stop; one that fits or has folded is not, and
 * the browser drops focus to the body when the element that holds it stops being
 * one. So the crumb hands focus over first: `TruncatedText` only sets state when
 * it hears of the new size, and this observer hears of it before React renders.
 */
function Crumb({text, className, textClassName}: {text: string; className: string; textClassName: string}) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const wrapper = ref.current;
    if (!wrapper || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const focused = document.activeElement;
      if (!focused || !wrapper.contains(focused)) return;
      if (focused.clientWidth <= 1 || focused.scrollWidth <= focused.clientWidth) focusSidebarControl();
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  return (
    <span ref={ref} className={className}>
      <TruncatedText className={textClassName} text={text} />
    </span>
  );
}

/** The way back, its word only where the slot has room for it (container `crumbs`). */
function BackButton({label, onBack}: HeaderBack) {
  return (
    <Button variant="ghost" size="sm" onClick={onBack} className="shrink-0 gap-1.5">
      <ChevronLeft strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only @[9rem]/crumbs:not-sr-only">{label}</span>
    </Button>
  );
}

export const AppBreadcrumb: React.FC = () => {
  const back = useHeaderBack();
  const {projectId, activeSection} = useShellLocation();
  const location = useLocation();
  const {sidebarCollapsed} = useSidebar();
  const {data: projects, isError} = useProjectsQuery();

  const project = projectId === null ? undefined : projects?.find((p) => p.id === projectId);
  const descriptionKey = activeSection === null ? undefined : sectionDescriptionKey[activeSection];

  // Order matters, and the "still loading" test is `projects === undefined`
  // rather than `isLoading`: that also covers the query disabled under an
  // empty identity, which `isLoading` reports as false.
  let root: BreadcrumbRoot;
  if (projectId === null) {
    root = {
      kind: 'text',
      text: location.pathname === '/settings' ? t('layout', 'settings') : t('layout', 'projects'),
    };
  } else if (project !== undefined) {
    root = {kind: 'text', text: project.name};
  } else if (isError) {
    root = {kind: 'text', text: t('navigation', 'breadcrumbProjectLoadFailed')};
  } else if (projects === undefined) {
    root = {kind: 'loading'};
  } else {
    // Resolved, and this id is not in the caller's list: a stale bookmark, a
    // revoked membership, an id the filtered list does not carry. Ordinary,
    // not a failure — it must not borrow the error string.
    root = {kind: 'text', text: t('navigation', 'breadcrumbProjectNotFound')};
  }

  // Beside a section the root folds on a narrow bar. With the sidebar open it also folds from a
  // 1024px window up, where the sidebar itself shows the name (or its loading). A name that could
  // not be found is said only here, so it keeps the closed-sidebar rule.
  const besideSection = projectId !== null && activeSection !== null;
  const inSidebar = !sidebarCollapsed && (project !== undefined || root.kind === 'loading');
  const beside = besideSection && hasWideViews(activeSection) ? 'wide' : 'usual';
  const fold = ROOT_FOLD[beside][inSidebar ? 'inSidebar' : 'onlyHere'];
  // Search is a view of the protocol, and an entry of the sidebar by that name.
  const onSearch = activeSection === 'protocol' && viewOf(new URLSearchParams(location.search)) === 'search';
  const section = onSearch ? t('protocol', 'sectionSearch') : (tabIdToLabel[activeSection ?? ''] ?? '');
  const besideViews = besideSection && getSectionViews(activeSection).length > 0;

  if (back !== null) {
    return (
      <nav aria-label={t('navigation', 'breadcrumbAria')} className="@container/crumbs flex min-w-0 flex-1">
        <BackButton {...back} />
      </nav>
    );
  }

  return (
    <nav
      aria-label={t('navigation', 'breadcrumbAria')}
      // On a phone Screening's views, their count and Setup leave no room: the menu says where one is.
      className={cn('flex min-w-0 items-center gap-1.5 px-2', beside === 'wide' && '@max-[31rem]/headerbar:sr-only')}
    >
      {root.kind === 'loading' ? (
        // The name has not resolved yet: a shimmer that folds as the name will, so nothing
        // flashes and goes, plus words, because an aria-hidden shimmer is not a breadcrumb.
        <>
          <span
            className={cn('h-[13px] w-24 animate-pulse rounded bg-muted', besideSection && fold.box)}
            aria-hidden="true"
          />
          <span className="sr-only">{t('layout', 'loadingProjects')}</span>
        </>
      ) : (
        // The root gives way first: the section is what the bar is for. The factor is that large
        // because a section squeezed by a tenth of a pixel is already cut to an ellipsis.
        <Crumb
          className={cn('min-w-0 shrink-[99999]', besideSection && fold.text)}
          textClassName="text-header-title font-medium text-foreground"
          text={root.text}
        />
      )}

      {besideSection && (
        <>
          <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground', fold.box)} aria-hidden="true" />
          <Crumb
            className={cn('min-w-0', !besideViews && '@[50rem]/headerbar:shrink-0')}
            textClassName="text-header-title text-muted-foreground"
            text={section}
          />
          {descriptionKey !== undefined && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="hidden shrink-0 rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 @[46.25rem]/headerbar:inline-flex"
                    aria-label={t('navigation', descriptionKey)}
                  >
                    <Info className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{t('navigation', descriptionKey)}</p>
                </TooltipContent>
              </Tooltip>
          )}
        </>
      )}
    </nav>
  );
};
