import { useSearchParams } from 'react-router';
import { Check, ChevronDown } from 'lucide-react';
import { useShellLocation } from '@/hooks/useShellLocation';
import { useProjectMemberRole } from '@/hooks/useProjectMemberRole';
import { useDuplicateGroupCount } from '@/hooks/screening/useDuplicates';
import { getSectionViews, hasWideViews, viewFromUrl } from '@/components/layout/sectionViews';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/copy';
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

/** On touch the Screening tabs just fit from 740: under 810 a count is only read out, or it would push the bell under the panel toggle. */
const TAB_COUNT_FOLD = '[@media(pointer:coarse)]:@max-[50.625rem]/headerbar:sr-only';

/** A view's name, then how much waits in it; nothing at zero. */
function ViewLabel({ label, count, countClassName }: { label: string; count: number; countClassName?: string }) {
  if (count === 0) return label;
  return (
    <>
      <span>{label}</span> <span className={cn('tabular-nums opacity-70', countClassName)}>{count}</span>
    </>
  );
}

export function SectionViewSwitcher() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {projectId, activeSection} = useShellLocation();
  const section = activeSection ?? '';
  const hasViews = getSectionViews(section).length > 0;
  const { isManager } = useProjectMemberRole(hasViews ? (projectId ?? '') : '');
  const groups = useDuplicateGroupCount(projectId ?? '', section === 'screening' && isManager);
  const countOf = (view: string) => (view === 'duplicates' ? groups : 0);

  const views = getSectionViews(section).filter((v) => !v.managerOnly || isManager);
  if (views.length === 0) return null;

  const fold = FOLD[hasWideViews(section) ? 'wide' : 'usual'];
  const urlParam = views[0].urlParam;
  const { value: active, label: activeLabel } = viewFromUrl(views, searchParams);

  const select = (value: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(urlParam, value);
    setSearchParams(next, { replace: true });
  };

  const ariaLabel =
    section === 'quality'
      ? t('navigation', 'viewsQualityAria')
      : section === 'screening'
        ? t('navigation', 'viewsScreeningAria')
        : section === 'prisma'
          ? t('navigation', 'viewsReportingAria')
          : section === 'search'
            ? t('navigation', 'viewsSearchAria')
            : t('navigation', 'viewsExtractionAria');

  return (
    <div className={cn('flex min-w-0 items-center', fold.wrapper)}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={cn('hidden items-center gap-1', fold.tabs)}
      >
        {views.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={active === value}
            data-testid={section === 'quality' ? `hitl-quality_assessment-tab-${value}` : undefined}
            onClick={() => select(value)}
            className={PILL}
          >
            <ViewLabel label={label} count={countOf(value)} countClassName={TAB_COUNT_FOLD} />
          </button>
        ))}
      </div>

      <div className={cn('min-w-0', fold.menu)}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="outline" className="min-w-0 max-w-full gap-1.5">
              <span className="truncate">{activeLabel}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {views.map(({ value, label }) => (
              <DropdownMenuItem
                key={value}
                onSelect={() => select(value)}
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
