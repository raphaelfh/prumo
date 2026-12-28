import {describe, it, expect, vi} from 'vitest';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {UserMenu} from './UserMenu';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, signOut: vi.fn().mockResolvedValue(undefined)}),
}));
vi.mock('@/hooks/useFeedback', () => ({
  useFeedback: () => ({submitFeedback: vi.fn(), submitting: false, error: null}),
}));
vi.mock('@/hooks/useNavigation', () => ({
  useUserProfile: () => ({user: {name: 'Raphael', email: 'r@x.dev', avatar: '', initials: 'R'}}),
}));

function UrlProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

async function openMenu() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/projects/p1']}>
      <UserMenu />
      <UrlProbe />
    </MemoryRouter>,
  );
  await user.click(screen.getByRole('button', {name: /Raphael/i}));
  return user;
}

describe('UserMenu', () => {
  it('renders user name and opens menu with Profile/Settings/Sign out', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <UserMenu />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', {name: /Raphael/i}));
    expect(screen.getByText('Back to projects')).toBeInTheDocument();
    expect(screen.getByText('Profile')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Invite members')).toBeInTheDocument();
    expect(screen.queryByText('Help & support')).toBeNull();
    expect(screen.getByText('Sign out')).toBeInTheDocument();
  });

  it('opens the feedback form on "bug" and gives focus back when it closes', async () => {
    const user = await openMenu();

    await user.click(screen.getByRole('menuitem', {name: 'Report a problem or suggest an idea'}));

    expect(screen.queryByRole('menu')).toBeNull();
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('[role="radio"][value="bug"]')).toBeChecked();

    await user.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', {name: /Raphael/i})).toHaveFocus());
  });

  it('goes to the About section to cite or contribute', async () => {
    const user = await openMenu();

    await user.click(screen.getByRole('menuitem', {name: 'Cite or contribute'}));

    expect(screen.getByTestId('url')).toHaveTextContent('/settings?tab=about');
  });

  it('links to the repository in a new tab, sending no id', async () => {
    await openMenu();

    const link = screen.getByRole('menuitem', {name: /Open source on GitHub.*opens in a new tab/});
    expect(link).toHaveAttribute('href', 'https://github.com/raphaelfh/prumo');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
