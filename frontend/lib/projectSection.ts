/**
 * The one rule that turns a project URL into a section.
 *
 * `useShellLocation` (the shell above the project route) and `ProjectProvider`
 * (the project view) both call this on every render, so the rail, the
 * breadcrumb and the content can never disagree: a section the rail links to
 * is a section the content accepts. Valid ids come from `sidebarItems`; adding
 * a rail entry makes it routable here with no second list to update.
 *
 * Pure and read-only: it never writes the URL. A bare `/projects/:id` and an
 * unknown `?tab=` both resolve to the Overview, which says what to do next, and leave the address bar alone.
 */
import {sidebarItems, type SidebarTabId} from '@/components/layout/sidebarConfig';

const DEFAULT_SECTION: SidebarTabId = 'overview';

const SECTION_IDS: ReadonlySet<string> = new Set(sidebarItems.map((item) => item.id));

export function resolveProjectSection(searchParams: URLSearchParams): SidebarTabId {
  const tab = searchParams.get('tab');
  return tab !== null && SECTION_IDS.has(tab) ? (tab as SidebarTabId) : DEFAULT_SECTION;
}

/** Whether going to `to` from `pathname` keeps the person in this section of this project. */
export function staysInSection(to: string, pathname: string, section: SidebarTabId): boolean {
  const target = new URL(to, window.location.origin);
  return target.pathname === pathname && resolveProjectSection(target.searchParams) === section;
}
