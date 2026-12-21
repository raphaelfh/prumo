import {useEffect, useRef, type ComponentType, type ReactNode} from 'react';

import {cn} from '@/lib/utils';

interface SectionLayoutItem<Id extends string> {
  id: Id;
  label: string;
  icon: ComponentType<{className?: string; strokeWidth?: number}>;
}

interface SectionLayoutProps<Id extends string> {
  items: ReadonlyArray<SectionLayoutItem<Id>>;
  activeId: Id;
  onSelect: (id: Id) => void;
  ariaLabel: string;
  /** Tab semantics (`tablist`/`tab`) for a switcher that swaps panels in place;
   *  the default is plain buttons that mark the current one with `aria-current`. */
  tabs?: boolean;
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
      <div className="flex h-full flex-col @[42rem]/section:flex-row">
        <aside className="shrink-0 border-b border-border/40 @[42rem]/section:w-56 @[42rem]/section:overflow-y-auto @[42rem]/section:border-b-0 @[42rem]/section:border-r">
          <nav
            ref={navRef}
            aria-label={ariaLabel}
            role={tabs ? 'tablist' : undefined}
            className="flex gap-1 overflow-x-auto px-3 py-1.5 [scrollbar-width:none] @[42rem]/section:block @[42rem]/section:space-y-0.5 @[42rem]/section:overflow-x-visible @[42rem]/section:px-2 @[42rem]/section:py-4"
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
                  aria-current={!tabs && isActive ? 'page' : undefined}
                  data-active={isActive}
                  onClick={() => onSelect(item.id)}
                  className={cn(
                    'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors duration-75 [@media(pointer:coarse)]:min-h-11 @[42rem]/section:w-full @[42rem]/section:px-2',
                    'hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
                    isActive ? 'bg-muted text-foreground' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  {item.label}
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
