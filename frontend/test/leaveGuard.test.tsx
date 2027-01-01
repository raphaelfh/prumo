/**
 * The leave guard as one table: every exit the shells offer, by what would be lost, from each kind
 * of route. The real App is mounted (its routes, AppShell, RunWorkspaceShell, AuthProvider); only the
 * page bodies and the network are stand-ins.
 *
 * Unsaved edits belong to a page: leaving it asks. Start-box text is kept in memory per project:
 * only signing out and closing the tab lose it, from any route. So it is with a screening answer that
 * is not stored yet.
 */
import {QueryClient} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({
  session: null as null | {user: {id: string}},
  error: null as null | Error,
  signOuts: 0,
  emit: (_event: string, _session: unknown): void => undefined,
}));
/** The stand-in Protocol page: `edit(true)` holds unsaved edits, `edit(false)` is a finished save. */
const page = vi.hoisted(() => ({
  edit: (_dirty: boolean): void => undefined,
  /** Edits in a second part of the page, with a guard of its own. */
  editAside: (_dirty: boolean): void => undefined,
  rewrite: (): void => undefined,
  /** While set, the page can save: the test answers for the server. */
  save: null as null | (() => Promise<'saved' | {goTo: () => void}>),
}));
/** While set, the settings page's code is still on its way. */
const settingsCode = vi.hoisted(() => ({loading: null as null | Promise<void>}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (callback: typeof auth.emit) => {
        auth.emit = callback;
        return {data: {subscription: {unsubscribe: () => undefined}}};
      },
      getSession: async () => ({data: {session: auth.session}, error: null}),
      signOut: async () => {
        auth.signOuts += 1;
        if (auth.error) return {error: auth.error};
        auth.session = null;
        auth.emit('SIGNED_OUT', null);
        return {error: null};
      },
    },
  },
}));
vi.mock('@/pages/ProjectView', async () => {
  const {useState} = await import('react');
  const {useNavigate} = await import('react-router');
  const {useLeaveGuard} = await import('@/hooks/useLeaveGuard');
  const {useShellLocation} = await import('@/hooks/useShellLocation');
  function Protocol() {
    'use no memo'; // hands its setter to the test
    const [dirty, setDirty] = useState(false);
    page.edit = setDirty;
    const [dirtyAside, setDirtyAside] = useState(false);
    page.editAside = setDirtyAside;
    const stays = (to: string) => to.startsWith('/projects/p1?tab=protocol');
    const move = useLeaveGuard(dirty, stays, {save: page.save ?? undefined});
    useLeaveGuard(dirtyAside, stays, {save: page.save ?? undefined});
    const [row, setRow] = useState(1);
    return (
      <>
        <button type="button">on protocol</button>
        <button type="button">the reason</button>
        <button type="button" onClick={() => move(() => setRow(row + 1))}>{`row ${row}`}</button>
      </>
    );
  }
  function ProjectView() {
    'use no memo'; // hands its rewrite to the test
    const {activeSection} = useShellLocation();
    const navigate = useNavigate();
    // The same section written another way, over the same history entry.
    page.rewrite = () => navigate(`/projects/p1?tab=${activeSection}&from=link`, {replace: true});
    return activeSection === 'protocol' ? <Protocol /> : <button type="button">{`on ${activeSection}`}</button>;
  }
  return {default: ProjectView};
});
vi.mock('@/pages/ExtractionFullScreen', () => ({default: () => <button type="button">on run</button>}));
vi.mock('@/pages/Dashboard', () => ({default: () => <p>on hub</p>}));
vi.mock('@/pages/UserSettings', async () => {
  const {use} = await import('react');
  function UserSettings() {
    if (settingsCode.loading) use(settingsCode.loading);
    return <p>on settings page</p>;
  }
  return {default: UserSettings};
});
vi.mock('@/pages/Auth', () => ({default: () => <p>on auth</p>}));
vi.mock('@/hooks/useNavigation', () => ({
  useUserProfile: () => ({user: {name: 'Raphael', email: 'r@x.dev', initials: 'R'}, isLoading: false}),
}));
vi.mock('@/components/navigation/NotificationCenter', () => ({NotificationCenter: () => null}));
vi.mock('@/components/feedback/FeedbackButton', () => ({FeedbackButton: () => null}));
vi.mock('@/hooks/useProjectsQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useProjectsQuery')>()),
  useProjectsQuery: () => ({
    data: [
      {id: 'p1', name: 'Alpha', is_active: true},
      {id: 'p2', name: 'Beta', is_active: true},
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(async () => ({ok: true, data: {projectId: 'new-1'}})),
}));

import App from '@/App';
import {layout} from '@/lib/copy/layout';
import {newProject} from '@/lib/copy/newProject';
import {protocolStart} from '@/lib/copy/protocolStart';
import {modifierKey} from '@/lib/platform';
import {ApiError} from '@/integrations/api/client';
import {createAnswerQueue, type AnswerQueue} from '@/lib/screening/answerQueue';
import {answerQueueOf, anyUnsavedAnswer, clearAnswerQueues} from '@/lib/screening/answerQueues';
import {createProject} from '@/services/projectsService';
import type {ScreeningAssignmentRead, ScreeningPhase} from '@/services/screeningService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {clearAllStartText, keepStartText, startTextOf, takeArrival} from '@/stores/protocolStartText';

const MOD = modifierKey() === 'metaKey' ? 'Meta' : 'Control';
const TEXT = 'Do statins help?';

const PLACES = {
  protocol: {path: '/projects/p1?tab=protocol', body: 'on protocol'},
  overview: {path: '/projects/p1?tab=overview', body: 'on overview'},
  run: {path: '/projects/p1/extraction/a1', body: 'on run'},
};
type Place = keyof typeof PLACES;
type Held = 'nothing' | 'edits' | 'text' | 'edits and text' | 'answer' | 'edits and answer' | 'text and answer';
type Loss = Exclude<Held, 'nothing'> | null;

const EDITS = 'Your unsaved edits on this page will be lost.';
const START_TEXT = 'The text you typed for a new project or protocol is not saved and will be lost.';
const ANSWER = 'An answer you gave in Screening is not saved yet and will be lost.';
const WORDING: Record<Exclude<Loss, null>, string> = {
  edits: EDITS,
  text: START_TEXT,
  answer: ANSWER,
  'edits and answer': `${EDITS} ${ANSWER}`,
  'text and answer': `${START_TEXT} ${ANSWER}`,
  'edits and text': 'Your unsaved edits on this page, and the text you typed for a new project or protocol, will be lost.',
};

const url = () => window.location.pathname + window.location.search;
const questions = () => screen.queryAllByRole('alertdialog');
const answer = async (name: string) =>
  userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name}));
const body = (place: Place) => screen.getByText(PLACES[place].body);
const userMenu = () => screen.getByRole('button', {name: /Raphael/});
const switcher = () => screen.getAllByRole('button').find((button) => button.getAttribute('aria-keyshortcuts') === 'G S')!;

/** Whether the browser would ask about a closing or reloading tab. */
const closingAsks = () => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** A screening answer on its way to the server. */
const answering = {saved: (): void => undefined, refused: (): void => undefined, sent: 0};
function holdAnswer(phase: ScreeningPhase = 'title_abstract'): AnswerQueue {
  const queue = answerQueueOf('u1', 'p1', phase, () =>
    createAnswerQueue({
      send: (id) => {
        answering.sent += 1;
        return new Promise((resolve, reject) => {
          answering.refused = () => reject(new ApiError('SCREENING_REVIEWER_CAP', 'x', 409));
          answering.saved = () => resolve({id, my_decision: {id: 'd1'}} as ScreeningAssignmentRead);
        });
      },
      check: () => new Promise(() => undefined),
      undo: () => new Promise(() => undefined),
      rule: () => new Promise(() => undefined),
      now: () => Date.now(),
      wrote: () => undefined,
      readList: () => undefined,
      ended: () => undefined,
    }),
  );
  const record = (id: string, rank: number) => ({id, articleId: id, name: id, rank, order: null, awaitsMe: true, queued: true});
  queue.list({records: [record('a1', 1), record('a2', 2), record('a3', 3)], order: null, undoable: null, started: true, begun: queue.mark()});
  queue.answer('a1', {decision: 'include'});
  return queue;
}

async function mount(place: Place, held: Held) {
  window.history.pushState({}, '', PLACES[place].path);
  render(<App />);
  await screen.findByText(PLACES[place].body);
  // The run shell starts with its sidebar folded: open it, as a person who wants to leave does.
  if (place === 'run') await userEvent.keyboard(`{${MOD}>}b{/${MOD}}`);
  act(() => {
    if (held.includes('text')) keepStartText('p1', TEXT);
    if (held.includes('edits')) page.edit(true);
    if (held.includes('answer')) holdAnswer();
  });
}

interface Exit {
  name: string;
  go: (place: Place) => Promise<unknown>;
  /** Where focus belongs after "Keep editing". */
  asker: (place: Place) => HTMLElement;
  lands: string;
}

const fromKeys = (name: string, keys: string, lands: string): Exit => ({
  name,
  go: (place) => {
    body(place).focus();
    return userEvent.keyboard(keys);
  },
  asker: body,
  lands,
});
const fromMenu = (name: string, trigger: () => HTMLElement, item: string | RegExp, lands: string): Exit => ({
  name,
  go: async () => {
    await userEvent.click(trigger());
    await userEvent.click(await screen.findByRole('menuitem', {name: item}));
  },
  asker: trigger,
  lands,
});
const rail = () => screen.getByRole('button', {name: 'Articles'});

const CREATE: Exit = {
  name: 'switcher: a project just created',
  go: async () => {
    await userEvent.click(switcher());
    await userEvent.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
    await userEvent.click(await screen.findByRole('button', {name: newProject.records}));
    await userEvent.type(screen.getByRole('textbox', {name: newProject.nameLabel}), 'New');
    await userEvent.click(screen.getByRole('button', {name: newProject.create}));
  },
  asker: switcher, // the form that asked is gone: the project exists
  lands: '/projects/new-1',
};

const SHARED_MOVES: Exit[] = [
  {name: 'rail item', go: () => userEvent.click(rail()), asker: rail, lands: '/projects/p1?tab=articles'},
  fromKeys('mod+,', `{${MOD}>},{/${MOD}}`, '/settings'),
  fromMenu('switcher: another project', switcher, /Beta/, '/projects/p2'),
  fromMenu('switcher: back to projects', switcher, layout.backToProjects, '/'),
  CREATE,
  fromMenu('user menu: Settings', userMenu, /Settings/, '/settings'),
  fromMenu('user menu: Projects', userMenu, layout.backToProjects, '/'),
];
const MOVES: Record<Place, Exit[]> = {
  protocol: [
    ...SHARED_MOVES,
    fromKeys('G A', 'ga', '/projects/p1?tab=articles'),
    fromKeys('G H', 'gh', '/'),
  ],
  overview: SHARED_MOVES,
  run: SHARED_MOVES,
};
const SIGN_OUTS: Exit[] = [
  fromMenu('user menu: Sign out', userMenu, /Sign out/, '/auth'),
  fromKeys('mod+shift+Q', `{${MOD}>}{Shift>}q{/Shift}{/${MOD}}`, '/auth'),
];

const STATES: Array<{place: Place; held: Held; moving: Loss; signingOut: Loss}> = [
  {place: 'protocol', held: 'nothing', moving: null, signingOut: null},
  {place: 'protocol', held: 'edits', moving: 'edits', signingOut: 'edits'},
  {place: 'protocol', held: 'text', moving: null, signingOut: 'text'},
  {place: 'protocol', held: 'edits and text', moving: 'edits', signingOut: 'edits and text'},
  {place: 'overview', held: 'nothing', moving: null, signingOut: null},
  {place: 'overview', held: 'text', moving: null, signingOut: 'text'},
  {place: 'run', held: 'nothing', moving: null, signingOut: null},
  {place: 'run', held: 'text', moving: null, signingOut: 'text'},
  {place: 'protocol', held: 'edits and answer', moving: 'edits', signingOut: 'edits and answer'},
  {place: 'overview', held: 'answer', moving: null, signingOut: 'answer'},
  {place: 'overview', held: 'text and answer', moving: null, signingOut: 'text and answer'},
  {place: 'run', held: 'answer', moving: null, signingOut: 'answer'},
];

const CASES = STATES.flatMap(({place, held, moving, signingOut}) => [
  ...MOVES[place].map((exit) => ({exit, place, held, loses: moving})),
  ...SIGN_OUTS.map((exit) => ({exit, place, held, loses: signingOut})),
]).map((row) => ({...row, title: `${row.place} holding ${row.held}, ${row.exit.name}: ${row.loses ? `asks about ${row.loses}` : 'does not ask'}`}));

beforeEach(() => {
  localStorage.clear();
  clearAllStartText();
  clearAnswerQueues();
  answering.sent = 0;
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  auth.session = {user: {id: 'u1'}};
  auth.error = null;
  auth.signOuts = 0;
  settingsCode.loading = null;
  page.save = null;
});

describe('leave guard: exits by what would be lost', () => {
  it.each(CASES)('$title', async ({exit, place, held, loses}) => {
    await mount(place, held);
    const start = url();

    await exit.go(place);
    if (loses !== null) {
      expect(await screen.findByRole('alertdialog')).toHaveTextContent(WORDING[loses]);
      expect(questions()).toHaveLength(1);
      expect([url(), auth.signOuts]).toEqual([start, 0]);

      await answer(layout.leaveStay);
      await waitFor(() => expect(questions()).toHaveLength(0));
      await waitFor(() => expect(exit.asker(place)).toHaveFocus());
      expect([url(), auth.signOuts]).toEqual([start, 0]);

      await exit.go(place);
      await answer(layout.leaveConfirm);
    }

    await waitFor(() => expect(url()).toBe(exit.lands));
    await waitFor(() => expect(questions()).toHaveLength(0));
    const signedOut = exit.lands === '/auth';
    expect(auth.signOuts).toBe(signedOut ? 1 : 0);
    // Moving keeps the text and the answer, signing out empties both stores; nothing else is left guarded.
    expect(startTextOf('p1')).toBe(held.includes('text') && !signedOut ? TEXT : '');
    expect(anyUnsavedAnswer()).toBe(held.includes('answer') && !signedOut);
    expect(closingAsks()).toBe((held.includes('text') || held.includes('answer')) && !signedOut);
  });

  it.each(STATES)('$place holding $held: closing the tab', async ({place, held}) => {
    await mount(place, held);
    expect(closingAsks()).toBe(held !== 'nothing');
  });

  it.each(['gp', 'gf'])('another view of the same page never asks: %s', async (keys) => {
    await mount('protocol', 'edits and text');
    body('protocol').focus();
    await userEvent.keyboard(keys);
    expect(questions()).toHaveLength(0);
    expect(closingAsks()).toBe(true);
  });
});

describe('leave guard: while the question is open', () => {
  const [, signOut] = SIGN_OUTS;
  const move = SHARED_MOVES[0];
  const ask = async (exit: Exit, place: Place) => {
    await exit.go(place);
    return screen.findByRole('alertdialog');
  };
  const back = async () => {
    await act(async () => window.history.back());
  };
  /** Long enough for anything still waiting to run. */
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

  it.each([
    {exit: move, held: 'edits' as const},
    {exit: move, held: 'edits and text' as const},
    {exit: signOut, held: 'edits' as const},
  ])('$exit.name holding $held runs once the page saved its edits', async ({exit, held}) => {
    await mount('protocol', held);
    await ask(exit, 'protocol');
    act(() => page.edit(false));
    await waitFor(() => expect(url()).toBe(exit.lands));
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(auth.signOuts).toBe(exit === signOut ? 1 : 0);
  });

  it('a save does not sign out while start text would still be lost: the question says what is left', async () => {
    await mount('protocol', 'edits and text');
    await ask(signOut, 'protocol');
    act(() => page.edit(false));
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(WORDING.text);

    await answer(layout.leaveConfirm);
    await waitFor(() => expect(url()).toBe('/auth'));
    expect(startTextOf('p1')).toBe('');
  });

  it('a sign-out that asked about an answer runs once the answer is stored', async () => {
    await mount('overview', 'answer');
    await ask(signOut, 'overview');
    await act(async () => answering.saved());
    await waitFor(() => expect(url()).toBe('/auth'));
    expect(auth.signOuts).toBe(1);
  });

  it.each(['title_abstract', 'full_text'] as const)('signing out and closing the window ask for an answer of %s', async (phase) => {
    await mount('overview', 'nothing');
    expect(closingAsks()).toBe(false);
    act(() => void holdAnswer(phase));
    expect(closingAsks()).toBe(true);
    await ask(signOut, 'overview');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(ANSWER);
    await act(async () => answering.saved());
    await waitFor(() => expect(url()).toBe('/auth'));
  });

  it('an answer refused meanwhile is said before the person leaves', async () => {
    await mount('overview', 'answer');
    await ask(signOut, 'overview');
    await act(async () => answering.refused());
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('a1: This record already has all its reviewers.');
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(ANSWER);

    await answer(layout.leaveConfirm);
    await waitFor(() => expect(url()).toBe('/auth'));
  });

  it('…also when the next answer is stored after it, and when the page saves its edits', async () => {
    await mount('protocol', 'edits');
    act(() => void holdAnswer().answer('a2', {decision: 'include'}));
    await ask(signOut, 'protocol');
    await act(async () => answering.refused());
    await act(async () => answering.saved());
    expect(anyUnsavedAnswer()).toBe(false);
    act(() => page.edit(false));
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('a1: This record already has all its reviewers.');

    await answer(layout.leaveStay);
    await waitFor(() => expect(questions()).toHaveLength(0));
    // It was read: the next sign-out does not ask.
    await signOut.go('protocol');
    await waitFor(() => expect(auth.signOuts).toBe(1));
  });

  it('…unless start text would still be lost: the question says what is left', async () => {
    await mount('overview', 'text and answer');
    await ask(signOut, 'overview');
    await act(async () => answering.saved());
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(START_TEXT);
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(ANSWER);
  });

  it('a page that saved its edits does not sign out over an answer', async () => {
    await mount('protocol', 'edits and answer');
    await ask(signOut, 'protocol');
    act(() => page.edit(false));
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(ANSWER);
  });

  it('another account ends the queue: the waiting answer is never sent', async () => {
    await mount('overview', 'nothing');
    act(() => void holdAnswer().answer('a2', {decision: 'include'}));
    await act(async () => auth.emit('SIGNED_IN', {user: {id: 'u2'}}));
    expect(anyUnsavedAnswer()).toBe(false);
    await act(async () => answering.saved());
    await settle();
    expect(answering.sent).toBe(1);
  });

  it.each([
    {from: 'protocol' as const, held: 'edits' as const, to: 'overview' as const},
    {from: 'overview' as const, held: 'text' as const, to: 'protocol' as const},
    {from: 'run' as const, held: 'text' as const, to: 'protocol' as const},
  ])('is forgotten when Back leaves $from for $to, whatever mounts there', async ({from, held, to}) => {
    window.history.pushState({}, '', PLACES[to].path);
    await mount(from, held);
    await ask(signOut, from);
    await back();
    await screen.findByText(PLACES[to].body);
    await waitFor(() => expect(questions()).toHaveLength(0));
    if (to === 'protocol') {
      act(() => page.edit(true));
      act(() => page.edit(false));
    }
    await settle();
    expect(auth.signOuts).toBe(0);
    expect(startTextOf('p1')).toBe(held === 'text' ? TEXT : '');
    // Not stuck either: the next exit works.
    await userEvent.click(rail());
    await waitFor(() => expect(url()).toBe(move.lands));
  });

  it.each(['text', 'answer'] as const)('is forgotten when the session ends by itself, holding %s', async (held) => {
    await mount('overview', held);
    await ask(signOut, 'overview');
    await act(async () => auth.emit('SIGNED_OUT', null));
    await screen.findByText('on auth');
    await waitFor(() => expect(questions()).toHaveLength(0));
    await settle();
    expect(auth.signOuts).toBe(0);
  });

  it.each([
    {place: 'overview' as const, held: 'text' as const},
    {place: 'overview' as const, held: 'answer' as const},
    {place: 'protocol' as const, held: 'edits' as const},
  ])('is forgotten when another account takes over $place, holding $held', async ({place, held}) => {
    await mount(place, held);
    await ask(signOut, place);
    await act(async () => auth.emit('SIGNED_IN', {user: {id: 'u2'}}));
    await waitFor(() => expect(questions()).toHaveLength(0));
    await settle();
    expect(auth.signOuts).toBe(0);
    await signOut.go(place);
    await waitFor(() => expect(auth.signOuts).toBe(1));
  });

  it('a second exit, a project created meanwhile, does not take over the question', async () => {
    let finish = (_result: Awaited<ReturnType<typeof createProject>>): void => undefined;
    vi.mocked(createProject).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await mount('protocol', 'edits');
    await CREATE.go('protocol');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await ask(move, 'protocol');
    await act(async () => finish({ok: true, data: {projectId: 'new-1'}}));
    await settle();
    await answer(layout.leaveStay);
    await waitFor(() => expect(rail()).toHaveFocus());

    await ask(move, 'protocol');
    await answer(layout.leaveConfirm);
    await waitFor(() => expect(url()).toBe(move.lands));
  });

  it.each(['protocol', 'run'] as const)('a failed sign-out from %s says so and leaves everything guarded', async (place) => {
    const failed = vi.spyOn(toast, 'error').mockClear();
    auth.error = new Error('network');
    await mount(place, place === 'protocol' ? 'edits and text' : 'text');
    const start = url();
    await ask(signOut, place);
    await answer(layout.leaveConfirm);
    await waitFor(() => expect(failed).toHaveBeenCalledWith(layout.signOutFailed));
    expect(url()).toBe(start);
    expect(startTextOf('p1')).toBe(TEXT);
    expect(closingAsks()).toBe(true);
    await ask(signOut, place);
    if (place === 'run') return;
    await answer(layout.leaveStay);
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(await ask(move, place)).toHaveTextContent(WORDING.edits);
  });
});

describe('leave guard: a page that can save', () => {
  const [, signOut] = SIGN_OUTS;
  const move = SHARED_MOVES[0];
  /** The answers of the server to one save each, given by the test. */
  const server = {saves: 0, answer: (_outcome: 'saved' | {goTo: () => void}): void => undefined};
  const button = (name: string) => within(screen.getByRole('alertdialog')).getByRole('button', {name});
  const reason = () => screen.getByRole('button', {name: 'the reason', hidden: true});
  const goTo = () => reason().focus();

  beforeEach(() => {
    server.saves = 0;
    page.save = () => {
      server.saves += 1;
      return new Promise((resolve) => {
        server.answer = resolve;
      });
    };
  });

  it.each([move, signOut])('$name: Save and leave saves first, and leaves once it is saved', async (exit) => {
    await mount('protocol', 'edits');
    const start = url();
    await exit.go('protocol');
    await answer(layout.leaveSave);

    // On its way: the question stands, one save was sent, and a second press sends no other.
    expect(button(layout.leaveSaving)).toBeDisabled();
    expect(button(layout.leaveConfirm)).toBeDisabled();
    expect([server.saves, url(), auth.signOuts]).toEqual([1, start, 0]);

    await act(async () => {
      page.edit(false);
      server.answer('saved');
    });
    await waitFor(() => expect(url()).toBe(exit.lands));
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(auth.signOuts).toBe(exit === signOut ? 1 : 0);
  });

  it('a save that does not go through keeps the person here, at the reason, with the edits still guarded', async () => {
    await mount('protocol', 'edits');
    const start = url();
    await move.go('protocol');
    await answer(layout.leaveSave);
    await act(async () => server.answer({goTo}));

    await waitFor(() => expect(questions()).toHaveLength(0));
    await waitFor(() => expect(reason()).toHaveFocus());
    expect(url()).toBe(start);
    expect(closingAsks()).toBe(true);

    // It is asked anew, and may leave without saving then.
    await move.go('protocol');
    await answer(layout.leaveConfirm);
    await waitFor(() => expect(url()).toBe(move.lands));
  });

  it('Keep editing while it saves: the save lands, and nobody is moved', async () => {
    await mount('protocol', 'edits');
    const start = url();
    await move.go('protocol');
    await answer(layout.leaveSave);
    await answer(layout.leaveStay);
    await act(async () => {
      page.edit(false);
      server.answer('saved');
    });
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(url()).toBe(start);
  });

  it('start text that signing out would lose too is asked about after the save', async () => {
    await mount('protocol', 'edits and text');
    await signOut.go('protocol');
    await answer(layout.leaveSave);
    await act(async () => {
      page.edit(false);
      server.answer('saved');
    });

    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(WORDING.text));
    expect(within(screen.getByRole('alertdialog')).queryByRole('button', {name: layout.leaveSave})).toBeNull();
    expect(button(layout.leaveConfirm)).toBeEnabled();
    expect(auth.signOuts).toBe(0);
  });

  it('two parts of a page hold edits: both are saved before it leaves', async () => {
    await mount('protocol', 'edits');
    act(() => page.editAside(true));
    const start = url();
    await move.go('protocol');
    await answer(layout.leaveSave);
    await act(async () => {
      page.edit(false);
      server.answer('saved');
    });
    expect([server.saves, url()]).toEqual([2, start]);
    await act(async () => {
      page.editAside(false);
      server.answer('saved');
    });
    await waitFor(() => expect(url()).toBe(move.lands));
  });

  it('a move inside the page asks about its own edits, and runs at once without any', async () => {
    await mount('protocol', 'nothing');
    await userEvent.click(screen.getByRole('button', {name: 'row 1'}));
    act(() => page.edit(true));

    await userEvent.click(screen.getByRole('button', {name: 'row 2'}));
    await answer(layout.leaveStay);
    await waitFor(() => expect(screen.getByRole('button', {name: 'row 2'})).toHaveFocus());

    await userEvent.click(screen.getByRole('button', {name: 'row 2'}));
    await answer(layout.leaveSave);
    await act(async () => {
      page.edit(false);
      server.answer('saved');
    });
    expect(await screen.findByRole('button', {name: 'row 3'})).toBeInTheDocument();
  });
});

describe('leave guard: a new project from the sidebar', () => {
  const IDEA = 'Does exercise help back pain?';
  const newFromSidebar = async () => {
    await userEvent.click(switcher());
    await userEvent.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
    await userEvent.type(await screen.findByRole('textbox', {name: protocolStart.label}), IDEA);
  };
  const draftWithEdits = async () => {
    await mount('protocol', 'edits');
    await newFromSidebar();
    await userEvent.click(screen.getByRole('button', {name: protocolStart.draft}));
  };

  it('a draft asked for from a page with edits: Keep editing leaves the text in the new project and starts nothing', async () => {
    await draftWithEdits();

    await answer(layout.leaveStay);

    await waitFor(() => expect(switcher()).toHaveFocus());
    expect(url()).toBe(PLACES.protocol.path);
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(takeArrival('new-1', 'draft')).toBe(false);
  });

  it('…and Leave opens the new protocol to draft', async () => {
    await draftWithEdits();

    await answer(layout.leaveConfirm);

    await waitFor(() => expect(url()).toBe('/projects/new-1?tab=protocol'));
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(takeArrival('new-1', 'draft')).toBe(true);
    expect(switcher()).not.toHaveFocus();
  });

  it('with records from the sidebar: Articles opens and the switcher has the focus', async () => {
    await mount('overview', 'nothing');

    await CREATE.go('overview');

    await waitFor(() => expect(url()).toBe('/projects/new-1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(switcher()).toHaveFocus());
  });

  it.each(['idea', 'name'])('an %s left in the closed dialog is asked about when signing out, not when moving', async (left) => {
    const [signOut] = SIGN_OUTS; // from the user menu: the page it started on is left
    await mount('overview', 'nothing');
    if (left === 'idea') await newFromSidebar();
    else {
      await userEvent.click(switcher());
      await userEvent.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
      await userEvent.click(await screen.findByRole('button', {name: newProject.records}));
      await userEvent.type(screen.getByRole('textbox', {name: newProject.nameLabel}), 'My records');
    }
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.click(rail());
    await waitFor(() => expect(url()).toBe(SHARED_MOVES[0].lands));
    expect(questions()).toHaveLength(0);
    expect(closingAsks()).toBe(true);

    await signOut.go('overview');
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(WORDING.text);
  });
});

describe('leave guard: leaving while a project is created takes the press back', () => {
  const IDEA = 'Does exercise help back pain?';
  const START = PLACES.overview.path;
  const BEFORE = '/projects/p2?tab=overview';
  type How = 'draft' | 'hand' | 'records';
  type When = 'the create call' | 'the list reload';

  /** The press is made and its answer held: `land` lets it arrive. */
  async function pressAndHold(how: How, when: When = 'the create call') {
    window.history.pushState({}, '', BEFORE); // where Back goes
    await mount('overview', 'nothing');
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const created = {ok: true as const, data: {projectId: 'new-1'}};
    if (when === 'the create call') vi.mocked(createProject).mockReturnValueOnce(held.then(() => created));
    else vi.spyOn(QueryClient.prototype, 'invalidateQueries').mockReturnValueOnce(held);
    const toasted = vi.spyOn(toast, 'success').mockClear();

    await userEvent.click(switcher());
    await userEvent.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
    if (how === 'records') {
      await userEvent.type(await screen.findByRole('textbox', {name: protocolStart.label}), IDEA);
      await userEvent.click(screen.getByRole('button', {name: newProject.records}));
      await userEvent.type(screen.getByRole('textbox', {name: newProject.nameLabel}), 'My records');
      await userEvent.click(screen.getByRole('button', {name: newProject.create}));
    } else {
      await userEvent.type(await screen.findByRole('textbox', {name: protocolStart.label}), IDEA);
      await userEvent.click(screen.getByRole('button', {name: how === 'draft' ? protocolStart.draft : protocolStart.fillMyself}));
    }
    const land = async () => {
      await act(async () => release());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(toasted).toHaveBeenCalled();
    };
    return {land};
  }
  const close = async () => {
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  const back = async () => {
    await act(async () => window.history.back());
    await waitFor(() => expect(url()).toBe(BEFORE));
  };
  const LEAVES = {
    'a rail item': async () => {
      await userEvent.click(rail());
      await waitFor(() => expect(url()).toBe('/projects/p1?tab=articles'));
    },
    'another project': async () => {
      await userEvent.click(switcher());
      await userEvent.click(await screen.findByRole('menuitem', {name: /Beta/}));
      await waitFor(() => expect(url()).toBe('/projects/p2'));
    },
    Back: back,
    'away and back again': async () => {
      await userEvent.click(rail());
      await userEvent.click(screen.getByRole('button', {name: 'Overview'}));
      await waitFor(() => expect(url()).toBe(START));
    },
    'a page whose code still loads': async () => {
      settingsCode.loading = new Promise(() => undefined);
      body('overview').focus();
      await userEvent.keyboard(`{${MOD}>},{/${MOD}}`);
      expect(url()).toBe('/settings');
      expect(body('overview')).toBeInTheDocument(); // the old page is still on screen
    },
  };

  /** Nothing moved, nothing will start, and the text is in the project. */
  async function expectTakenBack(land: () => Promise<void>) {
    const [left, focused] = [url(), document.activeElement];
    await land();
    expect(url()).toBe(left);
    expect(document.activeElement).toBe(focused);
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(takeArrival('new-1', 'hand')).toBe(false);
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(screen.queryByRole('dialog')).toBeNull();
  }

  const ROWS = (['draft', 'records'] as const).flatMap((how) =>
    (['the create call', 'the list reload'] as const).flatMap((when) =>
      (['a rail item', 'another project', 'Back'] as const).map((leave) => ({how, when, leave})),
    ),
  );
  it.each([
    ...ROWS,
    {how: 'hand' as const, when: 'the create call' as const, leave: 'a rail item' as const},
    {how: 'draft' as const, when: 'the create call' as const, leave: 'away and back again' as const},
    {how: 'draft' as const, when: 'the create call' as const, leave: 'a page whose code still loads' as const},
  ])('$how, $leave during $when', async ({how, when, leave}) => {
    const {land} = await pressAndHold(how, when);
    await close();
    await LEAVES[leave]();
    await expectTakenBack(land);
  });

  it('Back with the dialog still open', async () => {
    const {land} = await pressAndHold('draft');
    await back();
    await land();
    expect(url()).toBe(BEFORE);
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(startTextOf('new-1')).toBe(IDEA);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each(['closed and stayed', 'the address written another way'])('%s: the protocol still opens to draft', async (how) => {
    const {land} = await pressAndHold('draft');
    await close();
    if (how !== 'closed and stayed') {
      await act(async () => page.rewrite());
      expect(url()).toBe('/projects/p1?tab=overview&from=link');
    }
    await land();
    await waitFor(() => expect(url()).toBe('/projects/new-1?tab=protocol'));
    expect(takeArrival('new-1', 'draft')).toBe(true);
  });

  it('the next press is not held to an earlier departure', async () => {
    const {land} = await pressAndHold('draft');
    await close();
    await LEAVES['a rail item']();
    await land();

    await userEvent.click(switcher());
    await userEvent.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
    await userEvent.type(await screen.findByRole('textbox', {name: protocolStart.label}), IDEA);
    await userEvent.click(screen.getByRole('button', {name: protocolStart.draft}));

    await waitFor(() => expect(url()).toBe('/projects/new-1?tab=protocol'));
  });
});

describe('leave guard: the phone drawer', () => {
  const item = () => within(screen.getByRole('dialog')).getByRole('button', {name: 'Articles'});
  const openDrawer = async (held: Held) => {
    await mount('protocol', held);
    await userEvent.click(screen.getByRole('button', {name: 'Open menu'}));
    await userEvent.click(item());
  };

  it.each([
    {how: 'Keep editing', stay: () => answer(layout.leaveStay)},
    {how: 'Escape', stay: () => userEvent.keyboard('{Escape}')},
  ])('$how leaves the drawer open with focus on its item', async ({stay}) => {
    await openDrawer('edits');
    await screen.findByRole('alertdialog');
    await stay();
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(item()).toHaveFocus();
    expect(url()).toBe(PLACES.protocol.path);
  });

  it.each(['edits', 'nothing'] as const)('holding %s, it closes when the navigation runs', async (held) => {
    await openDrawer(held);
    if (held === 'edits') await answer(layout.leaveConfirm);
    await waitFor(() => expect(url()).toBe('/projects/p1?tab=articles'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
