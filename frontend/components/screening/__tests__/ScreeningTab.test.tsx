/**
 * The Screening tab as the person meets it: the real tab, queue, panel, header slots and view
 * switch, for each address and role. Only the API is mocked. Real English copy.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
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
const role = vi.hoisted(() => ({isManager: false}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => role}));
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));
vi.mock('@/components/reporting/MethodsView', () => ({MethodsView: () => <p>Draft methods</p>}));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {toast} from 'sonner';

import {SidePanelSlot} from '@/components/layout/SidePanel';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {ScreeningTab} from '@/components/screening/ScreeningTab';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';
import {group} from '@/test/helpers/duplicateGroups';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

import {
  assignmentFor,
  config,
  fail,
  MANAGER,
  ok,
  records,
  RECORDS_URL,
  REVIEWER,
  row,
  VIEWER,
} from './screeningWorkspace.fixtures';

settleRequestsBetweenTests();

const PROJECT = '*/api/v1/projects/:projectId';
const CONFIG_URL = `${PROJECT}/screening/config`;
const POLICY_URL = `${PROJECT}/screening/policy`;
// The status read (GET) and the request for a check (POST) share the path.
const CHECK_URL = `${PROJECT}/duplicates/check`;

const TITLE_ROWS = [
  row({article_id: 'art1', assignment_id: 'a1', title: 'Left to read'}),
  row({
    article_id: 'art2',
    assignment_id: 'a2',
    queue_rank: 2,
    title: 'Answered twice',
    status: 'conflict',
    my_decision: 'include',
  }),
];
const FULL_ROWS = [
  row({article_id: 'art3', assignment_id: 'f3', phase: 'full_text', title: 'First report'}),
  row({
    article_id: 'art4',
    assignment_id: 'f4',
    phase: 'full_text',
    queue_rank: 2,
    title: 'Report in question',
    status: 'conflict',
    my_decision: 'exclude',
  }),
];

const checkRead = (over: Partial<DuplicateCheckRead> = {}): DuplicateCheckRead => ({
  status: 'done',
  finished_at: '2026-10-01T10:00:00Z',
  records: 2,
  outdated: false,
  ...over,
});

const FULL_TEXT = {full_text_reviewer_count: 1, full_text_enrolled: 2};
const NO_CHOICE = {reviewer_count: null, full_text_reviewer_count: null};

/** What the server holds; a test may change it between reads. */
function backend(cfg: ScreeningConfigRead = config(FULL_TEXT)) {
  role.isManager = cfg.can_manage;
  const state = {
    config: cfg,
    title: TITLE_ROWS as ScreeningRecordRow[],
    fullText: FULL_ROWS as ScreeningRecordRow[],
    groups: [group('k1', ['b1'])],
    configReads: 0,
    recordReads: [] as (string | null)[],
    answers: [] as unknown[],
  };
  const ofPhase = (phase: string | null): ScreeningRecordsRead =>
    phase === 'full_text'
      ? records(state.fullText, 'full_text')
      : {...records(state.title), reviewer_count: state.config.reviewer_count};
  server.use(
    http.get(CONFIG_URL, () => {
      state.configReads += 1;
      return ok(state.config);
    }),
    http.get(RECORDS_URL, ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase');
      state.recordReads.push(phase);
      return ok(ofPhase(phase));
    }),
    http.get('*/api/v1/screening/assignments/:assignmentId', ({params}) => {
      const found = [...state.title, ...state.fullText].find((r) => r.assignment_id === params.assignmentId);
      return found ? ok(assignmentFor(found)) : fail(404, 'NOT_FOUND');
    }),
    http.get(`${PROJECT}/duplicates/groups`, () => ok({total: state.groups.length, offset: 0, groups: state.groups})),
    http.post(`${PROJECT}/duplicates/answers`, async ({request}) => {
      state.answers.push(await request.json());
      state.groups = [];
      return ok({verdict_ids: ['v1'], removed: 1, remaining: []});
    }),
    http.get(CHECK_URL, () => ok({check: checkRead(), groups: state.groups.length, removed: 0})),
    http.get(POLICY_URL, () =>
      ok({title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true}),
    ),
    http.post(`${POLICY_URL}/preview`, () => {
      const nothing = {decided_stay: 0, reopen: 0, stop_waiting: 0};
      return ok({title_abstract: nothing, full_text: nothing, affected: 0, affected_titles: []});
    }),
    http.get(`${PROJECT}/screening/ai-run`, () => ok({ai_visible: false, ai_visible_since: null, run: null})),
    http.get(`${PROJECT}/screening/calibration`, () => ok({prefix_size: 0, keys: []})),
  );
  return state;
}

function Header() {
  const back = useHeaderBack();
  return (
    <header>
      {back && <button onClick={back.onBack}>{`Back: ${back.label}`}</button>}
      <SectionViewSwitcher />
      {useHeaderActions()}
      <div data-testid="toggles">{usePanelToggle()}</div>
    </header>
  );
}
const Address = () => <output data-testid="address">{useLocation().search}</output>;

let client: AppQueryClient;

function open(place = '') {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening${place && `&${place}`}`]}>
          <SidebarProvider>
            <HeaderActionsProvider>
              <div>
                <Header />
                <main>
                  <ScreeningTab projectId="p1" />
                </main>
                <SidePanelSlot />
              </div>
              <Address />
            </HeaderActionsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const address = () => screen.getByTestId('address').textContent;
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const secondLookTab = () => screen.getByRole('tab', {name: /^Second look/});
/** The header's, not the panel's own menu, which carries the same name while Setup shows. */
const setupButton = () =>
  screen.getAllByRole('button', {name: 'Setup'}).find((found) => found.hasAttribute('aria-pressed'))!;
const press = (key: string, init: object = {}) => fireEvent.keyDown(document.body, {key, ...init});
const togglePanel = () => press('b', {code: 'KeyB', ctrlKey: true, metaKey: true, shiftKey: true});
const setupPanel = () => screen.findByRole('complementary', {name: 'Setup'});

const SCREENS = {
  home: () => screen.findByText('1 left'),
  queue: () => screen.findByRole('heading', {name: 'Left to read'}),
  'all records': () => screen.findByRole('heading', {name: 'All records'}),
  'second look': () => screen.findByRole('heading', {name: 'Second look'}),
  'full-text queue': () => screen.findByRole('heading', {name: 'First report'}),
  'full text': () => screen.findByRole('heading', {name: '1 full text left'}),
  'full-text list': async () => {
    await screen.findByRole('checkbox', {name: 'Select First report'});
    return screen.getByRole('heading', {name: 'All records'});
  },
  duplicates: () => screen.findByRole('heading', {name: 'Group 1 of 1'}),
  calibration: () => screen.findByText('No AI pre-screen has been run yet.'),
  record: () => screen.findByRole('heading', {name: 'Answered twice'}),
  'full-text record': () => screen.findByRole('heading', {name: 'First report'}),
};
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
    ['', 'home', ''],
    [HOME, 'home', HOME],
    ['screeningTab=nonsense', 'home', HOME],
    [`${HOME}&status=to_screen`, 'home', HOME],
    [`${HOME}&status=conflict`, 'second look', 'screeningTab=second_look'],
    [`${HOME}&status=all`, 'all records', 'screeningTab=all_records'],
    [`${HOME}&read=1`, 'queue', `${HOME}&read=1`],
    [`${HOME}&article=art2&status=all`, 'record', `${HOME}&article=art2`],
    ['screeningTab=second_look&article=art2', 'record', 'screeningTab=second_look&article=art2'],
    ['screeningTab=all_records&article=art2', 'record', 'screeningTab=all_records&article=art2'],
    ['screeningTab=second_look', 'second look', 'screeningTab=second_look'],
    ['screeningTab=all_records', 'all records', 'screeningTab=all_records'],
    ['screeningTab=full_text&read=1', 'full-text queue', 'screeningTab=full_text&read=1'],
    ['screeningTab=full_text', 'full text', 'screeningTab=full_text'],
    ['screeningTab=full_text&status=to_screen&pdf=missing', 'full text', 'screeningTab=full_text'],
    ['screeningTab=full_text&list=1&pdf=missing', 'full-text list', 'screeningTab=full_text&list=1&pdf=missing'],
    ['screeningTab=full_text&status=excluded', 'full-text list', 'screeningTab=full_text&list=1'],
    ['screeningTab=full_text&pdf=missing', 'full-text list', 'screeningTab=full_text&pdf=missing&list=1'],
    ['screeningTab=full_text&status=conflict', 'second look', 'screeningTab=second_look'],
    ['screeningTab=full_text&status=all&article=art3', 'full-text record', 'screeningTab=full_text&article=art3'],
    ...[
      'full_text&article=art3&read=1',
      'full_text&article=art3&list=1&pdf=missing',
      'second_look&article=art3&phase=full_text',
    ].map((rest): [string, Screen, string] => [`screeningTab=${rest}`, 'full-text record', `screeningTab=${rest}`]),
    ['screeningTab=duplicates', 'duplicates', 'screeningTab=duplicates'],
    ['screeningTab=calibration', 'calibration', 'screeningTab=calibration'],
  ])('%s opens %s for a manager', async (place, shown, kept) => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open(place);
    expect(await SCREENS[shown]()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe(`?tab=screening${kept && `&${kept}`}`));
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['duplicates', 'calibration'])('%s opens the home for a reviewer', async (view) => {
    backend();
    open(`screeningTab=${view}`);
    await SCREENS.home();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));
  });

  it('calibration before a choice opens the home for a manager', async () => {
    backend(config({...MANAGER, ...NO_CHOICE}));
    open('screeningTab=calibration');
    await SCREENS.home();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));
  });

  it.each([
    ['manager', MANAGER],
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('settings opens the home with Setup for a %s, once', async (_who, rights) => {
    backend(config({...rights, ...FULL_TEXT}));
    open('screeningTab=settings');
    expect(await setupPanel()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe(`?tab=screening&${HOME}`));
    expect(await screen.findByRole('button', {name: /^Who decides/})).toBeInTheDocument();

    await userEvent.click(setupButton());
    await waitFor(() => expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull());
  });

  it('nothing chosen and no records: the home says so, and sends nobody to Setup', async () => {
    backend(config({...MANAGER, ...NO_CHOICE, enrolled: 0})).title = [];
    open();
    expect(await screen.findByRole('heading', {name: 'No records yet'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Import records'})).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(address()).toBe('?tab=screening');
  });

  it('a record that is gone is said where the page went back to', async () => {
    backend();
    open('screeningTab=second_look&article=gone&status=all');
    expect(await SCREENS['second look']()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=second_look'));
    const said = screen.getAllByText('That record is no longer here, or you may not open it.');
    expect(said.filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
    expect(said).toHaveLength(2);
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
    await SCREENS.home();
    expect(state.configReads).toBe(1);
    await userEvent.click(secondLookTab());
    await SCREENS['second look']();
    await waitFor(() => expect(state.configReads).toBe(2));
  });
});

describe('ScreeningTab: going from view to view', () => {
  it('Second look, a full-text row: that report is open', async () => {
    backend();
    open('screeningTab=second_look');
    await userEvent.click(await screen.findByRole('button', {name: 'Report in question'}));
    await waitFor(() =>
      expect(address()).toBe('?tab=screening&screeningTab=second_look&article=art4&phase=full_text'),
    );
    expect(await screen.findByRole('heading', {name: 'Report in question'})).toBeInTheDocument();
    await userEvent.click(button('Back: Second look'));
    await SCREENS['second look']();
  });

  it.each([
    'screeningTab=title_abstract&read=1',
    'screeningTab=title_abstract&article=art2&read=1',
    'screeningTab=all_records&article=art2',
    'screeningTab=full_text&article=art3&status=all',
  ])('header switch from %s: no record, status or queue is left in the address', async (place) => {
    backend();
    open(place);
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
    await userEvent.click(secondLookTab());
    await SCREENS['second look']();
    expect(address()).toBe('?tab=screening&screeningTab=second_look');
  });

  it('All records of full text has the way back to its home, and its record the way back to it', async () => {
    backend();
    open('screeningTab=full_text&list=1&pdf=missing');
    await userEvent.click(await screen.findByRole('button', {name: 'First report'}));
    await SCREENS['full-text record']();
    await userEvent.click(button('Back: All records'));
    await SCREENS['full-text list']();
    expect(address()).toBe('?tab=screening&screeningTab=full_text&list=1&pdf=missing');
    await userEvent.click(button('Back: Full text'));
    await SCREENS['full text']();
    expect(address()).toBe('?tab=screening&screeningTab=full_text');
  });

  it.each(['all_records', 'calibration'])('%s has the way back to the home', async (view) => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open(`screeningTab=${view}`);
    await userEvent.click(await screen.findByRole('button', {name: 'Back: Title & abstract'}));
    await SCREENS.home();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
    expect(screen.queryByRole('button', {name: /^Back/})).toBeNull();
  });

  it('the rows of the home open Setup and Methods in the panel', async () => {
    backend();
    open();
    await userEvent.click(await screen.findByRole('button', {name: /^Who decides/}));
    expect(await setupPanel()).toBeInTheDocument();
    expect(screen.queryByText('Draft methods')).toBeNull();
    await userEvent.click(button(/^Methods/));
    expect(await screen.findByRole('complementary', {name: 'Methods'})).toHaveTextContent('Draft methods');
  });
});

describe('ScreeningTab: Setup and the panel', () => {
  const PLACES: [Screen, string][] = [
    ['home', 'screeningTab=title_abstract'],
    ['queue', 'screeningTab=title_abstract&read=1'],
    ['record', 'screeningTab=second_look&article=art2'],
    ['all records', 'screeningTab=all_records'],
    ['second look', 'screeningTab=second_look'],
    ['duplicates', 'screeningTab=duplicates'],
    ['full text', 'screeningTab=full_text'],
    ['full-text list', 'screeningTab=full_text&list=1'],
    ['full-text queue', 'screeningTab=full_text&read=1'],
    ['full-text record', 'screeningTab=full_text&article=art3'],
    ['calibration', 'screeningTab=calibration'],
  ];

  it.each(PLACES)('Setup opens from %s, and the same button leaves it', async (shown, place) => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open(place);
    await SCREENS[shown]();
    expect(setupButton()).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(setupButton());
    expect(await setupPanel()).toBeInTheDocument();
    expect(await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).toBeInTheDocument();
    expect(setupButton()).toHaveAttribute('aria-pressed', 'true');
    // Calibration has no panel of its own to hold it.
    if (shown === 'calibration') await SCREENS.home();
    else await SCREENS[shown]();

    await userEvent.click(setupButton());
    await waitFor(() => expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull());
  });

  it.each(PLACES.filter(([shown]) => shown !== 'calibration'))(
    '%s has one panel toggle, and mod+Shift+B toggles once',
    async (shown, place) => {
      backend(config({...MANAGER, ...FULL_TEXT}));
      open(place);
      await SCREENS[shown]();
      const toggle = within(screen.getByTestId('toggles')).getByRole('button', {name: 'Toggle side panel'});
      expect(screen.getAllByRole('button', {name: 'Toggle side panel'})).toHaveLength(1);
      const before = toggle.getAttribute('aria-pressed');
      togglePanel();
      await waitFor(() => expect(toggle).not.toHaveAttribute('aria-pressed', before!));
      togglePanel();
      await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', before!));
    },
  );

  it('one panel, one toggle, one header on every full-text view', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    for (const [shown, place] of PLACES.filter(([, place]) => place.includes('full_text'))) {
      open(place);
      await SCREENS[shown]();
      expect(within(screen.getByTestId('toggles')).getAllByRole('button')).toHaveLength(1);
      expect(screen.getAllByRole('tablist')).toHaveLength(1);
      await userEvent.click(setupButton());
      await setupPanel();
      expect(screen.getAllByRole('button', {name: 'Toggle side panel'})).toHaveLength(1);
      expect(screen.getAllByRole('tab', {name: /^Full text/})).toHaveLength(1);
      cleanup();
    }
  });

  it('Setup opens as a panel over a full-text record, and its keys wait', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    let answers = 0;
    server.use(
      http.post('*/api/v1/screening/assignments/:assignmentId/decisions', () => {
        answers += 1;
        return HttpResponse.error();
      }),
    );
    open('screeningTab=full_text&read=1');
    await SCREENS['full-text queue']();
    await screen.findByRole('button', {name: /^Not retrieved/});
    await userEvent.click(setupButton());
    await setupPanel();
    await new Promise((resolve) => setTimeout(resolve, 400));
    press('n');
    expect(await SCREENS['full-text queue']()).toBeInTheDocument();
    expect(answers).toBe(0);
    await userEvent.click(setupButton());
    press('n');
    await waitFor(() => expect(answers).toBe(1));
  });

  it('Calibration has no toggle', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=calibration');
    await SCREENS.calibration();
    expect(within(screen.getByTestId('toggles')).queryByRole('button')).toBeNull();
  });

  it('? shows the keys of full text on its views', async () => {
    for (const place of ['full_text', 'full_text&list=1', 'full_text&read=1']) {
      backend();
      open(`screeningTab=${place}`);
      await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
      press('?', {shiftKey: true});
      expect(await screen.findByRole('complementary', {name: 'Keys'})).toHaveTextContent('Not retrieved');
      cleanup();
    }
  });

  it.each(['title_abstract', 'all_records', 'second_look', 'title_abstract&read=1'])(
    '? shows the keys on %s',
    async (place) => {
      backend();
      open(`screeningTab=${place}`);
      await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
      press('?', {shiftKey: true});
      expect(await screen.findByRole('complementary', {name: 'Keys'})).toBeInTheDocument();
    },
  );

  it.each<[Screen, string]>([
    ['home', 'title_abstract'],
    ['second look', 'second_look'],
  ])('%s: Enter in the open Setup does not press the button of the page', async (shown, view) => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open(`screeningTab=${view}`);
    await SCREENS[shown]();
    await screen.findByRole('button', {name: /Start|Continue/});
    await userEvent.click(setupButton());
    const setup = await setupPanel();
    await waitFor(() => expect(within(setup).getByRole('heading', {name: 'Setup'})).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(address()).toBe(`?tab=screening&screeningTab=${view}`);

    // Back on the page, the key is its button again.
    await userEvent.click(setupButton());
    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(address()).not.toBe(`?tab=screening&screeningTab=${view}`));
  });

  it('a panel that covers the page keeps the keys of the page behind it', async () => {
    const real = window.matchMedia;
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const list = real(query);
      return query.includes('799px') ? Object.assign(Object.create(list), {matches: true}) : list;
    });
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=all_records');
    const box = await screen.findByRole('checkbox', {name: 'Select Left to read'});
    await userEvent.click(setupButton());
    await setupPanel();
    await waitFor(() => expect(document.querySelector('main')).toHaveAttribute('inert'));
    press('x');
    expect(box).not.toBeChecked();
    media.mockRestore();
  });

  it('S and D wait while Setup is open in Duplicates', async () => {
    const state = backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=duplicates');
    await SCREENS.duplicates();
    await userEvent.click(setupButton());
    await setupPanel();
    expect(screen.getByText('Answer keys wait while Setup is open. Esc closes it.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 400));
    press('s');
    press('d');

    await userEvent.click(setupButton());
    press('d');
    await waitFor(() => expect(state.answers).toHaveLength(1));
    // An S or D pressed under Setup would have come first, and left no group for this one.
    expect(state.answers[0]).toMatchObject({same: [], different: ['b1']});
  });
});

describe('ScreeningTab: one live region', () => {
  it('is there on every view but Duplicates, whose own one speaks beside it', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open();
    await SCREENS.home();
    const region = document.querySelector('body > [role="status"]');
    expect(region).not.toBeNull();
    await userEvent.click(secondLookTab());
    await SCREENS['second look']();
    expect(document.querySelector('body > [role="status"]')).toBe(region);
  });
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
    ['home', 'title_abstract'],
    ['queue', 'title_abstract&read=1'],
    ['all records', 'all_records'],
    ['second look', 'second_look'],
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
    open();
    expect(await screen.findByText('Could not load the records')).toBeInTheDocument();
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
    await SCREENS.home();
    expect(calls.posts).toBe(1);
  });

  it('a member neither reads the duplicates nor asks for a check', async () => {
    backend();
    const {calls} = serveCheck('never');
    open();
    await SCREENS.home();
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
