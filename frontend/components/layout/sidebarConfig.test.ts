/**
 * `deriveSidebarNav` is the sidebar's whole branching logic, extracted so the
 * desktop rail and the mobile drawer cannot drift: they render the same groups
 * and differ only in chrome. Testing it here is what lets Task 4's component
 * tests stay small.
 */
import {describe, expect, it} from 'vitest';
import {deriveSidebarNav, sidebarItems, workspaceSectionTitle, type SidebarNavGroup} from './sidebarConfig';

/** Every leaf entry of the groups, the nested children in place of their group. */
const flatEntries = (groups: SidebarNavGroup[]) =>
  groups.flatMap((g) => g.items.flatMap((i) => ('children' in i ? i.children : [i])));

describe('deriveSidebarNav', () => {
  it('yields one WORKSPACE group when no project is open', () => {
    const groups = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/'});

    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe(workspaceSectionTitle);
    expect(groups[0].items.map((i) => i.id)).toEqual(['hub', 'settings']);
    expect(flatEntries(groups).map((i) => i.path)).toEqual(['/', '/settings']);
  });

  it('marks the workspace destination that matches the pathname', () => {
    const onSettings = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/settings'});

    expect(flatEntries(onSettings).find((i) => i.id === 'settings')?.active).toBe(true);
    expect(flatEntries(onSettings).find((i) => i.id === 'hub')?.active).toBe(false);
  });

  it('gives the hub a G-sequence letter and Settings none', () => {
    const groups = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/'});

    expect(flatEntries(groups).find((i) => i.id === 'hub')?.shortcut).toBe('H');
    // `⌘,` is owned by useGlobalShortcuts, not by this rail — no chip.
    expect(flatEntries(groups).find((i) => i.id === 'settings')?.shortcut).toBeUndefined();
  });

  it('yields the project sections, with `?tab=` paths, when a project is open', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'extraction', pathname: '/projects/p1'});

    const items = flatEntries(groups);
    expect(items).toHaveLength(sidebarItems.length);
    expect(items.find((i) => i.id === 'extraction')?.path).toBe('/projects/p1?tab=extraction');
    expect(items.find((i) => i.id === 'extraction')?.active).toBe(true);
    expect(items.find((i) => i.id === 'articles')?.active).toBe(false);
    // Precondition: the workspace group is genuinely absent, not merely last.
    expect(groups.some((g) => g.title === workspaceSectionTitle)).toBe(false);
  });

  it('keeps every project item on the G prefix', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'articles', pathname: '/projects/p1'});

    expect(flatEntries(groups).every((i) => typeof i.shortcut === 'string')).toBe(true);
  });

  it('nests Protocol under Planning & Protocol, open, with nothing else listed', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'articles', pathname: '/projects/p1'});

    expect(groups[0].items.map((i) => i.id)).toEqual(['overview', 'planning', 'settings']);
    const planning = groups[0].items[1];
    expect('children' in planning).toBe(true);
    if (!('children' in planning)) throw new Error('planning is not a group');
    expect(planning.label).toBe('Planning & Protocol');
    expect(planning.children.map((c) => c.id)).toEqual(['protocol']);
    expect(planning.children[0].path).toBe('/projects/p1?tab=protocol');
    expect(planning.children[0].shortcut).toBe('P');
  });

  it('marks the child, never the group, as active', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'protocol', pathname: '/projects/p1'});

    const planning = groups[0].items[1];
    if (!('children' in planning)) throw new Error('planning is not a group');
    expect(planning.children[0].active).toBe(true);
    expect('active' in planning).toBe(false);
    expect(flatEntries(groups).filter((i) => i.active).map((i) => i.id)).toEqual(['protocol']);
  });

  it('keeps every section routable', () => {
    expect(sidebarItems.map((i) => i.id)).toEqual([
      'overview',
      'protocol',
      'settings',
      'articles',
      'screening',
      'extraction',
      'quality',
      'prisma',
    ]);
  });
});
