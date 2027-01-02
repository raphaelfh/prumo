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
  useUserProfile: () => ({user: {id: 'u1', name: 'Raphael', email: 'r@x.dev', avatar: '', initials: 'R'}}),
}));
const role = vi.hoisted(() => ({mine: 'manager'}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [{id: 'p1', project_members: [{user_id: 'u1', role: role.mine}]}]}),
}));

function UrlProbe() {
  const location = useLocation();
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>;
}

async function openMenu(onNavigate?: () => void) {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/projects/p1']}>
      <UserMenu onNavigate={onNavigate} />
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
    // Outside a project there is no team to invite to.
    expect(screen.queryByText('Invite a colleague')).toBeNull();
    expect(screen.queryByText('Help & support')).toBeNull();
    expect(screen.getByText('Sign out')).toBeInTheDocument();
  });

  it('takes a manager to the Team page of the project', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', {name: 'Invite a colleague'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1?tab=settings&section=team');
  });

  it('offers a reviewer nothing that the server would refuse', async () => {
    role.mine = 'reviewer';
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: 'Invite a colleague'})).toBeNull();
    role.mine = 'manager';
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

  it('opens the profile of the person in Settings', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', {name: 'Profile'}));
    expect(screen.getByTestId('url')).toHaveTextContent('/settings?tab=profile');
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

  it.each(['Back to projects', 'Settings', 'Cite or contribute'])(
    'tells the drawer it navigated from "%s"',
    async (item) => {
      const onNavigate = vi.fn();
      const user = await openMenu(onNavigate);

      await user.click(screen.getByRole('menuitem', {name: new RegExp(`^${item}`)}));

      expect(onNavigate).toHaveBeenCalledOnce();
    },
  );

  it('leaves the drawer open under the feedback form', async () => {
    const onNavigate = vi.fn();
    const user = await openMenu(onNavigate);

    await user.click(screen.getByRole('menuitem', {name: 'Report a problem or suggest an idea'}));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
