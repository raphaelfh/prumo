/**
 * The Screening tab as the person meets it: the real tab, queue, panel, header slots and view
 * switch, for each address and role. Only the API is mocked. Real English copy.
 */
import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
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
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {toast} from 'sonner';

import {
  config,
  fail,
  MANAGER,
  ok,
  RECORDS_URL,
  REVIEWER,
  VIEWER,
} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {
  address,
  backend,
  button,
  CHECK_URL,
  checkRead,
  client,
  CONFIG_URL,
  drawing,
  FULL_TEXT,
  navigate,
  NO_CHOICE,
  open,
  SCREENS,
  secondLookTab,
  setupButton,
  setupPanel,
} from '@/test/helpers/screeningTab';
import {group} from '@/test/helpers/duplicateGroups';
import {held} from '@/test/helpers/held';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

type Screen = keyof typeof SCREENS;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup(); // first: a screen still there would read again, in the next test
  clearAnswerQueues();
});

describe('ScreeningTab: addresses', () => {
  const HOME = 'screeningTab=title_abstract';
  it.each<[string, Screen, string]>([
    [HOME, 'list', HOME],
    ['screeningTab=nonsense', 'list', HOME],
    [`${HOME}&status=to_screen`, 'list', `${HOME}&show=to_screen`],
    [`${HOME}&status=conflict`, 'to resolve', 'screeningTab=second_look'],
    [`${HOME}&status=all`, 'every record', `${HOME}&show=all`],
    [`${HOME}&show=all`, 'every record', `${HOME}&show=all`],
    [`${HOME}&show=answered`, 'every record', `${HOME}&show=answered`],
    [`${HOME}&read=1`, 'queue', `${HOME}&read=1`],
    [`${HOME}&article=art2&status=all`, 'record', `${HOME}&article=art2`],
    ['screeningTab=second_look&article=art2', 'record', 'screeningTab=second_look&article=art2'],
    ['screeningTab=all_records&article=art2', 'record', `${HOME}&article=art2&show=all`],
    ['screeningTab=second_look', 'to resolve', 'screeningTab=second_look'],
    ['screeningTab=all_records', 'every record', `${HOME}&show=all`],
    ['screeningTab=full_text&read=1', 'full-text queue', 'screeningTab=full_text&read=1'],
    ['screeningTab=full_text', 'full text', 'screeningTab=full_text'],
    ['screeningTab=full_text&list=1&pdf=missing', 'every full text', 'screeningTab=full_text&pdf=missing&show=all'],
    ['screeningTab=full_text&pdf=missing', 'every full text', 'screeningTab=full_text&pdf=missing&show=all'],
    ['screeningTab=full_text&status=conflict', 'to resolve', 'screeningTab=second_look'],
    ...['full_text&article=art3&read=1', 'full_text&article=art3&show=all&pdf=missing', 'second_look&article=art3&phase=full_text'].map(
      (rest): [string, Screen, string] => [`screeningTab=${rest}`, 'full-text record', `screeningTab=${rest}`],
    ),
    ['screeningTab=duplicates', 'duplicates', 'screeningTab=duplicates'],
  ])('%s opens %s for a manager', async (place, shown, kept) => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open(place);
    expect(await SCREENS[shown]()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe(`?tab=screening${kept && `&${kept}`}`));
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('duplicates opens the list for a reviewer', async () => {
    backend();
    open('screeningTab=duplicates');
    await SCREENS.list();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));
  });

  it('the old Calibration address opens Setup', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=calibration');
    expect(await setupPanel()).toBeInTheDocument();
    await SCREENS.list();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));
  });

  it.each([
    ['manager', MANAGER],
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('settings opens the list with Setup for a %s, once', async (_who, rights) => {
    backend(config({...rights, ...FULL_TEXT}));
    open('screeningTab=settings');
    expect(await setupPanel()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));

    await userEvent.click(setupButton());
    await waitFor(() => expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull());
  });

  it('nothing chosen and no records: the page says so, and sends nobody to Setup', async () => {
    Object.assign(backend(config({...MANAGER, ...NO_CHOICE, enrolled: 0})), {title: [], groups: []});
    open();
    expect(await screen.findByRole('heading', {name: 'No articles yet'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Import articles'})).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(address()).toBe(`?tab=screening&${HOME}`);
  });

  it('a record that is gone is said where the page went back to', async () => {
    backend();
    open('screeningTab=second_look&article=gone&status=all');
    expect(await SCREENS['to resolve']()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=second_look'));
    const said = screen.getAllByText('That article is no longer here, or you may not open it.');
    expect(said.filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
    expect(said).toHaveLength(2);
  });
});

describe('ScreeningTab: left for another section that is still being drawn', () => {
  afterEach(() => {
    drawing.held = null;
  });

  // Each address is one that Screening replaces by itself once the server has answered.
  it.each([
    ['where it opens', 'holdCheck', ''],
    ['a record that is gone', 'holdRecords', 'screeningTab=title_abstract&article=gone'],
    ['a queue with nothing left', 'holdRecords', 'screeningTab=title_abstract&read=1'],
  ] as const)('%s: the answer does not undo the press', async (_, read, place) => {
    const state = backend(config({...MANAGER, ...FULL_TEXT}));
    if (place.endsWith('read=1')) state.title = [];
    const answer = held();
    const drawn = held();
    state[read] = answer.promise;
    open(place);
    await waitFor(() => expect(read === 'holdCheck' ? state.checkReads : state.recordReads.length).toBeGreaterThan(0));
    drawing.held = drawn.promise;
    await act(async () => navigate('/projects/p1?tab=extraction'));
    expect(screen.queryByText('Another section')).toBeNull();
    answer.release();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => drawn.release());
    expect(await screen.findByText('Another section')).toBeInTheDocument();
    expect(address()).toBe('?tab=extraction');
  });
});

describe('ScreeningTab: opened with no view named', () => {
  const BARE = '?tab=screening';
  const manager = () => backend(config({...MANAGER, ...FULL_TEXT}));
  const selectedTab = () => screen.getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true');
  function hold(state: ReturnType<typeof backend>) {
    const check = held();
    state.holdCheck = check.promise;
    return check.release;
  }

  it('a manager lands on Duplicates while groups wait, and Back does not come here again', async () => {
    manager();
    open();
    expect(await SCREENS.duplicates()).toBeInTheDocument();
    expect(address()).toBe(`${BARE}&screeningTab=duplicates`);
    expect(selectedTab()).toHaveAccessibleName(/^Duplicates/);
    act(() => void navigate(-1));
    expect(await screen.findByText('Another section')).toBeInTheDocument();
    expect(address()).toBe('?tab=articles');
  });

  it('a manager lands on Title & abstract with no group, and Back does not come here again', async () => {
    manager().groups = [];
    open();
    expect(await SCREENS.list()).toBeInTheDocument();
    expect(address()).toBe(`${BARE}&screeningTab=title_abstract`);
    act(() => void navigate(-1));
    await screen.findByText('Another section');
    expect(address()).toBe('?tab=articles');
  });

  it.each([
    ['groups were known and none is left', 1, 0, 'title_abstract'],
    ['none was known and groups wait now', 0, 1, 'duplicates'],
  ])('%s: what the browser kept decides nothing', async (_, before, now, view) => {
    const state = manager();
    state.groups = before ? [group('k1', ['b1'])] : [];
    open('screeningTab=full_text');
    await SCREENS['full text']();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    state.groups = now ? [group('k1', ['b1'])] : [];
    const release = hold(state);
    act(() => void navigate('/projects/p1?tab=articles'));
    act(() => void navigate(`/projects/p1${BARE}`));
    await screen.findByRole('region', {name: 'Loading screening…'});
    release();
    await waitFor(() => expect(address()).toBe(`${BARE}&screeningTab=${view}`));
  });

  it('until it is known no list flickers, no tab is marked, and Setup is there', async () => {
    const release = hold(manager());
    open();
    expect(await screen.findByRole('region', {name: 'Loading screening…'})).toBeInTheDocument();
    expect(address()).toBe(BARE);
    expect(selectedTab()).toBeUndefined();
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('tabindex', '0');
    expect(setupButton()).toBeEnabled();
    release();
    expect(await SCREENS.duplicates()).toBeInTheDocument();
  });

  it('a check that cannot be read leads to Title & abstract', async () => {
    manager();
    server.use(http.get(CHECK_URL, () => fail(400, 'BROKE')));
    const began = Date.now();
    open();
    expect(await SCREENS.list()).toBeInTheDocument();
    // At once, not when the wait for an answer ends.
    expect(Date.now() - began).toBeLessThan(1500);
    expect(address()).toBe(`${BARE}&screeningTab=title_abstract`);
  });

  it('an answer that comes too late moves nobody', async () => {
    const release = hold(manager());
    open();
    await waitFor(() => expect(address()).toBe(`${BARE}&screeningTab=title_abstract`), {timeout: 4000});
    await SCREENS.list();
    release();
    expect(await screen.findByRole('tab', {name: /^Duplicates.*1/})).toBeInTheDocument();
    expect(address()).toBe(`${BARE}&screeningTab=title_abstract`);
  });

  it('nor when the person chose a view meanwhile', async () => {
    const release = hold(manager());
    open();
    await screen.findByRole('region', {name: 'Loading screening…'});
    await userEvent.click(screen.getByRole('tab', {name: /^Full text/}));
    await SCREENS['full text']();
    release();
    expect(await screen.findByRole('tab', {name: /^Duplicates.*1/})).toBeInTheDocument();
    expect(address()).toBe(`${BARE}&screeningTab=full_text`);
  });

  it.each([
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('a %s has the list at once', async (_who, rights) => {
    backend(config({...rights, ...FULL_TEXT}));
    open();
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(address()).toBe(BARE);
    expect(selectedTab()).toHaveAccessibleName(/^Title & abstract/);
    expect(screen.queryByRole('tab', {name: /^Duplicates/})).toBeNull();
  });

  it('a link that names a view opens it, whatever waits', async () => {
    manager();
    open('screeningTab=title_abstract');
    expect(await SCREENS.list()).toBeInTheDocument();
    await screen.findByRole('tab', {name: /^Duplicates.*1/});
    expect(address()).toBe(`${BARE}&screeningTab=title_abstract`);
  });
});

describe('ScreeningTab: Enter after coming in by a click', () => {
  const tab = (name: RegExp) => screen.getByRole('tab', {name});

  it('a tab gives the focus to the heading of the list, so Enter starts', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=second_look');
    await SCREENS['to resolve']();
    await userEvent.click(tab(/^Full text/));
    expect(await SCREENS['full text']()).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(await SCREENS['full-text queue']()).toBeInTheDocument();
  });

  it('so does a view chosen in the menu of a narrow bar', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=second_look');
    await SCREENS['to resolve']();
    await userEvent.click(screen.getAllByRole('button', {name: /^To resolve/}).find((one) => one.hasAttribute('aria-haspopup'))!);
    await userEvent.click(await screen.findByRole('menuitem', {name: /^Full text/}));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(await SCREENS['full text']()).toHaveFocus();
  });

  it.each([
    ['a manager', MANAGER],
    ['a reviewer', REVIEWER],
  ])('so does the sidebar, for %s', async (_who, rights) => {
    const server = backend(config({...rights, ...FULL_TEXT}));
    server.groups = [];
    render(<button type="button">Sidebar</button>);
    button('Sidebar').focus();
    open();
    expect(await SCREENS.list()).toHaveFocus();
  });

  it('a manager sent to Duplicates has the heading there', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    render(<button type="button">Sidebar</button>);
    button('Sidebar').focus();
    open();
    expect(await SCREENS.duplicates()).toHaveFocus();
  });

  it('the row one comes back to keeps the focus, also where a tab had led to the list', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=full_text');
    await SCREENS['full text']();
    await userEvent.click(tab(/^Title & abstract/));
    await SCREENS.list();
    await userEvent.click(button('Left to read'));
    await SCREENS.queue();
    act(() => void navigate(-1));
    await SCREENS.list();
    await waitFor(() => expect(button('Left to read')).toHaveFocus());
  });
});

describe('ScreeningTab: how a list was left', () => {
  const field = () => screen.getByPlaceholderText('Search articles…');
  async function openFound() {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await SCREENS.list();
    await userEvent.type(field(), 'left');
    await userEvent.click(button('Left to read'));
    await SCREENS.queue();
  }

  it('Back from the record finds the search again', async () => {
    await openFound();
    act(() => void navigate(-1));
    await SCREENS.list();
    expect(field()).toHaveValue('left');
    await waitFor(() => expect(button('Left to read')).toHaveFocus());
  });

  it.each([
    ['another tab', async () => {
      await userEvent.click(screen.getByRole('tab', {name: /^Full text/}));
      await SCREENS['full text']();
      await userEvent.click(screen.getByRole('tab', {name: /^Title & abstract/}));
    }],
    ['another section', async () => {
      act(() => void navigate('/projects/p1?tab=articles'));
      await screen.findByText('Another section');
      act(() => void navigate('/projects/p1?tab=screening&screeningTab=title_abstract'));
    }],
  ])('after %s the list opens anew', async (_, leave) => {
    await openFound();
    await leave();
    await SCREENS.list();
    expect(field()).toHaveValue('');
    expect(button('Left to read')).not.toHaveFocus();
  });

  it('a filter is no step: Back leaves the list', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await SCREENS.list();
    await userEvent.click(button(/^All \d/));
    await userEvent.click(button(/^Answered \d/));
    expect(address()).toContain('show=answered');
    act(() => void navigate(-1));
    await screen.findByText('Another section');
  });
});

describe('ScreeningTab: the config read', () => {
  it('shows the loading state, and leaves the address alone', async () => {
    backend();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(CONFIG_URL, async () => {
        await held;
        return ok(config(FULL_TEXT));
      }),
    );
    open('screeningTab=settings');
    expect(await screen.findByRole('region', {name: 'Loading screening…'})).toHaveAttribute('aria-busy', 'true');
    expect(address()).toBe('?tab=screening&screeningTab=settings');
    release();
    expect(await setupPanel()).toBeInTheDocument();
  });

  it('shows its error with Retry, and leaves the address alone', async () => {
    const state = backend();
    server.use(http.get(CONFIG_URL, () => fail(500, 'INTERNAL_ERROR'), {once: true}));
    open('screeningTab=settings');
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=settings');
    expect(state.configReads).toBe(0);

    await userEvent.click(button('Try again'));
    expect(await setupPanel()).toBeInTheDocument();
  });

  it('a later read that fails leaves the record on screen', async () => {
    backend();
    open('screeningTab=title_abstract&read=1');
    await SCREENS.queue();
    let refused = 0;
    server.use(
      http.get(CONFIG_URL, () => {
        refused += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
    );
    void client.refetchQueries();
    await waitFor(() => expect(refused).toBeGreaterThan(0));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(await SCREENS.queue()).toBeInTheDocument();
  });

  it('going to another view reads it again', async () => {
    const state = backend();
    open();
    await SCREENS.list();
    expect(state.configReads).toBe(1);
    await userEvent.click(secondLookTab());
    await SCREENS['to resolve']();
    await waitFor(() => expect(state.configReads).toBe(2));
  });
});

describe('ScreeningTab: going from view to view', () => {
  it('To resolve, a full-text row: that report is open', async () => {
    backend();
    open('screeningTab=second_look');
    await userEvent.click(await screen.findByRole('button', {name: 'Report in question'}));
    await waitFor(() =>
      expect(address()).toBe('?tab=screening&screeningTab=second_look&article=art4&phase=full_text'),
    );
    expect(await screen.findByRole('heading', {name: 'Report in question'})).toBeInTheDocument();
    await userEvent.click(button('Back: To resolve'));
    await SCREENS['to resolve']();
  });

  it.each([
    'screeningTab=title_abstract&read=1',
    'screeningTab=title_abstract&article=art2&read=1',
    'screeningTab=title_abstract&show=all&article=art2',
    'screeningTab=full_text&article=art3&status=all',
  ])('header switch from %s: no record, status or queue is left in the address', async (place) => {
    backend();
    open(place);
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
    await userEvent.click(secondLookTab());
    await SCREENS['to resolve']();
    expect(address()).toBe('?tab=screening&screeningTab=second_look');
  });

  it('a record of the full-text list has the way back to it, with its filters', async () => {
    backend();
    open('screeningTab=full_text&show=all&pdf=missing');
    await userEvent.click(await screen.findByRole('button', {name: 'First report'}));
    await SCREENS['full-text record']();
    await userEvent.click(button('Back: Full text'));
    await SCREENS['every full text']();
    expect(Object.fromEntries(new URLSearchParams(address()!))).toEqual({
      tab: 'screening',
      screeningTab: 'full_text',
      show: 'all',
      pdf: 'missing',
    });
    expect(screen.queryByRole('button', {name: /^Back/})).toBeNull();
  });

  it('the panel of a list has the criteria, and no Methods text', async () => {
    backend(config({...FULL_TEXT, exclusion_reasons: ['Animal study']}));
    open();
    await SCREENS.list();
    // It does not open by itself.
    expect(screen.queryByRole('complementary')).toBeNull();
    await userEvent.click(button('Toggle side panel'));
    const views = await screen.findByRole('complementary');
    expect(within(views).queryByText(/Methods/)).toBeNull();
    await userEvent.click(within(views).getByRole('button', {name: /^Criteria/}));
    const criteria = await screen.findByRole('complementary', {name: 'Criteria'});
    expect(within(criteria).getByText('Animal study')).toBeInTheDocument();
  });
});

describe('ScreeningTab: one live region', () => {
  it('is there on every view but Duplicates, whose own one speaks beside it', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await SCREENS.list();
    const region = document.querySelector('body > [role="status"]');
    expect(region).not.toBeNull();
    await userEvent.click(secondLookTab());
    await SCREENS['to resolve']();
    expect(document.querySelector('body > [role="status"]')).toBe(region);
  });
});

describe('ScreeningTab: on a response of the old API', () => {
  /** Without the fields the new screens added to the reads. */
  function oldApi(cfg: ScreeningConfigRead) {
    const state = backend(cfg);
    for (const list of [state.title, state.fullText]) {
      for (const read of list) {
        expect(read).not.toHaveProperty('second_look');
        expect(read).not.toHaveProperty('my_answered_at');
      }
    }
    expect(cfg).not.toHaveProperty('title_abstract_decides');
    expect(cfg).not.toHaveProperty('full_text_decides');
    return state;
  }

  it.each<[Screen, string]>([
    ['list', 'title_abstract'],
    ['queue', 'title_abstract&read=1'],
    ['every record', 'title_abstract&show=all'],
    ['to resolve', 'second_look'],
    ['record', 'second_look&article=art2'],
  ])('%s opens', async (shown, place) => {
    oldApi(config(FULL_TEXT));
    open(`screeningTab=${place}`);
    expect(await SCREENS[shown]()).toBeInTheDocument();
  });

  it('Setup reads the old counts', async () => {
    oldApi(config({...VIEWER, reviewer_count: 1, full_text_reviewer_count: 2}));
    open('screeningTab=settings');
    const panel = await setupPanel();
    expect(within(panel).getByText('One person decides')).toBeInTheDocument();
    expect(within(panel).getByText(/^Two people decide/)).toBeInTheDocument();
  });

  it('with no choice the records read is refused: one line and Retry', async () => {
    oldApi(config({...MANAGER, ...NO_CHOICE}));
    let reads = 0;
    server.use(
      http.get(RECORDS_URL, () => {
        reads += 1;
        return fail(409, 'SCREENING_NOT_CONFIGURED');
      }),
    );
    open('screeningTab=title_abstract');
    expect(await screen.findByText('Could not load the articles')).toBeInTheDocument();
    const before = reads;
    await userEvent.click(button('Try again'));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    // Setup still works, so that a manager can choose.
    await userEvent.click(setupButton());
    expect(await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).toBeInTheDocument();
  });
});

describe('ScreeningTab: the duplicate check', () => {
  /** `onPost`: what the server does when it is asked for a check, before it responds. */
  function serveCheck(first: DuplicateCheckRead['status'], onPost?: () => void) {
    const calls = {reads: 0, posts: 0};
    const state = {status: first};
    server.use(
      http.get(CHECK_URL, () => {
        calls.reads += 1;
        const finished = state.status === 'done' ? '2026-10-02T10:00:00Z' : null;
        return ok({check: checkRead({status: state.status, finished_at: finished}), groups: 0, removed: 0});
      }),
      http.post(CHECK_URL, () => {
        calls.posts += 1;
        onPost?.();
        return HttpResponse.json({ok: true, data: checkRead({status: 'pending', finished_at: null})}, {status: 202});
      }),
    );
    return {calls, state};
  }

  it("a manager's opening asks for the first check once, whatever the view, and the queue follows it", async () => {
    const api = backend(config({...MANAGER, ...FULL_TEXT}));
    let before = 0;
    const {calls, state} = serveCheck('never', () => {
      before = api.recordReads.length;
      // The worker is quicker than the refetch: the check already reads done.
      state.status = 'done';
    });
    open();
    await waitFor(() => expect(calls.posts).toBe(1));
    await waitFor(() => expect(api.recordReads.length).toBeGreaterThan(before));
    await SCREENS.list();
    expect(calls.posts).toBe(1);
  });

  it('a member neither reads the duplicates nor asks for a check', async () => {
    backend();
    const {calls} = serveCheck('never');
    open();
    await SCREENS.list();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toEqual({reads: 0, posts: 0});
  });

  it('Retry on the Duplicates view asks again, and a refusal is said', async () => {
    backend(config({...MANAGER, ...FULL_TEXT})).groups = [];
    serveCheck('failed');
    let posts = 0;
    server.use(
      http.post(CHECK_URL, () => {
        posts += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
    );
    open('screeningTab=duplicates');
    const retry = await screen.findByRole('button', {name: 'Retry'});
    expect(posts).toBe(0);
    await userEvent.click(retry);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Something went wrong. Try again.'));
    expect(posts).toBe(1);
    // The line says it, and the one live region reads it.
    const said = await screen.findAllByText('The duplicate check did not finish.');
    expect(said.filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
    expect(said).toHaveLength(2);
  });
});
