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

import { SectionViewSwitcher } from '@/components/navigation/SectionViewSwitcher';
import { createQueryWrapper } from '@/test/helpers/queryClientWrapper';
import { server } from '@/test/mocks/server';

/** What the duplicate status read answers, and how often it was asked. */
const status = { groups: 0, reads: 0, failing: false };

beforeEach(() => {
  Object.assign(status, { groups: 0, reads: 0, failing: false });
  server.use(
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

  it('renders nothing for a section without views', () => {
    roleMock.mockReturnValue({ isManager: false, role: null, loading: false });
    const { container } = renderWith('articles');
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
  it('lists Duplicates, Title/abstract, Full text, Calibration, Settings for a manager; Title/abstract is the default', () => {
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderWith('screening');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'tabDuplicates',
      'tabTitleAbstract',
      'tabFullText',
      'tabCalibration',
      'tabSettings',
    ]);
    expect(screen.getByRole('tab', { name: 'tabTitleAbstract' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'tabDuplicates' })).toHaveAttribute('aria-selected', 'false');
  });

  it('hides Duplicates for a member', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('screening');
    expect(screen.queryByRole('tab', { name: 'tabDuplicates' })).toBeNull();
  });

  it('counts the groups that wait on the Duplicates tab and in the menu', async () => {
    status.groups = 12;
    roleMock.mockReturnValue({ isManager: true, role: 'manager', loading: false });
    renderWith('screening');
    const tab = await screen.findByRole('tab', { name: 'tabDuplicates 12' });
    // The tabs of a touch bar have no room for it under 810: folded for the eye only.
    const folded = '[@media(pointer:coarse)]:@max-[50.625rem]/headerbar:sr-only';
    expect(within(tab).getByText('12')).toHaveClass(folded);
    expect(screen.getByRole('tab', { name: 'tabTitleAbstract' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'tabTitleAbstract' }));
    const item = await screen.findByRole('menuitem', { name: 'tabDuplicates 12' });
    expect(within(item).getByText('12')).not.toHaveClass(folded);
    // A flex row drops the space between the two, and a finger needs 44 px.
    expect(item).toHaveClass('gap-1.5', '[@media(pointer:coarse)]:min-h-11');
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

  it('hides Settings for a screening member', () => {
    roleMock.mockReturnValue({ isManager: false, role: 'reviewer', loading: false });
    renderWith('screening');
    expect(screen.getByRole('tab', { name: 'tabTitleAbstract' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'tabFullText' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'tabSettings' })).toBeNull();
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
