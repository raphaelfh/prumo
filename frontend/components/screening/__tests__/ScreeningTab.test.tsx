/**
 * The Screening tab as the person meets it: the real tab, queue, panel, header slots and view
 * switch, for each address and role. Only the API is mocked. Real English copy.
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
  FULL_TEXT,
  NO_CHOICE,
  open,
  press,
  SCREENS,
  secondLookTab,
  setupButton,
  setupPanel,
  togglePanel,
} from '@/test/helpers/screeningTab';
import {HOME, keepTerms, serveTerms} from '@/test/helpers/keyTerms';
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

describe('ScreeningTab: Key terms', () => {
  const panel = () => screen.findByRole('complementary', {name: 'Key terms'});

  it('the home says how many the person has in use, and its row opens them', async () => {
    const terms = keepTerms();
    backend();
    open();
    await userEvent.click(await screen.findByRole('button', {name: /^Key terms 5 in use\./}));
    await userEvent.type(await screen.findByRole('textbox', {name: 'Add a term'}), 'ward{Enter}');
    expect(await screen.findByRole('button', {name: /^Key terms 6 in use\./})).toBeInTheDocument();
    expect(within(await panel()).getByRole('heading', {name: '1 Adults'})).toBeInTheDocument();
    await waitFor(() => expect(terms.added).toEqual([{assignmentId: HOME, body: {text: 'ward', criterion_id: 'c1'}}]));
  });

  it('the AI suggests there too, at the address of the project, and the row does not say so', async () => {
    keepTerms();
    const asked: unknown[] = [];
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/term-suggestions', ({params}) => {
        asked.push(params.projectId);
        return ok({
          answer_first: false,
          model: 'Model X',
          engine_token: 'tok',
          engine_problem: null,
          missing: null,
          run: {
            id: 'r1',
            request_id: 'q1',
            status: 'done',
            error_code: null,
            model: 'Model X',
            candidates: [
              {index: 0, text: 'ward', criterion_id: 'c1', criterion_text: 'Adults', side: 'include', reason: '', count: 2},
            ],
          },
        });
      }),
    );
    backend();
    open();
    const row = await screen.findByRole('button', {name: /^Key terms 5 in use\.$/});
    expect(asked).toEqual([]);
    await userEvent.click(row);
    expect(await screen.findByRole('button', {name: 'Use, “ward”'})).toBeInTheDocument();
    expect(asked).toHaveLength(1);
    expect(row).toHaveTextContent(/5 in use\.$/);
  });

  it('an API without them has no row', async () => {
    backend();
    open();
    await SCREENS.home();
    await screen.findByRole('button', {name: /^Methods/});
    expect(screen.queryByRole('button', {name: /^Key terms/})).toBeNull();
  });

  it.each([
    ['home', ''],
    ['all records', 'screeningTab=all_records'],
    ['second look', 'screeningTab=second_look'],
    ['full text', 'screeningTab=full_text'],
    ['full-text list', 'screeningTab=full_text&list=1'],
  ] as [Screen, string][])('W opens and closes them from %s', async (shown, place) => {
    const {asked} = serveTerms();
    backend();
    open(place);
    await SCREENS[shown]();
    press('w');
    expect(within(await panel()).getByRole('heading', {level: 2})).toHaveFocus();
    await screen.findByRole('textbox', {name: 'Add a term'});
    expect(new Set(asked)).toEqual(new Set([HOME]));
    press('w');
    expect(button('Toggle side panel')).toHaveAttribute('aria-pressed', 'false');
  });

  it('a list asks for them only once they are open', async () => {
    const {asked} = serveTerms();
    backend();
    open('screeningTab=all_records');
    await SCREENS['all records']();
    expect(asked).toEqual([]);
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
