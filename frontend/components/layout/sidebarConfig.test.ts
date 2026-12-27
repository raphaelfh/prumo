/**
 * `deriveSidebarNav` is the sidebar's whole branching logic, extracted so the
 * desktop rail and the mobile drawer cannot drift: they render the same groups
 * and differ only in chrome. Testing it here is what lets Task 4's component
 * tests stay small.
 */
import {describe, expect, it} from 'vitest';
import {deriveSidebarNav, sidebarItems, tabIdToLabel, workspaceSectionTitle, type SidebarNavGroup} from './sidebarConfig';

/** Every leaf entry of the groups, the nested children in place of their group. */
const flatEntries = (groups: SidebarNavGroup[]) =>
  groups.flatMap((g) => g.items.flatMap((i) => ('children' in i ? i.children : [i])));

describe('deriveSidebarNav', () => {
  it('yields one WORKSPACE group when no project is open', () => {
    const groups = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/', search: ''});

    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe(workspaceSectionTitle);
    expect(groups[0].items.map((i) => i.id)).toEqual(['hub', 'settings']);
    expect(flatEntries(groups).map((i) => i.path)).toEqual(['/', '/settings']);
  });

  it('marks the workspace destination that matches the pathname', () => {
    const onSettings = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/settings', search: ''});

    expect(flatEntries(onSettings).find((i) => i.id === 'settings')?.active).toBe(true);
    expect(flatEntries(onSettings).find((i) => i.id === 'hub')?.active).toBe(false);
  });

  it('gives the hub a G-sequence letter and Settings none', () => {
    const groups = deriveSidebarNav({projectId: null, activeTab: '', pathname: '/', search: ''});

    expect(flatEntries(groups).find((i) => i.id === 'hub')?.shortcut).toBe('H');
    // `⌘,` is owned by useGlobalShortcuts, not by this rail — no chip.
    expect(flatEntries(groups).find((i) => i.id === 'settings')?.shortcut).toBeUndefined();
  });

  it('yields the project sections, with `?tab=` paths, when a project is open', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'extraction', pathname: '/projects/p1', search: ''});

    const items = flatEntries(groups);
    // Every section, Protocol as its five parts.
    expect(items).toHaveLength(sidebarItems.length + 4);
    expect(items.find((i) => i.id === 'extraction')?.path).toBe('/projects/p1?tab=extraction');
    expect(items.find((i) => i.id === 'extraction')?.active).toBe(true);
    expect(items.find((i) => i.id === 'articles')?.active).toBe(false);
    // Precondition: the workspace group is genuinely absent, not merely last.
    expect(groups.some((g) => g.title === workspaceSectionTitle)).toBe(false);
  });

  it('opens the Review group with Sources, without a shortcut', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'search', pathname: '/projects/p1', search: ''});

    expect(groups[1].items.map((i) => i.id)).toEqual(['search', 'articles', 'screening', 'extraction', 'quality', 'prisma']);
    expect(groups[1].items[0]).toMatchObject({label: 'Sources', path: '/projects/p1?tab=search', active: true});
    expect(flatEntries(groups).find((i) => i.id === 'search')?.shortcut).toBeUndefined();
    // What the breadcrumb reads.
    expect(tabIdToLabel.search).toBe('Sources');
  });

  it('keeps the project items on the G prefix, but for these', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'articles', pathname: '/projects/p1', search: ''});

    // `G P` opens Protocol, which is its first part, and `G F` its Search.
    expect(flatEntries(groups).filter((i) => i.shortcut === undefined).map((i) => i.id)).toEqual([
      'protocol-eligibility',
      'protocol-methods',
      'protocol-registration',
      'search',
    ]);
  });

  it('nests the five sections of the protocol under Planning & Protocol, open', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'articles', pathname: '/projects/p1', search: ''});

    expect(groups[0].items.map((i) => i.id)).toEqual(['overview', 'planning', 'settings']);
    const planning = groups[0].items[1];
    expect('children' in planning).toBe(true);
    if (!('children' in planning)) throw new Error('planning is not a group');
    expect(planning.label).toBe('Planning & Protocol');
    expect(planning.children.map((c) => [c.label, c.path, c.shortcut])).toEqual([
      ['Research question', '/projects/p1?tab=protocol&section=overview', 'P'],
      ['Eligibility', '/projects/p1?tab=protocol&section=eligibility', undefined],
      ['Search', '/projects/p1?tab=protocol&protocolTab=search', 'F'],
      ['Methods', '/projects/p1?tab=protocol&section=methods', undefined],
      ['Registration', '/projects/p1?tab=protocol&section=registration', undefined],
    ]);
  });

  it('marks the child, never the group, as active', () => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'protocol', pathname: '/projects/p1', search: ''});

    const planning = groups[0].items[1];
    if (!('children' in planning)) throw new Error('planning is not a group');
    expect(planning.children[0].active).toBe(true);
    expect('active' in planning).toBe(false);
    expect(flatEntries(groups).filter((i) => i.active).map((i) => i.id)).toEqual(['protocol-question']);
  });

  it.each([
    ['', 'protocol-question'],
    ['?tab=protocol', 'protocol-question'],
    ['?tab=protocol&section=methods', 'protocol-methods'],
    ['?tab=protocol&section=nonsense', 'protocol-question'],
    ['?tab=protocol&section=methods&protocolTab=board', 'protocol-question'],
    ['?tab=protocol&protocolTab=search', 'protocol-searches'],
  ])('with %s the one active entry is %s', (search, id) => {
    const groups = deriveSidebarNav({projectId: 'p1', activeTab: 'protocol', pathname: '/projects/p1', search});

    expect(flatEntries(groups).filter((i) => i.active).map((i) => i.id)).toEqual([id]);
  });

  it('the open page has the last word: its section is marked and says what is left', () => {
    const left = {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 7};
    const at = (activeTab: string) =>
      flatEntries(
        deriveSidebarNav({
          projectId: 'p1',
          activeTab,
          pathname: '/projects/p1',
          search: '?section=methods',
          outline: {active: 'searches', left},
        }),
      );
    expect(at('protocol').filter((i) => i.active).map((i) => i.id)).toEqual(['protocol-searches']);
    expect(at('protocol').filter((i) => i.left !== undefined).map((i) => i.left)).toEqual([0, 4, 1, 2, 7]);
    expect(at('articles').some((i) => i.left !== undefined)).toBe(false);
  });

  it('a leftover protocolTab marks nothing on another section', () => {
    const groups = deriveSidebarNav({
      projectId: 'p1',
      activeTab: 'articles',
      pathname: '/projects/p1',
      search: '?tab=articles&protocolTab=board',
    });

    expect(flatEntries(groups).filter((i) => i.active).map((i) => i.id)).toEqual(['articles']);
  });

  it('keeps every section routable: a part of the protocol is not a section of its own', () => {
    expect(sidebarItems.map((i) => i.id)).toEqual([
      'overview',
      'protocol',
      'settings',
      'search',
      'articles',
      'screening',
      'extraction',
      'quality',
      'prisma',
    ]);
  });
});
