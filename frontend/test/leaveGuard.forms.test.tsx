/**
 * The forms that hold typed text outside Articles and the protocol, each behind the real guard, the real
 * question and the links out of a page: what was typed is never dropped without a question, and *Save
 * and leave* is there where the page can save by itself.
 */
import {useState, type ReactNode} from 'react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, type InitialEntry} from 'react-router';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const row = vi.hoisted(() => ({id: 'p1', name: 'Old name', description: null as string | null}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test'}}}))},
    from: () => ({select: () => ({eq: () => ({single: async () => ({data: {...row}, error: null})})})}),
  },
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({isManager: true, role: 'manager', loading: false}),
}));
vi.mock('@/services/profileService', () => ({fetchProfile: vi.fn(), saveProfile: vi.fn()}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {TemplateInstructionControl} from '@/components/extraction/TemplateInstructionControl';
import {GuardedLink} from '@/components/layout/GuardedLink';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {ProjectSettings} from '@/components/project/ProjectSettings';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderBack} from '@/contexts/HeaderActionsContext';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import UserSettings from '@/pages/UserSettings';
import {fetchProfile, saveProfile} from '@/services/profileService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {server} from '@/test/mocks/server';

const Where = () => {
  const {pathname, search} = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const where = () => screen.getByTestId('where').textContent;

function mount(page: ReactNode, path: InitialEntry) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <HeaderActionsProvider>
            {page}
            <GuardedLink to="/projects/p1?tab=overview">leave</GuardedLink>
            <LeaveGuardDialog />
            <Where />
          </HeaderActionsProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const leave = () => userEvent.click(screen.getByRole('link', {name: 'leave'}));
const question = () => screen.queryByRole('alertdialog');
const left = () => waitFor(() => expect(where()).toBe('/projects/p1?tab=overview'));
const reloadAsks = () => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => {
  vi.clearAllMocks();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  Object.assign(row, {name: 'Old name', description: null});
});

describe('Configuration: the name and the description of the project', () => {
  const open = async () => {
    mount(<ProjectSettings projectId="p1" />, '/projects/p1?tab=settings');
    fireEvent.change(await screen.findByLabelText(/^Description/), {target: {value: 'Typed'}});
  };
  const answer = (status: number, body: object) =>
    server.use(
      http.patch('*/api/v1/projects/p1/details', async ({request}) => {
        if (status === 200) Object.assign(row, ((await request.json()) as {fields: object}).fields);
        return HttpResponse.json(body, {status});
      }),
    );

  it('asks on the way out and before a reload, and another section of it keeps the text', async () => {
    await open();
    expect(reloadAsks()).toBe(true);
    await press('Team');
    expect(question()).toBeNull();
    await leave();
    expect(question()).toBeInTheDocument();
    await press('Keep editing');
    expect(where()).toContain('tab=settings');
  });

  it('Save and leave saves, then goes', async () => {
    await open();
    answer(200, {ok: true, data: {}});
    await leave();
    await press('Save and leave');
    await left();
    expect(row.description).toBe('Typed');
    expect(question()).toBeNull();
  });

  it('a value somebody else changed: the person stays, at the question about it', async () => {
    await open();
    answer(409, {ok: false, error: {code: 'STALE_VALUE', message: 'stale', details: {current: {description: 'Theirs'}}}});
    await leave();
    await press('Save and leave');
    await waitFor(() => expect(screen.getByRole('button', {name: 'Load latest'})).toHaveFocus());
    expect(screen.getByLabelText(/^Description/)).toHaveValue('Typed');
    expect(where()).toContain('tab=settings');
    await leave();
    expect(await screen.findByRole('button', {name: 'Leave without saving'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Save and leave'})).toBeNull();
  });

  it('text typed and taken back asks nothing', async () => {
    mount(<ProjectSettings projectId="p1" />, '/projects/p1?tab=settings');
    const name = await screen.findByLabelText(/^Project name/);
    fireEvent.change(name, {target: {value: 'Other'}});
    fireEvent.change(name, {target: {value: 'Old name'}});
    await leave();
    await left();
  });
});

describe('The form for the data: the AI instruction', () => {
  const CONFIG = '/projects/p1?tab=extraction&extractionTab=configuration';
  function Instruction() {
    const [draft, setDraft] = useState<string | null>('Typed');
    return <TemplateInstructionControl projectId="p1" templateId="t1" draft={draft} onDraftChange={setDraft} onActivate={() => undefined} />;
  }
  const put = (status: number, body: object, seen: unknown[] = []) =>
    server.use(
      http.get('*/llm-instruction', () =>
        HttpResponse.json({ok: true, data: {project_template_id: 't1', llm_template_instruction: 'Old', default_instruction: null}}),
      ),
      http.put('*/llm-instruction', async ({request}) => {
        seen.push(await request.json());
        return HttpResponse.json(body, {status});
      }),
    );

  it('an instruction is saved on the way out, with its editor folded away', async () => {
    const seen: unknown[] = [];
    put(200, {ok: true, data: {project_template_id: 't1', llm_template_instruction: 'Typed'}}, seen);
    mount(<Instruction />, CONFIG);
    await screen.findByRole('button', {name: /instruction/i});
    await leave();
    await press('Save and leave');
    await left();
    expect(JSON.stringify(seen)).toContain('Typed');
  });

  it('a refused instruction says why, and the person stays with it', async () => {
    put(409, {ok: false, error: {code: 'DRAFT_LOCK_HELD', message: 'Draft lock held', details: {holder_name: 'Ana'}}});
    mount(<Instruction />, CONFIG);
    await screen.findByRole('button', {name: /instruction/i});
    await leave();
    await press('Save and leave');
    await waitFor(() => expect(question()).toBeNull());
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Ana is editing this form/));
    expect(where()).toBe(CONFIG);
  });
});

describe('The profile', () => {
  beforeEach(() => {
    vi.mocked(fetchProfile).mockResolvedValue({ok: true, data: {fullName: 'Ada', email: 'a@example.org', avatarUrl: ''}});
    vi.mocked(saveProfile).mockResolvedValue({ok: true, data: undefined} as Awaited<ReturnType<typeof saveProfile>>);
  });

  it('another tab of the settings asks, and Save and leave saves the name', async () => {
    mount(<UserSettings />, '/settings');
    await userEvent.type(await screen.findByDisplayValue('Ada'), ' Lovelace');
    await userEvent.click(screen.getByRole('tab', {name: 'About'}));
    await press('Save and leave');
    await waitFor(() => expect(where()).toBe('/settings?tab=about'));
    expect(saveProfile).toHaveBeenCalledWith(expect.objectContaining({fullName: 'Ada Lovelace'}));
  });

  it('a name that is missing: the person stays at the field, and nothing is sent', async () => {
    mount(<UserSettings />, '/settings');
    const name = await screen.findByDisplayValue('Ada');
    await userEvent.clear(name);
    await leave();
    await press('Save and leave');
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toBeInvalid();
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it('the way back to the work asks too, and leads there once the name is saved', async () => {
    const Back = () => <button onClick={useHeaderBack()?.onBack}>back</button>;
    mount(
      <>
        <UserSettings />
        <Back />
      </>,
      {pathname: '/settings', state: {returnTo: '/projects/p1/extraction/a1'}},
    );
    await userEvent.type(await screen.findByDisplayValue('Ada'), ' L');
    await press('back');
    await press('Save and leave');
    await waitFor(() => expect(where()).toBe('/projects/p1/extraction/a1'));
    expect(saveProfile).toHaveBeenCalled();
  });

  it('what is typed while the name is saved stays, and is asked about', async () => {
    let end = () => undefined as void;
    vi.mocked(saveProfile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          end = () => resolve({ok: true, data: undefined} as Awaited<ReturnType<typeof saveProfile>>);
        }),
    );
    mount(<UserSettings />, '/settings');
    const name = await screen.findByDisplayValue('Ada');
    await userEvent.type(name, ' L');
    await press('Save changes');
    await userEvent.type(name, 'ovelace');
    end();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(name).toHaveValue('Ada Lovelace');
    await leave();
    expect(question()).toBeInTheDocument();
    await press('Save and leave');
    await left();
    expect(saveProfile).toHaveBeenLastCalledWith(expect.objectContaining({fullName: 'Ada Lovelace'}));
  });

  it('a saved name asks nothing', async () => {
    mount(<UserSettings />, '/settings');
    await userEvent.type(await screen.findByDisplayValue('Ada'), ' L');
    await press('Save changes');
    await waitFor(() => expect(saveProfile).toHaveBeenCalled());
    await waitFor(() => expect(reloadAsks()).toBe(false));
    await leave();
    await left();
  });
});

describe('Links and views', () => {
  const Dirty = () => {
    useLeaveGuard(true, () => false);
    return null;
  };

  it('a link asks; opened in a new tab it leaves nothing, and does not', async () => {
    mount(<Dirty />, '/projects/p1');
    // jsdom does not navigate: what counts is that nobody took the click from the browser.
    expect(fireEvent.click(screen.getByRole('link', {name: 'leave'}), {ctrlKey: true})).toBe(true);
    expect(question()).toBeNull();
    await leave();
    expect(where()).toBe('/projects/p1');
    await press('Leave without saving');
    await left();
  });

  it('another view of the section asks; the one that is open does not', async () => {
    mount(
      <>
        <Dirty />
        <SectionViewSwitcher />
      </>,
      '/projects/p1?tab=extraction&extractionTab=configuration',
    );
    await userEvent.click(await screen.findByRole('tab', {name: 'Configuration'}));
    expect(question()).toBeNull();
    await userEvent.click(screen.getByRole('tab', {name: 'Dashboard'}));
    expect(question()).toBeInTheDocument();
  });
});
