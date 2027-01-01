/** The Projects page of somebody who is invited, or waits to be: what it says and what each answer does. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

let projects: ProjectListItem[] = [];
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u9', email: 'cleo@example.com'}})}));
vi.mock('@/hooks/useArchiveProject', () => ({useArchiveProject: () => ({mutate: vi.fn()})}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: projects, isLoading: false, isError: false, refetch: vi.fn()}),
  projectsListKey: (userId: string) => ['projects', 'list', {userId}],
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';
import type {ProjectListItem} from '@/types/project';

import Dashboard from '@/pages/Dashboard';
import type {MyInvitation} from '@/services/projectTeamService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const invitation: MyInvitation = {
  id: 'i1',
  project_name: 'Statins in older adults',
  role: 'reviewer',
  invited_by_name: 'Ana Lima',
  invited_by_email: 'ana@example.com',
  expires_at: '2027-01-15T12:00:00Z',
};
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const closed = () =>
  HttpResponse.json({ok: false, error: {code: 'INVITATION_CLOSED', message: 'closed'}}, {status: 409});

const JOINED = {
  id: 'p7',
  name: 'Statins, the project',
  description: null,
  review_title: null,
  is_active: true,
  project_members: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as ProjectListItem;

let mine: MyInvitation[];

beforeEach(() => {
  vi.clearAllMocks();
  mine = [invitation];
  projects = [];
  server.use(http.get('*/api/v1/invitations', () => ok(mine)));
});

function Where() {
  const {pathname, search} = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function renderHub() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Where />
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const HINT = /Invited to a review\? Give your manager the email you signed up with:/;
const acceptButton = () => screen.findByRole('button', {name: 'Accept the invitation to Statins in older adults'});
const declineButton = () => screen.findByRole('button', {name: 'Decline the invitation to Statins in older adults'});

describe('somebody invited, with no project of their own', () => {
  it('reads the project, who invites and what the role does, before any answer', async () => {
    renderHub();
    const region = within(await screen.findByRole('region', {name: 'You are invited'}));
    expect(region.getByText('Statins in older adults')).toBeVisible();
    expect(
      region.getByText(
        'Ana Lima (ana@example.com) invites you as Reviewer: screens articles, extracts data and assesses quality.',
      ),
    ).toBeVisible();
    // They have their invitation: nothing tells them how to get one.
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('Accept opens the project', async () => {
    server.use(http.post('*/api/v1/invitations/i1/accept', () => ok({project_id: 'p7'})));
    const user = renderHub();
    await user.click(await acceptButton());

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/p7?tab=overview'));
    expect(toast.success).toHaveBeenCalledWith('You are now in Statins in older adults');
  });

  it('an invitation that ended meanwhile says what to do, and goes away', async () => {
    server.use(
      http.post('*/api/v1/invitations/i1/accept', () => {
        mine = [];
        return closed();
      }),
    );
    const user = renderHub();
    await user.click(await acceptButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This invitation does not work any more. Ask a manager of the project for a new one.',
      ),
    );
    await waitFor(() => expect(screen.queryByRole('region', {name: 'You are invited'})).toBeNull());
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
  });

  it('a lost answer: asked again, and the person is in', async () => {
    const answers = [HttpResponse.error(), ok({project_id: 'p7'})];
    server.use(http.post('*/api/v1/invitations/i1/accept', () => answers.shift()));
    const user = renderHub();
    await user.click(await acceptButton());

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/projects/p7?tab=overview'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('no answer at all: says so, and reads the list and the projects again', async () => {
    server.use(
      http.post('*/api/v1/invitations/i1/accept', () => {
        mine = [];
        projects = [JOINED];
        return HttpResponse.error();
      }),
    );
    const user = renderHub();
    await user.click(await acceptButton());

    expect(await screen.findByText(JOINED.name)).toBeVisible();
    expect(screen.queryByRole('region', {name: 'You are invited'})).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('connection'));
  });

  it('Decline asks first, and then the card goes', async () => {
    const declined = vi.fn();
    server.use(
      http.post('*/api/v1/invitations/i1/decline', () => {
        declined();
        mine = [];
        return ok({id: 'i1'});
      }),
    );
    const user = renderHub();
    await user.click(await declineButton());
    const question = await screen.findByRole('alertdialog');
    expect(question).toHaveAccessibleDescription(/They can invite you again/);
    expect(declined).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', {name: 'Decline'}));

    await waitFor(() => expect(screen.queryByRole('region', {name: 'You are invited'})).toBeNull());
    expect(declined).toHaveBeenCalledOnce();
  });
});

describe('somebody who waits', () => {
  it('reads which email to give the manager', async () => {
    mine = [];
    renderHub();
    const hint = await screen.findByText(HINT);
    expect(hint).toHaveTextContent('cleo@example.com');
  });

  it('is told when prumo could not check, and can ask again', async () => {
    server.use(http.get('*/api/v1/invitations', () => HttpResponse.json({ok: false}, {status: 500}), {once: true}));
    const user = renderHub();
    expect(await screen.findByText('Could not check whether somebody invited you.')).toBeVisible();
    expect(screen.queryByText(HINT)).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await acceptButton()).toBeVisible();
  });
});

describe('somebody with projects, signed in with another email than the invited one', () => {
  const OTHER = 'Invited to a review that is not here? You are signed in as cleo@example.com. Sign in with the email the invitation names.';
  beforeEach(() => {
    projects = [{...JOINED, id: 'p1', name: 'Mine'}];
  });

  it('reads under the list which email they use', async () => {
    mine = [];
    renderHub();
    expect(await screen.findByText(OTHER)).toBeVisible();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('reads the same with an invitation above, so the line tells nothing about invitations', async () => {
    renderHub();
    expect(await acceptButton()).toBeVisible();
    expect(screen.getByText(OTHER)).toBeVisible();
  });
});
