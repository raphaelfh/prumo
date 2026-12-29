/**
 * The Screening tab as the person meets it: the real tab, queue, panel, header slots and view
 * switch, for each address and role. Only the API is mocked. Real English copy.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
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
  FULL_TEXT,
  navigate,
  NO_CHOICE,
  open,
  press,
  SCREENS,
  secondLookTab,
  setupButton,
  setupPanel,
  togglePanel,
} from '@/test/helpers/screeningTab';
import {group} from '@/test/helpers/duplicateGroups';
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
    expect(await screen.findByRole('heading', {name: 'No records yet'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Import records'})).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(address()).toBe(`?tab=screening&${HOME}`);
  });

  it('a record that is gone is said where the page went back to', async () => {
    backend();
    open('screeningTab=second_look&article=gone&status=all');
    expect(await SCREENS['to resolve']()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=second_look'));
    const said = screen.getAllByText('That record is no longer here, or you may not open it.');
    expect(said.filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
    expect(said).toHaveLength(2);
  });
});

describe('ScreeningTab: opened with no view named', () => {
  const BARE = '?tab=screening';
  const manager = () => backend(config({...MANAGER, ...FULL_TEXT}));
  const selectedTab = () => screen.getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true');
  function hold(state: ReturnType<typeof backend>) {
    let release = () => {};
    state.holdCheck = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => release();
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

describe('ScreeningTab: how a list was left', () => {
  const field = () => screen.getByPlaceholderText('Search records…');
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

describe('ScreeningTab: Key terms', () => {
  const panel = () => screen.findByRole('complementary', {name: 'Key terms'});

  const openSetup = async () => {
    await SCREENS.list();
    await userEvent.click(setupButton());
    return within(await setupPanel());
  };

  it('Setup says how many the person has in use, and opens them', async () => {
    const terms = keepTerms();
    backend();
    open();
    const setup = await openSetup();
    expect(await setup.findByText('5 in use.')).toBeInTheDocument();
    await userEvent.click(setup.getByRole('button', {name: /key terms/i}));
    await userEvent.type(await screen.findByRole('textbox', {name: 'Add a term'}), 'ward{Enter}');
    expect(within(await panel()).getByRole('heading', {name: '1 Adults'})).toBeInTheDocument();
    await waitFor(() => expect(terms.added).toEqual([{assignmentId: HOME, body: {text: 'ward', criterion_id: 'c1'}}]));
    await userEvent.click(setupButton());
    expect(await within(await setupPanel()).findByText('6 in use.')).toBeInTheDocument();
  });

  it('the AI suggests there too, at the address of the project, and only once they are open', async () => {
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
    const setup = await openSetup();
    await setup.findByText('5 in use.');
    expect(asked).toEqual([]);
    press('w');
    expect(await screen.findByRole('button', {name: 'Use, “ward”'})).toBeInTheDocument();
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['list', ''],
    ['every record', 'screeningTab=title_abstract&show=all'],
    ['to resolve', 'screeningTab=second_look'],
    ['full text', 'screeningTab=full_text'],
    ['every full text', 'screeningTab=full_text&show=all'],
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
    open('screeningTab=title_abstract&show=all');
    await SCREENS['every record']();
    expect(asked).toEqual([]);
  });
});

describe('ScreeningTab: Setup and the panel', () => {
  const PLACES: [Screen, string][] = [
    ['list', 'screeningTab=title_abstract'],
    ['queue', 'screeningTab=title_abstract&read=1'],
    ['record', 'screeningTab=second_look&article=art2'],
    ['every record', 'screeningTab=title_abstract&show=all'],
    ['to resolve', 'screeningTab=second_look'],
    ['duplicates', 'screeningTab=duplicates'],
    ['full text', 'screeningTab=full_text'],
    ['every full text', 'screeningTab=full_text&show=all'],
    ['full-text queue', 'screeningTab=full_text&read=1'],
    ['full-text record', 'screeningTab=full_text&article=art3'],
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
    await SCREENS[shown]();

    await userEvent.click(setupButton());
    await waitFor(() => expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull());
  });

  it.each(PLACES)(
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

  it('? shows the keys of full text on its views', async () => {
    for (const place of ['full_text', 'full_text&show=all', 'full_text&read=1']) {
      backend();
      open(`screeningTab=${place}`);
      await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
      press('?', {shiftKey: true});
      expect(await screen.findByRole('complementary', {name: 'Keys'})).toHaveTextContent('Not retrieved');
      cleanup();
    }
  });

  it.each(['title_abstract', 'title_abstract&show=all', 'second_look', 'title_abstract&read=1'])(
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
    ['list', 'title_abstract'],
    ['to resolve', 'second_look'],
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
    open('screeningTab=title_abstract&show=all');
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
