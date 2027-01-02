import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) } },
}));
vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key }));

const roleMock = vi.fn();
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => roleMock(),
}));

import { HeaderActionsProvider, useSetHeaderBack } from '@/contexts/HeaderActionsContext';
import { SectionViewSwitcher } from '@/components/navigation/SectionViewSwitcher';
import { createQueryWrapper } from '@/test/helpers/queryClientWrapper';
import { server } from '@/test/mocks/server';

/** What the duplicate status read answers, and how often it was asked. */
const status = { groups: 0, reads: 0, failing: false };
/** How many records wait for the caller's own answer, or are to resolve, by phase. */
const waiting = { title_abstract: 0, full_text: 0, conflict: 0 };
const caller = { can_manage: false, can_review: true, can_arbitrate: false };

beforeEach(() => {
  Object.assign(status, { groups: 0, reads: 0, failing: false });
  Object.assign(waiting, { title_abstract: 0, full_text: 0, conflict: 0 });
  server.use(
    http.get('*/api/v1/projects/p1/screening/config', () =>
      HttpResponse.json({
        ok: true,
        data: {
          ...caller,
          title_abstract_decides: 'one_person',
          full_text_decides: 'one_person',
          ai: { title_abstract: { match: false, shows: 'after', checking: false, accepted: false } },
        },
      }),
    ),
    http.get('*/api/v1/projects/p1/screening/records', ({ request }) => {
      const phase = new URL(request.url).searchParams.get('phase') as 'title_abstract' | 'full_text';
      const rows = (many: number, status: string) =>
        Array.from({ length: many }, () => ({ status, held_as_duplicate: false, selected_elsewhere: false }));
      const conflicts = phase === 'title_abstract' ? waiting.conflict : 0;
      return HttpResponse.json({
        ok: true,
        data: { phase, rows: [...rows(waiting[phase], 'to_screen'), ...rows(conflicts, 'conflict')] },
      });
    }),
    http.get('*/api/v1/projects/p1/duplicates/check', () => {
      status.reads += 1;
      if (status.failing) return HttpResponse.json({ ok: false, error: { code: 'X', message: 'X' } }, { status: 500 });
      const check = { status: 'done', finished_at: '2026-10-01T10:00:00Z', records: 8, outdated: false };
      return HttpResponse.json({ ok: true, data: { check, groups: status.groups, removed: 0 } });
    }),
  );
});

function renderAt(path: string, children: ReactNode = <SectionViewSwitcher />) {
  const { wrapper } = createQueryWrapper();
  return render(<MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>, { wrapper });
}

const renderWith = (activeTab: string) => renderAt(`/projects/p1?tab=${activeTab}`);

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

describe('SectionViewSwitcher', () => {
  it('keeps ?scope= when the Extraction view changes', async () => {
    roleMock.mockReturnValue({ isManager: false, role: 'extractor', loading: false });
    renderAt(
      '/projects/p1?tab=extraction&scope=all',
      <>
        <SectionViewSwitcher />
        <Search />
      </>,
    );
    await userEvent.click(screen.getByRole('tab', { name: 'tabDashboard' }));
    expect(screen.getByTestId('search').textContent).toContain('scope=all');
    expect(screen.getByTestId('search').textContent).toContain('extractionTab=dashboard');
  });

  it('one tab is in the tab order; the arrows, Home and End move the focus, and Enter opens the view', async () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('extraction');
    const tab = (name: string) => screen.getByRole('tab', { name });
    const [first, second, last] = ['tabWorklist', 'tabDashboard', 'tabAnalysis'];
    const inOrder = () => screen.getAllByRole('tab').filter((one) => one.tabIndex === 0).map((one) => one.textContent);
    expect(inOrder()).toEqual([first]);
    await userEvent.tab();
    expect(tab(first)).toHaveFocus();
    for (const [key, name] of [['ArrowRight', second], ['End', last], ['ArrowRight', first], ['ArrowLeft', last], ['Home', first], ['ArrowRight', second]]) {
      await userEvent.keyboard(`{${key}}`);
      expect(tab(name)).toHaveFocus();
    }
    // Moving the focus opens nothing: leaving a view may ask about what was typed in it.
    expect(tab(first)).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    expect(tab(second)).toHaveAttribute('aria-selected', 'true');
    expect(tab(second)).toHaveFocus();
    expect(inOrder()).toEqual([second]);
  });

  it('renders nothing for a section without views', () => {
    roleMock.mockReturnValue({ isManager: false, role: null, loading: false });
    const { container } = renderWith('overview');
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing on Protocol: its board is a choice in the page', () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    const { container } = renderWith('protocol');
    expect(container).toBeEmptyDOMElement();
  });

  it('renders Worklist/Dashboard/Analysis for non-managers (no Configuration)', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'extractor', loading: false });
    renderWith('extraction');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'tabWorklist',
      'tabDashboard',
      'tabAnalysis',
    ]);
    expect(screen.queryByRole('tab', { name: 'tabConfiguration' })).toBeNull();
  });

  it('shows Configuration for managers', () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderWith('extraction');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'tabWorklist',
      'tabDashboard',
      'tabAnalysis',
      'tabConfiguration',
    ]);
  });

  it('preserves the QA data-testid', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('quality');
    expect(screen.getByTestId('hitl-quality_assessment-tab-assessment')).toBeInTheDocument();
  });

  it('renders both a tablist and a collapsed dropdown trigger', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('quality');
    // Segmented control (visible at comfortable widths and up).
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    // Collapsed dropdown trigger (visible at compact widths) showing the
    // active view label. Both render in the DOM at once; only one is visible
    // per container width (the hidden one is `display:none`).
    expect(screen.getByRole('button', { name: /assessment/i })).toBeInTheDocument();
  });

  it('Screening: four views in fixed order; a reviewer has no Duplicates', () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    const { unmount } = renderWith('screening');
    const names = () => screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(names()).toEqual(['tabDuplicates', 'tabTitleAbstract', 'tabFullText', 'tabSecondLook']);
    unmount();
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('screening');
    expect(names()).toEqual(['tabTitleAbstract', 'tabFullText', 'tabSecondLook']);
  });

  it.each(['&screeningTab=title_abstract', '&screeningTab=all_records', '&screeningTab=calibration', '&screeningTab=all_records&article=a1', '&screeningTab=settings'])(
    "Title & abstract is active on '%s', also as the name of the phone's menu",
    (query) => {
      roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
      renderAt(`/projects/p1?tab=screening${query}`);
      expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('tabTitleAbstract');
      expect(screen.getByRole('button')).toHaveAccessibleName('tabTitleAbstract');
    },
  );

  it('for a manager no tab is active until it is known where Screening opens; the first takes the keyboard', () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderAt('/projects/p1?tab=screening');
    expect(screen.queryByRole('tab', { selected: true })).toBeNull();
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(screen.getByRole('button')).toHaveAccessibleName('navScreening');
  });

  it('for anybody else it is Title & abstract at once', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderAt('/projects/p1?tab=screening');
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('tabTitleAbstract');
  });

  it('its tabs wait for the role, so that none moves', () => {
    roleMock.mockReturnValue({ isManager: false, role: null, loading: true });
    renderAt('/projects/p1?tab=screening');
    expect(screen.getByRole('tablist', { hidden: true }).parentElement).toHaveClass('invisible');
  });

  it('a record opened from To resolve keeps To resolve active', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderAt('/projects/p1?tab=screening&screeningTab=second_look&article=a1');
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('tabSecondLook');
  });

  it("the header switch leaves no parameter of the place before, and keeps the page's other parameters", async () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderAt(
      '/projects/p1?tab=screening&screeningTab=title_abstract&article=a1&status=all&read=1&list=1&pdf=missing&phase=full_text&x=1',
      <>
        <SectionViewSwitcher />
        <Search />
      </>,
    );
    await userEvent.click(screen.getByRole('tab', { name: 'tabFullText' }));
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=screening&screeningTab=full_text&x=1');
  });

  it('counts what waits in each view, on the tabs, in the menu and on its button', async () => {
    status.groups = 12;
    Object.assign(waiting, { title_abstract: 1976, full_text: 3, conflict: 2 });
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderAt('/projects/p1?tab=screening&screeningTab=title_abstract');
    await waitFor(() =>
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
        'tabDuplicates 12',
        'tabTitleAbstract 1,976',
        'tabFullText 3',
        'tabSecondLook 2',
      ]),
    );
    const button = screen.getByRole('button', { name: 'tabTitleAbstract 1,976' });
    // The name is never cut before the count: under 370 the count is only read out.
    expect(within(button).getByText('1,976')).toHaveClass('@max-[23.125rem]/headerbar:sr-only');
    await userEvent.click(button);
    const item = await screen.findByRole('menuitem', { name: 'tabDuplicates 12' });
    expect(within(item).getByText('12').className).not.toContain('sr-only');
    // A flex row drops the space between the two, and a finger needs 44 px.
    expect(item).toHaveClass('gap-1.5', '[@media(pointer:coarse)]:min-h-11');
  });

  it('beside a way back the button reads its count out sooner', async () => {
    Object.assign(waiting, { title_abstract: 1976 });
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    const back = { label: 'Title & abstract', onBack: vi.fn() };
    const Page = () => {
      useSetHeaderBack(back);
      return <SectionViewSwitcher />;
    };
    renderAt('/projects/p1?tab=screening', <HeaderActionsProvider><Page /></HeaderActionsProvider>);
    const button = await screen.findByRole('button', { name: 'tabTitleAbstract 1,976' });
    expect(within(button).getByText('1,976')).toHaveClass('@max-[27rem]/headerbar:sr-only');
    // Up to 384 on touch the long name is only read out and a short one stands in its place, never a cut one.
    const narrow = (then: string) => `[@media(pointer:coarse)]:@max-[24.0625rem]/headerbar:${then}`;
    expect(within(button).getByText('tabTitleAbstract')).toHaveClass(narrow('sr-only'));
    const short = within(button).getByText('tabTitleAbstractShort');
    expect(short).toHaveClass('hidden', narrow('inline'));
    expect(short).toHaveAttribute('aria-hidden', 'true');
  });

  it.each([false, true])('shows no count at zero or when it cannot be read (failing: %s)', async (failing) => {
    status.failing = failing;
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderWith('screening');
    await waitFor(() => expect(status.reads).toBe(1));
    expect(screen.getByRole('tab', { name: 'tabDuplicates' })).toHaveTextContent(/^tabDuplicates$/);
  });

  it.each([
    ['a member in Screening', 'screening', false],
    ['a manager elsewhere', 'extraction', true],
  ])('reads no count for %s', async (_name, section, isManager) => {
    roleMock.mockReturnValue({ isManager, role: isManager ? 'manager' : 'reviewer', loading: false });
    renderWith(section);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(status.reads).toBe(0);
  });

  it('labels the screening views "Screening views"', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('screening');
    expect(screen.getByRole('tablist', { name: 'viewsScreeningAria' })).toBeInTheDocument();
  });

  /** From 600 with a mouse, from 740 on touch. */
  const mouse600 = (then: string) => `not-[@media(pointer:coarse)]:@[37.5rem]/headerbar:${then}`;
  const from740 = (then: string) => `@[46.25rem]/headerbar:${then}`;
  const controls = () => {
    const tabs = screen.getByRole('tablist');
    const trigger = screen.getByRole('button');
    return { tabs, trigger, menu: trigger.parentElement!, wrapper: tabs.parentElement! };
  };

  it.each(['extraction', 'quality', 'prisma'])('%s: tabs from 600, from 740 on touch, one menu under that', (section) => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderWith(section);
    const { tabs, menu, wrapper } = controls();
    expect(tabs).toHaveClass('hidden', mouse600('flex'), from740('flex'));
    expect(menu).toHaveClass(mouse600('hidden'), from740('hidden'));
    // The menu may be cut; the tabs may not.
    expect(wrapper).toHaveClass('min-w-0', mouse600('shrink-0'), from740('shrink-0'));
  });

  it.each([true, false])('Screening: tabs from 740 for everyone (manager: %s)', (isManager) => {
    roleMock.mockReturnValue({ isManager, role: isManager ? 'manager' : 'reviewer', loading: false });
    renderWith('screening');
    const { tabs, menu, wrapper } = controls();
    for (const [node, then] of [[tabs, 'flex'], [menu, 'hidden'], [wrapper, 'shrink-0']] as const) {
      expect(node).toHaveClass(from740(then));
      expect(node).not.toHaveClass(mouse600(then));
    }
  });

  it('the menu button gives way and cuts its label', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('quality');
    const { trigger, menu } = controls();
    expect(menu).toHaveClass('min-w-0');
    expect(trigger).toHaveClass('min-w-0', 'max-w-full');
    expect(trigger.querySelector('span')).toHaveClass('truncate');
    expect(trigger).toHaveAccessibleName('tabAssessment');
  });
});
