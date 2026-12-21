/**
 * The shell's single source of truth, derived from the URL.
 *
 * AppShell must NOT consume ProjectContext: the provider wraps ProjectView
 * alone and everything above it — shell, sidebar, breadcrumb, section-view
 * switcher — reads the URL through `resolveProjectSection`, the same rule the
 * provider uses. `frontend/test/projectSectionNav.test.tsx` pins that AppShell
 * never imports it.
 * See docs/superpowers/specs/2026-09-07-projects-hub-shell-design.md §3.1.
 */
import {matchPath, useLocation, useSearchParams} from 'react-router';
import type {SidebarTabId} from '@/components/layout/sidebarConfig';
import {resolveProjectSection} from '@/lib/projectSection';

export interface ShellLocation {
  /** Non-null on `/projects/:projectId` and anything nested under it. */
  projectId: string | null;
  /** Null whenever `projectId` is null — `?tab=` on `/settings` is unrelated. */
  activeSection: SidebarTabId | null;
}

export function useShellLocation(): ShellLocation {
  const location = useLocation();
  const [searchParams] = useSearchParams();

  // `end: false` is a prefix match, so `/projects/p1`, `/projects/p1?tab=x` and
  // `/projects/p1/extraction/a9` all resolve the same project id.
  const match = matchPath({path: '/projects/:projectId', end: false}, location.pathname);
  const projectId = match?.params.projectId ?? null;

  if (projectId === null) {
    return {projectId: null, activeSection: null};
  }

  const activeSection = resolveProjectSection(searchParams);

  return {projectId, activeSection};
}
