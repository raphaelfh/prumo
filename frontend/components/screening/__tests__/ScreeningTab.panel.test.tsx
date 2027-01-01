/**
 * The right panel of the Screening tab: Key terms and Setup. The real tab, as in `ScreeningTab.test.tsx`;
 * only the API is mocked. Real English copy.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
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

import {config, MANAGER, ok} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {
  address,
  backend,
  button,
  FULL_TEXT,
  leave,
  open,
  POLICY_URL,
  press,
  SCREENS,
  setupButton,
  setupPanel,
  togglePanel,
} from '@/test/helpers/screeningTab';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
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

describe('ScreeningTab: a choice in Setup that is not saved', () => {
  const choose = async () => {
    await SCREENS.list();
    await userEvent.click(setupButton());
    await userEvent.click(within(await setupPanel()).getAllByRole('radio', {name: /^Two people decide/})[0]);
  };
  const question = () => screen.findByRole('alertdialog');

  it('before anything is chosen, leaving asks nothing', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await SCREENS.list();
    await userEvent.click(setupButton());
    await within(await setupPanel()).findAllByRole('radio', {name: /^Two people decide/});
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });

  it('asks before another section, and Save and leave saves it', async () => {
    const saves: unknown[] = [];
    backend(config({...MANAGER, ...FULL_TEXT}));
    server.use(
      http.put(POLICY_URL, async ({request}) => {
        saves.push(await request.json());
        return ok({title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true});
      }),
    );
    open('screeningTab=title_abstract');
    await choose();
    await waitFor(() => expect(useLeaveGuardStore.getState().pages[0]?.canSave()).toBe(true));
    act(() => leave('/projects/p1?tab=articles'));
    await userEvent.click(within(await question()).getByRole('button', {name: 'Save and leave'}));
    expect(await screen.findByText('Another section')).toBeInTheDocument();
    expect(saves).toMatchObject([{title_abstract: 'two_people'}]);
  });

  it('another view of Screening keeps it and asks nothing', async () => {
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await choose();
    act(() => leave('/projects/p1?tab=screening&screeningTab=duplicates'));
    await waitFor(() => expect(address()).toContain('duplicates'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(useLeaveGuardStore.getState().pages).toHaveLength(1));
    act(() => leave('/projects/p1?tab=articles'));
    expect(await question()).toBeInTheDocument();
    expect(address()).toContain('duplicates');
  });

  it.each([
    ['stored', true],
    ['refused', false],
  ] as const)('a save that is %s after the view changed is told, and a stored one leaves nothing to ask', async (_name, isStored) => {
    let answer = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    backend(config({...MANAGER, ...FULL_TEXT}));
    server.use(
      http.put(POLICY_URL, async () => {
        await held;
        return isStored
          ? ok({title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true})
          : HttpResponse.json({ok: false, error: {code: 'FAILED', message: 'x'}}, {status: 500});
      }),
    );
    open('screeningTab=title_abstract');
    await choose();
    const save = within(await setupPanel()).getByRole('button', {name: 'Save'});
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    act(() => leave('/projects/p1?tab=screening&screeningTab=duplicates'));
    await waitFor(() => expect(address()).toContain('duplicates'));
    await waitFor(() => expect(useLeaveGuardStore.getState().pages).toHaveLength(1));
    answer();
    await waitFor(() => expect(isStored ? toast.success : toast.error).toHaveBeenCalledOnce());
    await waitFor(() => expect(useLeaveGuardStore.getState().pages).toHaveLength(isStored ? 0 : 1));
  });
});
