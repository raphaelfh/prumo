import {useEffect, useRef, type ComponentType, type ReactNode} from 'react';

import {PILL} from '@/components/ui/pill';
import {cn} from '@/lib/utils';

interface SectionLayoutItem<Id extends string> {
  id: Id;
  label: string;
  icon: ComponentType<{className?: string; strokeWidth?: number}>;
  /** Shown after the label, in the rail and in the phone strip. */
  status?: ReactNode;
}

interface SectionLayoutProps<Id extends string> {
  items: ReadonlyArray<SectionLayoutItem<Id>>;
  activeId: Id;
  onSelect: (id: Id) => void;
  ariaLabel: string;
  /** Tab semantics (`tablist`/`tab`) for a switcher that swaps panels in place;
   *  the default is plain buttons that mark the current one with `aria-current`. */
  tabs?: boolean;
  /** `aria-current` of the active item: 'location' for a page that scrolls through its sections. */
  current?: 'page' | 'location';
  /** The app sidebar lists these sections too: a strip at every width, and none while that list shows. */
  listedInSidebar?: boolean;
  /** The section body. It owns its own `p-2` gutter. */
  children: ReactNode;
}

/**
 * The one two-pane layout of a sectioned page (Protocol, Configuration, User
 * settings): a section rail beside the body, or ONE column with the rail as a
 * horizontally scrolling strip on top when the view is narrower than 42rem.
 * It declares its own container, so it reacts to the room it is given, not to
 * the viewport. The active item is scrolled to the middle of the strip, and
 * every item is a 44px target on a coarse pointer.
 *
 * A page never forks this: a new sectioned page passes its items.
 */
export function SectionLayout<Id extends string>({
  items,
  activeId,
  onSelect,
  ariaLabel,
  tabs = false,
  current = 'page',
  listedInSidebar = false,
  children,
}: SectionLayoutProps<Id>) {
  const navRef = useRef<HTMLElement>(null);

  // Strip mode only: bring the active item into view. A vertical rail does not
  // overflow, so there is nothing to scroll.
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[data-active="true"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth || typeof nav.scrollTo !== 'function') return;
    nav.scrollTo({left: active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2});
  }, [activeId]);

  return (
    <div className="@container/section min-h-0 flex-1 overflow-hidden">
      <div className={cn('flex h-full flex-col', !listedInSidebar && '@[42rem]/section:flex-row')}>
        <aside
          className={cn(
            'shrink-0 border-b border-border/40',
            listedInSidebar
              ? 'lg:group-data-[rail=shown]/shell:hidden'
              : '@[42rem]/section:w-56 @[42rem]/section:overflow-y-auto @[42rem]/section:border-b-0 @[42rem]/section:border-r',
          )}
        >
          <nav
            ref={navRef}
            aria-label={ariaLabel}
            role={tabs ? 'tablist' : undefined}
            className={cn(
              'flex gap-1 overflow-x-auto px-3 py-1.5 [@media(pointer:coarse)]:py-1 [scrollbar-width:none]',
              !listedInSidebar &&
                '@[42rem]/section:block @[42rem]/section:space-y-0.5 @[42rem]/section:overflow-x-visible @[42rem]/section:px-2 @[42rem]/section:py-4',
            )}
          >
            {items.map((item) => {
              const Icon = item.icon;
              const isActive = activeId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role={tabs ? 'tab' : undefined}
                  aria-selected={tabs ? isActive : undefined}
                  aria-current={!tabs && isActive ? current : undefined}
                  data-active={isActive}
                  onClick={() => onSelect(item.id)}
                  className={cn(
                    // Phone strip: PILLS (text only). Rail from 42rem: a full-width row.
                    PILL,
                    !listedInSidebar && '@[42rem]/section:h-auto @[42rem]/section:min-h-8 @[42rem]/section:w-full @[42rem]/section:justify-start @[42rem]/section:rounded-lg @[42rem]/section:px-2 @[42rem]/section:py-1.5 @[42rem]/section:text-left @[42rem]/section:[@media(pointer:coarse)]:min-h-11',
                  )}
                >
                  <Icon className={cn('hidden h-4 w-4 shrink-0', !listedInSidebar && '@[42rem]/section:block')} strokeWidth={1.5} aria-hidden="true" />
                  {item.label}
                  {item.status}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto bg-background">{children}</main>
      </div>
    </div>
  );
}
