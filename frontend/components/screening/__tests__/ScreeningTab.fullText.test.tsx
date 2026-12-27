/**
 * The Screening tab: full text by its address and role, and an answer of either phase that is not
 * stored after the person went to another view. Only the API is mocked. Real English copy.
 */
import {cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()}),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));
vi.mock('@/components/reporting/MethodsView', () => ({MethodsView: () => <p>Draft methods</p>}));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {toast} from 'sonner';

import {
  assignmentFor,
  config,
  fail,
  MANAGER,
  ok,
  REVIEWER,
  row,
  VIEWER,
} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {
  address,
  backend,
  button,
  client,
  FULL_ROWS,
  FULL_TEXT,
  NO_CHOICE,
  open,
  press,
  SCREENS,
  setupPanel,
} from '@/test/helpers/screeningTab';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup(); // first: a screen still there would read again, in the next test
  clearAnswerQueues();
});

describe('ScreeningTab: an answer that is not stored after the person went to another view', () => {
  const VIEWS = [
    ['full_text', () => screen.getByRole('tab', {name: /^Full text/}), SCREENS['full text']],
    ['duplicates', () => screen.getByRole('tab', {name: /^Duplicates/}), SCREENS.duplicates],
  ] as const;

  /** Answers a record, and goes to the view while the answer is on its way. */
  async function answerAndLeave([, tab, shown]: (typeof VIEWS)[number], response: () => Response) {
    backend(config({...MANAGER, ...FULL_TEXT}));
    let respond = () => {};
    const held = new Promise<void>((resolve) => {
      respond = resolve;
    });
    server.use(
      http.post('*/api/v1/screening/assignments/:assignmentId/decisions', async () => {
        await held;
        return response();
      }),
    );
    open('screeningTab=title_abstract&read=1');
    await SCREENS.queue();
    await new Promise((resolve) => setTimeout(resolve, 400));
    press('i');
    await userEvent.click(tab());
    await shown();
    respond();
  }

  it.each(VIEWS)('%s says that it failed, and Retry opens the record', async (...view) => {
    await answerAndLeave(view, () => HttpResponse.error());
    const line = await within(screen.getByRole('main')).findByText(/^Title & abstract, not saved: /);
    await userEvent.click(within(line).getByRole('button', {name: 'Retry'}));
    await SCREENS.queue();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(VIEWS)('%s says that it was refused', async (...view) => {
    await answerAndLeave(view, () => fail(409, 'SCREENING_REVIEWER_CAP'));
    expect(await within(screen.getByRole('main')).findByText(/already has all its reviewers/)).toBeInTheDocument();
  });

  it('Calibration says it too, and Retry leaves no filter in the address', async () => {
    await answerAndLeave(VIEWS[0], () => HttpResponse.error());
    await within(screen.getByRole('main')).findByText(/^Title & abstract, not saved: /);
    cleanup();
    open('screeningTab=calibration');
    await SCREENS.calibration();
    expect(within(screen.getByRole('main')).getByText(/^Title & abstract, not saved: /)).toBeInTheDocument();
    cleanup();
    open('screeningTab=full_text&status=all&list=1&pdf=missing&phase=full_text');
    await SCREENS['full-text list']();
    await userEvent.click(await screen.findByRole('button', {name: 'Retry'}));
    expect(await SCREENS.queue()).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
  });
});

describe('ScreeningTab: an answer of full text after the person went to another view', () => {
  /** Answers the first report, and goes to Title & abstract while the answer is on its way. */
  async function answerAndLeave(respond: () => Response) {
    const state = backend(config({...MANAGER, ...FULL_TEXT}));
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: string[] = [];
    server.use(
      http.post('*/api/v1/screening/assignments/:assignmentId/decisions', async ({params}) => {
        sent.push(params.assignmentId as string);
        if (params.assignmentId !== 'f3') return HttpResponse.error();
        await held;
        return respond();
      }),
    );
    open('screeningTab=full_text&read=1');
    await SCREENS['full-text queue']();
    await screen.findByRole('button', {name: /^Not retrieved/});
    await new Promise((resolve) => setTimeout(resolve, 400));
    press('n');
    await userEvent.click(screen.getByRole('tab', {name: /^Title & abstract/}));
    await SCREENS.home();
    return {release, sent, state};
  }

  it('it failed: a visible Retry on Title & abstract leads to full text', async () => {
    const {release} = await answerAndLeave(() => HttpResponse.error());
    release();
    const line = await within(screen.getByRole('main')).findByText(/^Full text, not saved: /);
    await userEvent.click(within(line).getByRole('button', {name: 'Retry'}));
    await SCREENS['full-text queue']();
    expect(address()).toBe('?tab=screening&screeningTab=full_text&read=1');
  });

  it('it is still on its way: it is kept, and Title & abstract works meanwhile', async () => {
    const {release, sent, state} = await answerAndLeave(() => {
      state.fullText = [{...FULL_ROWS[0], status: 'not_retrieved', my_decision: 'not_retrieved'}, FULL_ROWS[1]];
      const mine = {id: 'd1', decision: 'not_retrieved', exclusion_reason: null, rationale: null, created_at: '2026-12-01T10:00:00Z'};
      return ok({...assignmentFor(FULL_ROWS[0]), status: 'decided', my_decision: mine});
    });
    await userEvent.click(button(/^Continue/));
    await SCREENS.queue();
    await new Promise((resolve) => setTimeout(resolve, 400));
    press('i');
    // Sent beside the one that waits, not after it.
    await waitFor(() => expect(sent).toEqual(['f3', 'a1']));
    release();
    await userEvent.click(screen.getByRole('tab', {name: /^Full text/}));
    expect(await screen.findByRole('heading', {name: '2 screened.'})).toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByText(/^Full text, not saved|^Not saved/)).toBeNull();
    expect(await within(screen.getByRole('main')).findByText(/^Title & abstract, not saved: /)).toBeInTheDocument();
  });
});

describe('ScreeningTab: full text', () => {
  const NOT_YET = 'No full texts yet';
  const NO_STEP = 'No full-text step was chosen';

  it.each([
    ['manager', MANAGER],
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('before a choice it does not say off, for a %s', async (_who, rights) => {
    const state = backend(config({...rights, ...NO_CHOICE}));
    open('screeningTab=full_text');
    expect(await screen.findByRole('heading', {name: NOT_YET})).toBeInTheDocument();
    expect(screen.getByText('Records you include or mark Maybe come here.')).toBeInTheDocument();
    expect(screen.queryByText(/ off|step/)).toBeNull();
    expect(state.recordReads).not.toContain('full_text');

    await userEvent.click(within(screen.getByRole('main')).getByRole('button', {name: 'Title & abstract'}));
    expect(await screen.findByRole('button', {name: /^Who decides/})).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
  });

  it('with no full-text step it says so, with Setup for a manager', async () => {
    const state = backend(config({...MANAGER, full_text_reviewer_count: null}));
    open('screeningTab=full_text');
    expect(await screen.findByRole('heading', {name: NO_STEP})).toBeInTheDocument();
    expect(screen.queryByText('A manager can add it in Setup.')).toBeNull();
    expect(state.recordReads).not.toContain('full_text');

    await userEvent.click(button('Open Setup'));
    expect(await setupPanel()).toBeInTheDocument();
  });

  it('Open Setup leaves no parameter of the place before', async () => {
    backend(config({...MANAGER, full_text_reviewer_count: null}));
    open('screeningTab=full_text&article=art3&read=1&list=1&pdf=missing&phase=full_text&status=all');
    await userEvent.click(await screen.findByRole('button', {name: 'Open Setup'}));
    expect(await setupPanel()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=full_text'));
    expect(screen.getByRole('heading', {name: NO_STEP})).toBeInTheDocument();
  });

  it.each(['read=1', 'list=1', 'article=art3', 'list=1&article=art3'])(
    'with no full-text step or no choice, %s says so and reads nothing of it',
    async (rest) => {
      const state = backend(config({full_text_reviewer_count: null}));
      open(`screeningTab=full_text&${rest}`);
      expect(await screen.findByRole('heading', {name: NO_STEP})).toBeInTheDocument();
      cleanup();
      state.config = config(NO_CHOICE);
      open(`screeningTab=full_text&${rest}`);
      expect(await screen.findByRole('heading', {name: NOT_YET})).toBeInTheDocument();
      expect(state.recordReads).not.toContain('full_text');
    },
  );

  it.each(['title_abstract', 'full_text'])('a viewer who opens the queue of %s by its address gets the counts', async (view) => {
    backend(config({...VIEWER, ...FULL_TEXT}));
    open(`screeningTab=${view}&read=1`);
    expect(await screen.findByRole('heading', {name: /^2 records\. \d decided\.$/})).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: 'Your answer'})).toBeNull();
  });

  it.each([
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('with no full-text step it says who can add it to a %s', async (_who, rights) => {
    backend(config({...rights, full_text_reviewer_count: null}));
    open('screeningTab=full_text');
    expect(await screen.findByRole('heading', {name: NO_STEP})).toBeInTheDocument();
    expect(screen.getByText('A manager can add it in Setup.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Open Setup'})).toBeNull();
  });

  it('shows a record a colleague kept while the tab was open', async () => {
    const state = backend(config({...FULL_TEXT, full_text_enrolled: 0}));
    state.fullText = [];
    open();
    await SCREENS.home();
    // A read still on its way would be the one the next view waits for, and it is from before the answer.
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // The colleague's answer reaches the server only.
    state.config = config({...FULL_TEXT, full_text_enrolled: 1});
    state.fullText = [row({assignment_id: 'f9', phase: 'full_text', title: 'Kept by a colleague'})];
    await userEvent.click(screen.getByRole('tab', {name: /^Full text/}));
    expect(await SCREENS['full text']()).toBeInTheDocument();
    expect(screen.queryByRole('heading', {name: NOT_YET})).toBeNull();
  });
});
