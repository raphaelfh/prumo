/**
 * `/settings` inside the shell.
 *
 * Spec §1's defect was that this page carried its own title and back arrow —
 * "a third navigation model". The breadcrumb names the page now and the
 * sidebar is the way back, so the page must offer neither; that absence is
 * asserted positively (no second description bar above the tabs, and no
 * buttons at all beside the tabs) rather than by hoping a string is missing.
 */
import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Link, MemoryRouter, useLocation} from 'react-router';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('@/components/user/ProfileSection', () => ({ProfileSection: () => <div>profile section</div>}));
vi.mock('@/components/user/SecuritySection', () => ({SecuritySection: () => <div>security section</div>}));
vi.mock('@/components/user/IntegrationsSection', () => ({IntegrationsSection: () => <div>integrations section</div>}));
vi.mock('@/components/user/AboutSection', () => ({AboutSection: () => <div>about section</div>}));

import UserSettings from '@/pages/UserSettings';

function UrlProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

function renderSettings(path = '/settings') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <UserSettings />
      <UrlProbe />
    </MemoryRouter>,
  );
}

describe('UserSettings', () => {
  it('opens on Profile and marks it selected', () => {
    renderSettings();

    expect(screen.getByRole('tab', {name: 'tabProfile'})).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', {name: 'tabSecurity'})).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('profile section')).toBeInTheDocument();
  });

  it('names its tablist for assistive tech', () => {
    renderSettings();

    expect(screen.getByRole('tablist', {name: 'settingsAriaSections'})).toBeInTheDocument();
  });

  it('honours a deep link to a tab', () => {
    renderSettings('/settings?tab=integrations');

    expect(screen.getByRole('tab', {name: 'tabIntegrations'})).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('integrations section')).toBeInTheDocument();
  });

  it('has four sections', () => {
    renderSettings();

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'tabProfile',
      'tabSecurity',
      'tabIntegrations',
      'tabAbout',
    ]);
  });

  it('opens About from ?tab=about', () => {
    renderSettings('/settings?tab=about');

    expect(screen.getByRole('tab', {name: 'tabAbout'})).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('about section')).toBeInTheDocument();
  });

  it('moves to About when the address changes while the page is open', async () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <UserSettings />
        <Link to="/settings?tab=about">go</Link>
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('link', {name: 'go'}));

    expect(screen.getByText('about section')).toBeInTheDocument();
  });

  it('falls back to Profile for an unknown tab', () => {
    renderSettings('/settings?tab=bogus');

    expect(screen.getByRole('tab', {name: 'tabProfile'})).toHaveAttribute('aria-selected', 'true');
  });

  it('switching a tab swaps the panel and writes ?tab=', async () => {
    renderSettings();

    await userEvent.click(screen.getByRole('tab', {name: 'tabSecurity'}));

    expect(screen.getByText('security section')).toBeInTheDocument();
    expect(screen.queryByText('profile section')).toBeNull();
    expect(screen.getByTestId('url')).toHaveTextContent('/settings?tab=security');
  });

  it('has no description bar above the tabs; the description is the first line of the body', () => {
    const {container} = renderSettings();

    // The tab strip is the first thing in the page: no bar sits above it.
    expect(container.firstElementChild!.firstElementChild).toContainElement(screen.getByRole('tablist'));
    expect(screen.getByRole('main')).toHaveTextContent('profile section');
  });

  it('offers no back control — the sidebar is the way back', () => {
    renderSettings();

    // The tabs are role="tab", so a surviving back arrow would be the
    // only role="button" on the page.
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('does not clone the shell sidebar panel skin on its rail', () => {
    renderSettings();

    const rail = screen.getByRole('tablist', {name: 'settingsAriaSections'});
    // This rail is page sub-navigation, not a second sidebar (see file
    // header). A panel background or panel border here recreates the
    // "two same-skinned panes" violation the fold-in was meant to remove.
    expect(rail.className).not.toContain('bg-[#fafafa]');
    expect(rail.className).not.toContain('dark:bg-[#0c0c0c]');
    expect(rail.className).not.toMatch(/(?:^|\s)border-r(?:\s|$)/);
  });

  it('owns a p-2 gutter and leaves the content width to SettingsPage', () => {
    renderSettings();

    const main = screen.getByRole('main');
    const body = main.firstElementChild!;
    expect(body).toHaveClass('p-2');
    expect(body.className).not.toMatch(/(?:^|\s)(?:px-4|py-3|lg:px-6)(?:\s|$)/);
    expect(main.querySelector('.max-w-3xl')).toBeNull();
    expect(body).toHaveTextContent('profile section');
  });
});
