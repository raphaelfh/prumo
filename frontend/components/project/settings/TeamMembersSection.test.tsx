/**
 * The Team page: who sees which control, what an invitation says before and after it is made, and
 * that a refused write is never told as done. Real English copy, the network through MSW.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, Route, Routes} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const {rpc} = vi.hoisted(() => ({rpc: vi.fn()}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {rpc, auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1', email: 'ana@example.com'}})}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [{id: 'p1', name: 'Statins in older adults'}]}),
  projectsListKey: (userId: string) => ['projects', 'list', {userId}],
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';

import {TooltipProvider} from '@/components/ui/tooltip';
import type {Invitation, ProjectMemberRow} from '@/services/projectTeamService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

import {TeamMembersSection} from './TeamMembersSection';

settleRequestsBetweenTests();

const INVITATIONS = '*/api/v1/projects/p1/invitations';
const MEMBERS = '*/api/v1/projects/p1/members';

const ana: ProjectMemberRow = {
  id: 'm1',
  user_id: 'u1',
  role: 'manager',
  user_email: 'ana@example.com',
  user_full_name: 'Ana',
  user_avatar_url: null,
};
const bo: ProjectMemberRow = {...ana, id: 'm2', user_id: 'u2', role: 'reviewer', user_email: 'bo@example.com', user_full_name: 'Bo'};

const waiting: Invitation = {
  id: 'i1',
  email: 'cleo@example.com',
  role: 'reviewer',
  status: 'waiting',
  expires_at: '2027-01-15T12:00:00Z',
};

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const refuse = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: 'From the server'}}, {status});

/** What the server holds; a write changes it, so the next read shows it. */
let members: ProjectMemberRow[];
let list: Invitation[];
const asked = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  members = [ana, bo];
  list = [];
  rpc.mockImplementation(async () => ({data: members, error: null}));
  server.use(
    http.get(INVITATIONS, () => {
      asked();
      return ok(list);
    }),
    http.post(INVITATIONS, async ({request}) => {
      const body = (await request.json()) as {email: string; role: Invitation['role']};
      const made = {...waiting, ...body, email: body.email.toLowerCase()};
      list = [...list.filter(({email}) => email !== made.email), made];
      return ok(made);
    }),
  );
});

afterEach(() => vi.unstubAllEnvs());

function renderTeam() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/projects/p1']}>
          <Routes>
            <Route path="/projects/p1" element={<TeamMembersSection projectId="p1" />} />
            <Route path="/" element={<p>Projects page</p>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const emailField = () => screen.findByRole('textbox', {name: 'Email'});
const create = () => screen.getByRole('button', {name: 'Create invitation'});

describe('a manager invites', () => {
  it('says before anything is typed that no account is needed and that prumo sends no email', async () => {
    renderTeam();
    expect(await emailField()).toHaveAccessibleDescription(
      'They do not need an account yet. prumo sends no email: you copy the invitation and send it yourself.',
    );
  });

  it('makes the text to send, with the project, the role, the address of the app and the email to use', async () => {
    vi.stubEnv('VITE_SITE_URL', 'https://prumo.example');
    const user = renderTeam();
    await user.type(await emailField(), ' Cleo@Example.com ');
    await user.click(create());

    const copy = await screen.findByRole('button', {name: 'Copy invitation'});
    expect(copy).toHaveFocus();
    expect(copy).toHaveAccessibleDescription(
      'The invitation for cleo@example.com is ready. prumo did not send it: copy this text and send it to them.',
    );
    await user.click(copy);
    const text = await navigator.clipboard.readText();
    expect(text).toContain('Project: Statins in older adults');
    expect(text).toContain('Your role: Reviewer (Screens articles, extracts data and assesses quality)');
    expect(text).toContain('1. Open https://prumo.example\n');
    expect(text).toContain('Sign in with cleo@example.com. No account yet? Create one with this same email.');
    expect(text).toContain('open until Jan 15, 2027');
    expect(await screen.findByRole('button', {name: 'Copied'})).toBeInTheDocument();
    expect(await emailField()).toHaveValue('');
  });

  it('a slow answer leaves what is typed for the next person, and the cursor in it', async () => {
    let answer = () => {};
    const slow = new Promise<void>((resolve) => { answer = resolve; });
    server.use(http.post(INVITATIONS, async () => {
      await slow;
      list = [waiting];
      return ok(waiting);
    }));
    const user = renderTeam();
    await user.type(await emailField(), 'cleo@example.com');
    await user.click(create());
    await user.clear(await emailField());
    await user.type(await emailField(), 'dora@example.com');
    answer();

    expect(await screen.findByRole('button', {name: 'Copy invitation'})).not.toHaveFocus();
    expect(await emailField()).toHaveValue('dora@example.com');
    expect(await emailField()).toHaveFocus();
  });

  it('says that somebody is in the project already, and keeps what was typed', async () => {
    server.use(http.post(INVITATIONS, () => refuse(409, 'ALREADY_MEMBER')));
    const user = renderTeam();
    await user.type(await emailField(), 'bo@example.com');
    await user.click(create());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The invitation for bo@example.com was not made. This person is already in the project.',
    );
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
    expect(await emailField()).toHaveValue('bo@example.com');
    expect(screen.queryByRole('button', {name: 'Copy invitation'})).toBeNull();
  });

  it('a failed one names its address and can be sent again, while the next one is typed', async () => {
    server.use(http.post(INVITATIONS, () => refuse(500, 'INTERNAL_ERROR'), {once: true}));
    const user = renderTeam();
    await user.type(await emailField(), 'cleo@example.com');
    await user.click(create());
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent(/^The invitation for cleo@example\.com was not made\.$/);

    await user.clear(await emailField());
    await user.type(await emailField(), 'dan@example.com');
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByText(/The invitation for cleo@example.com is ready/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await emailField()).toHaveValue('dan@example.com');
  });

  it('lists where each invitation stands, and offers to copy only one that still works', async () => {
    list = [
      waiting,
      {...waiting, id: 'i2', email: 'old@example.com', status: 'expired'},
      {...waiting, id: 'i3', email: 'no@example.com', status: 'declined'},
      {...waiting, id: 'i4', email: 'left@example.com', status: 'inviter_left'},
    ];
    renderTeam();
    const row = async (email: string) => within((await screen.findByText(email)).closest('li')!);

    expect((await row('cleo@example.com')).getByText('Reviewer · Waiting for an answer until Jan 15, 2027')).toBeVisible();
    expect((await row('cleo@example.com')).getByRole('button', {name: 'Copy invitation for cleo@example.com'})).toBeVisible();
    for (const [email, says] of [
      ['old@example.com', 'Reviewer · Expired'],
      ['no@example.com', 'Reviewer · Declined'],
      ['left@example.com', 'Reviewer · Not valid: the person who invited them is not a manager any more'],
    ]) {
      expect((await row(email)).getByText(says)).toBeVisible();
      expect((await row(email)).queryByRole('button', {name: /^Copy/})).toBeNull();
      expect((await row(email)).getByRole('button', {name: `Renew the invitation for ${email}`})).toBeVisible();
    }
  });

  it('renews with the same role, and shows the text again', async () => {
    list = [{...waiting, role: 'viewer', status: 'expired'}];
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Renew the invitation for cleo@example.com'}));

    const text = await screen.findByRole('textbox', {name: 'Text to send'});
    expect(text).toHaveDisplayValue(/Your role: Viewer/);
    expect(await screen.findByText('Viewer · Waiting for an answer until Jan 15, 2027')).toBeVisible();
  });

  it('takes an invitation back', async () => {
    list = [waiting];
    server.use(
      http.delete(`${INVITATIONS}/i1`, () => {
        list = [];
        return ok({id: 'i1'});
      }),
    );
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Remove the invitation for cleo@example.com'}));

    await waitFor(() => expect(screen.queryByText('cleo@example.com')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('The invitation for cleo@example.com does not work any more');
  });

  it('says that the invitations did not load, and still takes a new one', async () => {
    server.use(http.get(INVITATIONS, () => refuse(500, 'INTERNAL_ERROR')));
    renderTeam();
    expect(await screen.findByText('Could not load the invitations.')).toBeVisible();
    expect(await emailField()).toBeEnabled();
  });
});

describe('a manager changes the team', () => {
  it('removes after a question, and shows the new list', async () => {
    server.use(
      http.delete(`${MEMBERS}/m2`, () => {
        members = [ana];
        return ok({id: 'm2'});
      }),
    );
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Remove Bo'}));
    const question = await screen.findByRole('alertdialog', {name: 'Remove Bo from the project?'});
    expect(question).toHaveAccessibleDescription(/Their answers stay in it/);
    await user.click(within(question).getByRole('button', {name: 'Remove'}));

    await waitFor(() => expect(screen.queryByText('bo@example.com')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Bo is not in the project any more');
  });

  it.each([
    [403, 'FORBIDDEN', 'Only managers change the team. Nothing was changed.'],
    [404, 'NOT_FOUND', 'This person is not in the project any more.'],
    [409, 'LAST_MANAGER', 'A project must keep at least one manager'],
    [500, 'INTERNAL_ERROR', 'This did not work. Check the list, then try again.'],
  ])('a refused removal (%i) is never told as done', async (status, code, says) => {
    server.use(http.delete(`${MEMBERS}/m2`, () => refuse(status, code)));
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Remove Bo'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove'}));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(says));
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByText('bo@example.com')).toBeVisible();
  });

  it('changes a role', async () => {
    const sent = vi.fn();
    server.use(
      http.patch(`${MEMBERS}/m2`, async ({request}) => {
        sent(await request.json());
        members = [ana, {...bo, role: 'viewer'}];
        return ok({id: 'm2', role: 'viewer'});
      }),
    );
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Change the role of Bo'}));
    await user.click(screen.getByRole('combobox', {name: 'Role of Bo'}));
    await user.click(await screen.findByRole('option', {name: 'Viewer'}));
    await user.click(screen.getByRole('button', {name: 'Save the role of Bo'}));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Bo is now Viewer'));
    expect(sent).toHaveBeenCalledWith({role: 'viewer'});
  });

  it('the only manager cannot change their own role or leave, and reads why', async () => {
    renderTeam();
    expect(await screen.findByRole('button', {name: 'Change the role of Ana'})).toBeDisabled();
    expect(screen.queryByRole('button', {name: 'Remove Ana'})).toBeNull();
    const leave = screen.getByRole('button', {name: 'Leave project'});
    expect(leave).toBeDisabled();
    expect(leave).toHaveAccessibleDescription(
      'You are the only manager, so you cannot leave. Make another member a manager first.',
    );
  });

  it('one of two managers can do both', async () => {
    members = [ana, {...bo, role: 'manager'}];
    renderTeam();
    expect(await screen.findByRole('button', {name: 'Change the role of Ana'})).toBeEnabled();
    expect(screen.getByRole('button', {name: 'Leave project'})).toBeEnabled();
  });
});

describe('everybody else', () => {
  beforeEach(() => {
    members = [{...ana, role: 'reviewer'}, {...bo, role: 'manager'}];
  });

  it('reads the team and one line, with no control that would be refused', async () => {
    renderTeam();
    expect(await screen.findByText('Only managers change the team')).toBeVisible();
    expect(screen.getByText('bo@example.com')).toBeVisible();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Leave project']);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('leaves after a question, and lands on the projects', async () => {
    const left = vi.fn();
    server.use(
      http.delete(`${MEMBERS}/me`, () => {
        left();
        return ok({id: 'm1'});
      }),
    );
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Leave project'}));
    const question = await screen.findByRole('alertdialog', {name: 'Leave this project?'});
    expect(left).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', {name: 'Leave project'}));

    expect(await screen.findByText('Projects page')).toBeVisible();
    expect(toast.success).toHaveBeenCalledWith('You left the project');
  });

  it('a refused leave stays on the page and says so', async () => {
    server.use(http.delete(`${MEMBERS}/me`, () => refuse(409, 'LAST_MANAGER')));
    const user = renderTeam();
    await user.click(await screen.findByRole('button', {name: 'Leave project'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave project'}));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A project must keep at least one manager'));
    expect(screen.queryByText('Projects page')).toBeNull();
  });
});

it('a team that did not load is an error with a way on, not an empty list', async () => {
  rpc.mockResolvedValueOnce({data: null, error: {message: 'down'}});
  const user = renderTeam();
  expect(await screen.findByText('Could not load the team.')).toBeVisible();
  await user.click(screen.getByRole('button', {name: 'Try again'}));
  expect(await screen.findByText('bo@example.com')).toBeVisible();
});
