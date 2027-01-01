/**
 * The forms that hold typed text outside Articles and the protocol, each behind the real guard, the real
 * question and the links out of a page: what was typed is never dropped without a question, and *Save
 * and leave* is there where the page can save by itself.
 */
import {useState, type ReactNode} from 'react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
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

import {GhostRow} from '@/components/extraction/template-config/TemplateGridGhostRow';
import {TemplateInstructionControl} from '@/components/extraction/TemplateInstructionControl';
import {GuardedLink} from '@/components/layout/GuardedLink';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {ProjectSettings} from '@/components/project/ProjectSettings';
import {AiAgentsPolicyGroup} from '@/components/project/settings/AiAgentsPolicyGroup';
import {Invitations} from '@/components/project/settings/team/Invitations';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderBack} from '@/contexts/HeaderActionsContext';
import {useGuardedAction, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {consensus} from '@/lib/copy/consensus';
import {layout} from '@/lib/copy/layout';
import {llmConnections} from '@/lib/copy/llmConnections';
import {createAnswerQueue} from '@/lib/screening/answerQueue';
import type {AnswerQueueDeps} from '@/lib/screening/answerQueueTypes';
import {answerQueueOf, clearAnswerQueues} from '@/lib/screening/answerQueues';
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

describe('Configuration: what is chosen or typed in one section', () => {
  const ok = (data: unknown) => HttpResponse.json({ok: true, data});
  const RULE = {scope_kind: 'project', scope_id: 'p1', reviewer_count: 1, consensus_rule: 'unanimous', arbitrator_id: null, inherited: false};
  const pick = async (name: string) => {
    await userEvent.click(await screen.findByRole('combobox', {name: consensus.ruleLabel}));
    await userEvent.click(await screen.findByRole('option', {name}));
  };
  let stored: object;
  const openRule = async () => {
    stored = RULE;
    server.use(
      http.get('*/api/v1/projects/p1/hitl-config', () => ok(stored)),
      http.put('*/api/v1/projects/p1/hitl-config', async ({request}) => {
        stored = {...RULE, ...((await request.json()) as object)};
        return ok(stored);
      }),
    );
    mount(<ProjectSettings projectId="p1" />, '/projects/p1?tab=settings&section=consensus');
    await pick(consensus.ruleMajority);
  };

  it('a rule that is not saved asks, also on the way to another section, and before a reload', async () => {
    await openRule();
    expect(reloadAsks()).toBe(true);
    await press('Team');
    expect(question()).toBeInTheDocument();
    await press('Keep editing');
    expect(where()).toContain('section=consensus');
    await press('Team');
    await press('Leave without saving');
    await waitFor(() => expect(where()).toContain('section=team'));
  });

  it('Save and leave saves the rule, then goes', async () => {
    await openRule();
    await leave();
    await press('Save and leave');
    await left();
    expect(stored).toMatchObject({consensus_rule: 'majority'});
  });

  it('the rule that was stored, chosen again, asks nothing', async () => {
    await openRule();
    await pick(consensus.ruleUnanimous);
    expect(reloadAsks()).toBe(false);
  });

  it('the limits of the AI agents ask too, and a number out of range is not saved by leaving', async () => {
    const policy = {agent_runs: 'off', max_articles_per_run: 10, daily_agent_article_cap: 50};
    server.use(http.get('*/api/v1/projects/p1/ai-policy', () => ok(policy)));
    mount(<AiAgentsPolicyGroup projectId="p1" isManager />, '/projects/p1?tab=settings&section=ai-engine');
    const limit = await screen.findByLabelText(llmConnections.maxArticlesLabel);
    expect(reloadAsks()).toBe(false);
    fireEvent.change(limit, {target: {value: '20'}});
    await waitFor(() => expect(reloadAsks()).toBe(true));
    await leave();
    expect(await screen.findByRole('button', {name: 'Save and leave'})).toBeInTheDocument();
    await press('Keep editing');
    fireEvent.change(limit, {target: {value: '2000'}});
    await waitFor(() => expect(limit).toHaveValue(2000));
    await leave();
    await waitFor(() => expect(question()).toBeInTheDocument());
    expect(screen.queryByRole('button', {name: 'Save and leave'})).toBeNull();
  });

  it('an address typed for an invitation asks', async () => {
    server.use(http.get('*/api/v1/projects/p1/invitations', () => ok([])));
    mount(<Invitations projectId="p1" />, '/projects/p1?tab=settings&section=team');
    await userEvent.type(await screen.findByRole('textbox', {name: 'Email'}), 'cleo@');
    expect(reloadAsks()).toBe(true);
    await leave();
    expect(question()).toBeInTheDocument();
  });
});

describe('Screening: a note typed for an answer not given yet', () => {
  it('signing out and a reload ask, moving in the app keeps it', async () => {
    const queue = answerQueueOf('u1', 'p1', 'title_abstract', () =>
      createAnswerQueue({now: () => 0, ended: () => undefined} as AnswerQueueDeps),
    );
    const signOut = vi.fn();
    const SignOut = () => {
      const guarded = useGuardedAction();
      return <button onClick={() => guarded(signOut)}>Sign out</button>;
    };
    mount(<SignOut />, '/projects/p1?tab=screening');
    act(() => queue.keepNote('a1', 'Check the dose'));
    expect(reloadAsks()).toBe(true);
    await press('Sign out');
    expect(question()).toHaveTextContent(layout.leaveLosesNote);
    await press('Keep editing');
    expect(signOut).not.toHaveBeenCalled();
    await leave();
    await left();
    act(clearAnswerQueues);
  });
});

describe('The grid of the form: a question half typed', () => {
  const cell = () => screen.getByRole('textbox', {name: 'New question'});
  const openCell = (commit: () => void) =>
    mount(
      <table>
        <tbody>
          <GhostRow
            rowId="r"
            columnCount={2}
            indent=""
            label="New question"
            focus={{coord: null, tabStop: null} as never}
            onClick={vi.fn()}
            testId="g"
            editor={{editing: {seed: null}, onCommit: commit, onCancel: vi.fn(), onDraftEmptyChange: vi.fn()}}
          />
        </tbody>
      </table>,
      '/projects/p1?tab=extraction',
    );

  it('asks before a reload and on Back, and the question on screen does not add what is typed', async () => {
    const commit = vi.fn();
    openCell(commit);
    expect(reloadAsks()).toBe(false);
    await userEvent.type(cell(), 'Count');
    expect(reloadAsks()).toBe(true);
    // As Back does: the cell keeps the focus until the question takes it.
    act(() => screen.getByRole('link', {name: 'leave'}).click());
    await waitFor(() => expect(question()).toBeInTheDocument());
    await press('Keep editing');
    expect(commit).not.toHaveBeenCalled();
    expect(cell()).toHaveValue('Count');
    await waitFor(() => expect(cell()).toHaveFocus());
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
    await userEvent.click(await screen.findByRole('tab', {name: 'Form setup'}));
    expect(question()).toBeNull();
    await userEvent.click(screen.getByRole('tab', {name: 'Dashboard'}));
    expect(question()).toBeInTheDocument();
  });
});
