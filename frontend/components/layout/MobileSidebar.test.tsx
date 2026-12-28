/** The phone drawer says what is left as the sidebar does: registration in its own words. */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

import {useProtocolOutline} from '@/stores/protocolOutline';
import {MobileSidebar} from './MobileSidebar';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
// The footer's controls pull in auth and theme; the menu stands in for the one that navigates.
vi.mock('./UserMenu', () => ({
  UserMenu: ({onNavigate}: {onNavigate?: () => void}) => (
    <button type="button" onClick={onNavigate}>menu navigated</button>
  ),
}));
vi.mock('./ThemeToggle', () => ({ThemeToggle: () => null}));
vi.mock('@/components/feedback/FeedbackButton', () => ({FeedbackButton: () => null}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

describe('MobileSidebar', () => {
  it('lists Articles, not Sources, and closes after going there', async () => {
    const onOpenChange = vi.fn();
    render(
      <MemoryRouter initialEntries={['/projects/p1?tab=prisma']}>
        <MobileSidebar open onOpenChange={onOpenChange} projectId="p1" activeTab="prisma" />
        <LocationProbe />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', {name: /Sources/})).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'navArticles'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=articles');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes when the user menu navigates', async () => {
    const onOpenChange = vi.fn();
    render(
      <MemoryRouter>
        <MobileSidebar open onOpenChange={onOpenChange} projectId={null} activeTab="" />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', {name: 'menu navigated'}));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('counts registration apart from what is left of the protocol', () => {
    useProtocolOutline.setState({active: 'question', left: {question: 0, eligibility: 4, searches: 1, methods: 2, registration: 7}});
    onTestFinished(() => useProtocolOutline.setState({active: null, left: null}));
    render(
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <MobileSidebar open onOpenChange={() => undefined} projectId="p1" activeTab="protocol" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', {name: /^sectionRegistration,\s*toRegister/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /^sectionMethods,\s*outlineLeft/})).toBeInTheDocument();
  });
});
