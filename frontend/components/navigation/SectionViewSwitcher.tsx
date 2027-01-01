import { useRef, type KeyboardEvent } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Check, ChevronDown } from 'lucide-react';
import { useGuardedNavigate } from '@/hooks/useLeaveGuard';
import { useShellLocation } from '@/hooks/useShellLocation';
import { useProjectMemberRole } from '@/hooks/useProjectMemberRole';
import { useHeaderBack } from '@/contexts/HeaderActionsContext';
import { useDuplicateGroupCount } from '@/hooks/screening/useDuplicates';
import { useScreeningCounts } from '@/hooks/screening/useScreeningCounts';
import { getSectionViews, hasWideViews, viewFromUrl } from '@/components/layout/sectionViews';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/copy';
import {isLanding, PLACE_PARAMS as SCREENING_PLACE, TO_HEADING} from '@/lib/screening/place';
import {PILL} from '@/components/ui/pill';
import {cn} from '@/lib/utils';

/**
 * Where the tabs replace the one menu, by the bar's own width: 600, or 740 on
 * touch, where the pills are larger, and for `wide` views (Screening). One of
 * the two controls is `display: none` at any width, so only one is in the
 * accessibility tree. The wrapper may shrink while it holds the menu, never
 * while it holds the tabs. Change the three strings of a row together.
 */
const FOLD = {
  usual: {
    wrapper: 'not-[@media(pointer:coarse)]:@[37.5rem]/headerbar:shrink-0 @[46.25rem]/headerbar:shrink-0',
    tabs: 'not-[@media(pointer:coarse)]:@[37.5rem]/headerbar:flex @[46.25rem]/headerbar:flex',
    menu: 'not-[@media(pointer:coarse)]:@[37.5rem]/headerbar:hidden @[46.25rem]/headerbar:hidden',
  },
  wide: {
    wrapper: '@[46.25rem]/headerbar:shrink-0',
    tabs: '@[46.25rem]/headerbar:flex',
    menu: '@[46.25rem]/headerbar:hidden',
  },
};

/**
 * Where a count is only read out: on the tabs, measured with 1,976 on each of the four (touch has
 * larger pills), and on the button of the menu. Setup's own word folds before them.
 */
const COUNT_FOLD = {
  tabs: '@max-[56rem]/headerbar:sr-only [@media(pointer:coarse)]:@max-[68rem]/headerbar:sr-only',
  button: '@max-[23.125rem]/headerbar:sr-only [@media(pointer:coarse)]:@max-[24.375rem]/headerbar:sr-only',
  buttonBesideBack: '@max-[27rem]/headerbar:sr-only',
};

/** Beside a way back, on touch, 384 px do not hold a long name: its short one shows, and it is read out. */
const NAME_FOLD = {
  label: '[@media(pointer:coarse)]:@max-[24.0625rem]/headerbar:sr-only',
  short: 'hidden [@media(pointer:coarse)]:@max-[24.0625rem]/headerbar:inline',
};

/** The arrows, Home and End move the focus among the tabs; Enter or Space opens the one that has it. */
function moveAmongTabs(event: KeyboardEvent<HTMLElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === document.activeElement);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[event.key];
  if (at < 0 || to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  tabs.at(to % tabs.length)?.focus();
}

/** What a record's address adds to its view's. The switch goes to the view itself. */
const PLACE_PARAMS: Record<string, readonly string[]> = { screening: SCREENING_PLACE };

interface ViewLabelProps {
  label: string;
  count: number;
  labelClassName?: string;
  countClassName?: string;
}

/** A view's name, then how much waits in it; nothing at zero. */
function ViewLabel({ label, count, labelClassName, countClassName }: ViewLabelProps) {
  return (
    <>
      <span className={labelClassName}>{label}</span>
      {count > 0 && (
        <>
          {' '}
          <span className={cn('font-normal tabular-nums', countClassName)}>{count.toLocaleString('en-US')}</span>
        </>
      )}
    </>
  );
}

export function SectionViewSwitcher() {
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  const go = useGuardedNavigate();
  const {projectId, activeSection} = useShellLocation();
  const section = activeSection ?? '';
  const hasViews = getSectionViews(section).length > 0;
  const { isManager, loading: isRoleLoading } = useProjectMemberRole(hasViews ? (projectId ?? '') : '');
  const groups = useDuplicateGroupCount(projectId ?? '', section === 'screening' && isManager);
  const waiting = useScreeningCounts(projectId ?? '', section === 'screening');
  const hasBack = useHeaderBack() !== null;
  const counts: Record<string, number> = section === 'screening' ? { ...waiting, duplicates: groups } : {};
  const countOf = (view: string) => counts[view] ?? 0;

  /** A view was chosen in the menu, which then does not take the focus back. */
  const ledFromMenu = useRef(false);

  const views = getSectionViews(section).filter((v) => !v.managerOnly || isManager);
  if (views.length === 0) return null;

  const fold = FOLD[hasWideViews(section) ? 'wide' : 'usual'];
  const urlParam = views[0].urlParam;
  // Where Screening opens for a manager is not known yet: no view is the active one.
  const isOpening = section === 'screening' && isManager && isLanding(searchParams);
  const current = viewFromUrl(views, searchParams);
  const active = isOpening ? null : current.value;
  const activeLabel = isOpening ? t('layout', 'navScreening') : current.label;
  const shortLabel = isOpening ? undefined : current.shortLabel;

  const select = (value: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(urlParam, value);
    PLACE_PARAMS[section]?.forEach((name) => next.delete(name));
    const isScreening = section === 'screening';
    // The view that is open already: nothing is left, so nothing is asked.
    if (!isScreening && next.toString() === searchParams.toString()) return;
    // In Screening the heading of the view takes the focus: Enter is for the button of the page.
    go(`${pathname}?${next}`, { replace: true, state: isScreening ? TO_HEADING : null });
  };

  const ariaLabel =
    section === 'quality'
      ? t('navigation', 'viewsQualityAria')
      : section === 'screening'
        ? t('navigation', 'viewsScreeningAria')
        : section === 'prisma'
          ? t('navigation', 'viewsReportingAria')
          : section === 'articles'
            ? t('articles', 'viewsLabel')
            : t('navigation', 'viewsExtractionAria');

  return (
    // Screening's first tab is a manager's: until the role is known the tabs would move once it came.
    <div className={cn('flex min-w-0 items-center', fold.wrapper, section === 'screening' && isRoleLoading && 'invisible')}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={moveAmongTabs}
        className={cn('hidden items-center gap-1', fold.tabs)}
      >
        {views.map(({ value, label }, index) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={active === value}
            tabIndex={active === value || (active === null && index === 0) ? 0 : -1}
            data-testid={section === 'quality' ? `hitl-quality_assessment-tab-${value}` : undefined}
            onClick={() => select(value)}
            className={PILL}
          >
            <ViewLabel label={label} count={countOf(value)} countClassName={COUNT_FOLD.tabs} />
          </button>
        ))}
      </div>

      <div className={cn('min-w-0', fold.menu)}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="outline" className="min-w-0 max-w-full gap-1.5">
              {hasBack && shortLabel && (
                <span aria-hidden="true" className={NAME_FOLD.short}>
                  {shortLabel}
                </span>
              )}
              <ViewLabel
                label={activeLabel}
                count={active === null ? 0 : countOf(active)}
                labelClassName={cn('truncate', hasBack && shortLabel && NAME_FOLD.label)}
                countClassName={hasBack ? COUNT_FOLD.buttonBesideBack : COUNT_FOLD.button}
              />
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="center"
            onCloseAutoFocus={(event) => {
              if (ledFromMenu.current) event.preventDefault();
              ledFromMenu.current = false;
            }}
          >
            {views.map(({ value, label }) => (
              <DropdownMenuItem
                key={value}
                onSelect={() => {
                  ledFromMenu.current = section === 'screening';
                  select(value);
                }}
                aria-current={active === value}
                className="gap-1.5 [@media(pointer:coarse)]:min-h-11"
              >
                <ViewLabel label={label} count={countOf(value)} />
                {active === value && <Check className="ml-auto h-4 w-4" aria-hidden="true" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
