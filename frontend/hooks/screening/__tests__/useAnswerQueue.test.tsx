/**
 * The answer queue joined to the services and the cache: what is stored, what the screens read
 * meanwhile, and what outlives a screen.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {useEffect, useState, type ReactNode} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({userId: 'u1'}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: auth.userId}})}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

import {
  assignmentFor,
  config,
  DECIDE_URL,
  fail,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';
import {useAnswerQueue, useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {useArticleScreeningStages} from '@/hooks/screening/useArticleScreeningStages';
import {useAiDifferences} from '@/hooks/screening/useScreeningAi';
import type {AnswerQueue} from '@/lib/screening/answerQueueTypes';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {ScreeningAssignmentRead, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';

const ROWS = Array.from({length: 6}, (_, n) =>
  row({
    article_id: `art${n + 1}`,
    assignment_id: `a${n + 1}`,
    queue_rank: n + 1,
    title: `Title ${n + 1}`,
    first_author: `Author${n + 1}, X`,
    publication_year: 2020 + n,
  }),
);

type Undoable = NonNullable<ScreeningRecordsRead['undoable']>;

/** One person decides. `holdList` keeps the next list read, made now, until it is called. */
function backend() {
  const state = {
    answers: new Map<string, NonNullable<ScreeningAssignmentRead['my_decision']>>(),
    order: [] as string[],
    stored: [] as string[],
    reads: [] as string[],
    lists: 0,
    chosen: true,
    /** Two people decide now: an answered record waits for the other one. */
    twoPeople: false,
    failSaves: false,
    failLists: false,
    gone: new Set<string>(),
    held: null as null | Promise<void>,
  };
  const read = (id: string): ScreeningAssignmentRead => {
    const mine = state.answers.get(id) ?? null;
    const source = ROWS.find((candidate) => candidate.assignment_id === id)!;
    return {
      ...assignmentFor(source),
      status: mine ? 'decided' : 'awaiting_me',
      my_decision: mine,
      can_change: mine !== null,
      outcome: mine && {kind: 'solo', decision: mine.decision, exclusion_reason: null, reasons_differ: false, settled_by_me: false},
    };
  };
  const undoable = (): Undoable | null => {
    const id = state.order.at(-1);
    return id === undefined ? null : {assignment_id: id, decision_id: state.answers.get(id)!.id, leaves_included: false};
  };
  const listed = (r: ScreeningRecordRow): ScreeningRecordRow => {
    const mine = state.answers.get(r.assignment_id);
    if (mine && state.twoPeople) return {...r, status: 'waiting', my_decision: mine.decision};
    return mine
      ? {...r, status: mine.decision === 'include' ? 'included' : 'excluded', my_decision: mine.decision, outcome: mine.decision}
      : r;
  };
  server.use(
    http.get(RECORDS_URL, async () => {
      state.lists += 1;
      if (state.failLists) return fail(500, 'INTERNAL_ERROR');
      const answer = {...records(ROWS.map(listed)), reviewer_count: state.chosen ? 1 : null, undoable: undoable()};
      const {held} = state;
      state.held = null;
      if (held) await held;
      return ok(answer);
    }),
    http.get(ASSIGNMENT_URL, ({params}) => {
      state.reads.push(params.assignmentId as string);
      if (state.gone.has(params.assignmentId as string)) return fail(404, 'NOT_FOUND');
      return ok(read(params.assignmentId as string));
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      if (state.failSaves) return HttpResponse.error();
      const id = params.assignmentId as string;
      const body = (await request.json()) as {decision: 'include' | 'exclude'; rationale?: string};
      state.stored.push(`${id}:${body.decision}`);
      state.answers.set(id, {
        id: `d${state.stored.length}`,
        decision: body.decision,
        exclusion_reason: null,
        rationale: body.rationale ?? null,
        created_at: '2026-01-01T00:00:00Z',
      });
      state.order = [...state.order.filter((other) => other !== id), id];
      state.chosen = true;
      return ok(read(id));
    }),
    http.post(UNDO_URL, () => {
      const id = state.order.pop()!;
      state.answers.delete(id);
      return ok({assignment: read(id), undoable: undoable()});
    }),
  );
  return {
    state,
    holdList() {
      let release = (): void => undefined;
      state.held = new Promise((resolve) => (release = resolve));
      return () => release();
    },
  };
}

let queue: AnswerQueue;
let client: AppQueryClient;

function Reader() {
  const held = useAnswerQueue('p1', 'title_abstract');
  useEffect(() => {
    queue = held.queue; // for the test
  });
  const record = useQueueRecord(held.state);
  return (
    <div>
      <p>open: {held.state.open?.name ?? 'none'}</p>
      <p>title: {record.data?.article.title ?? 'loading'}</p>
      <p>{held.state.failed ? `not saved: ${held.state.failed.record.name}` : 'all well'}</p>
    </div>
  );
}

const ADDRESS = 'address';
function Shell() {
  const [view, setView] = useState<'one' | 'two' | 'elsewhere'>('one');
  const {pathname, search} = useLocation();
  return (
    <>
      <p data-testid={ADDRESS}>{pathname + search}</p>
      <button onClick={() => setView('one')}>one</button>
      <button onClick={() => setView('two')}>two</button>
      <button onClick={() => setView('elsewhere')}>elsewhere</button>
      {view === 'one' && <Reader key="one" />}
      {view === 'two' && <Reader key="two" />}
    </>
  );
}

function mount(children: ReactNode = <Shell />) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const show = (view: string) => userEvent.click(screen.getByRole('button', {name: view}));
const press = (decision: 'include' | 'exclude') => {
  let taken = false;
  act(() => {
    taken = queue.answer(queue.snapshot().open?.id ?? 'none', {decision});
  });
  return taken;
};
const listInCache = () => client.getQueryData<ScreeningRecordsRead>(screeningKeys.records('p1', 'title_abstract'))!;
const rowInCache = (id: string) => listInCache().rows.find((candidate) => candidate.assignment_id === id)!;

beforeEach(() => {
  auth.userId = 'u1';
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.dismiss).mockClear();
});
afterEach(() => {
  cleanup(); // first: a screen still there would read the list again, in the next test
  clearAnswerQueues();
  client.clear();
});

describe('useAnswerQueue', () => {
  it('opens the first record, reads the next three before they open, and none of them again', async () => {
    const {state} = backend();
    mount();
    expect(await screen.findByText('title: Title 1')).toBeInTheDocument();
    expect(screen.getByText('open: Author1 2020')).toBeInTheDocument();
    await waitFor(() => expect([...state.reads].sort()).toEqual(['a1', 'a2', 'a3', 'a4']));

    press('include');
    expect(await screen.findByText('title: Title 2')).toBeInTheDocument();
    await waitFor(() => expect(state.stored).toEqual(['a1:include']));
    await waitFor(() => expect([...state.reads].sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']));
  });

  it('saves after the Articles list read every record of the project, and tells that list too', async () => {
    const {state} = backend();
    server.use(http.get('*/api/v1/projects/:projectId/screening/config', () => ok(config({reviewer_count: 1}))));
    function Articles() {
      return <p>article 1: {useArticleScreeningStages('p1').stageOf('art1')?.tone ?? 'blank'}</p>;
    }
    mount(<><Articles /><Shell /></>);
    await screen.findByText('title: Title 1');
    await waitFor(() => expect(client.getQueryData(screeningKeys.records('p1'))).toBeDefined());
    const before = screen.getByText(/^article 1:/).textContent;

    press('include');
    expect(await screen.findByText('title: Title 2')).toBeInTheDocument();
    await waitFor(() => expect(state.stored).toEqual(['a1:include']));
    expect(screen.getByText('all well')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/^article 1:/).textContent).not.toBe(before));
  });

  it('puts what the save returned in the list and the record, without reading them', async () => {
    const {state} = backend();
    mount();
    await screen.findByText('title: Title 1');
    press('include');
    await waitFor(() => expect(rowInCache('a1').status).toBe('included'));
    expect(rowInCache('a1')).toMatchObject({my_decision: 'include', outcome: 'include', outcome_kind: 'solo', my_answered_at: '2026-01-01T00:00:00Z'});
    expect(listInCache().undoable).toEqual({assignment_id: 'a1', decision_id: 'd1', leaves_included: false});
    expect(client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment('a1'))!.status).toBe('decided');
    expect(state.lists).toBe(1);

    await act(async () => void (await queue.undo()));
    expect(rowInCache('a1')).toMatchObject({status: 'to_screen', my_decision: null, outcome: null, my_answered_at: null});
    expect(listInCache().undoable).toBeNull();
    expect(screen.getByText('open: Author1 2020')).toBeInTheDocument();
  });

  it('a list read that began before a save brings back neither the record nor the old undoable', async () => {
    const {state, holdList} = backend();
    mount();
    await screen.findByText('title: Title 1');
    const release = holdList();
    act(() => void client.invalidateQueries({queryKey: screeningKeys.records('p1')}));
    await waitFor(() => expect(state.lists).toBe(2));

    press('include');
    await waitFor(() => expect(rowInCache('a1').status).toBe('included'));
    const before = client.getQueryState(screeningKeys.records('p1', 'title_abstract'))!.dataUpdateCount;
    release();
    await waitFor(() =>
      expect(client.getQueryState(screeningKeys.records('p1', 'title_abstract'))!.dataUpdateCount).toBeGreaterThan(before),
    );
    expect(rowInCache('a1')).toMatchObject({status: 'included', my_decision: 'include'});
    expect(listInCache().undoable).toEqual({assignment_id: 'a1', decision_id: 'd1', leaves_included: false});
    act(() => queue.step(-1));
    expect(queue.snapshot().open?.id).toBe('a2');
  });

  it('nor does one that ends after the person left Screening', async () => {
    const {state, holdList} = backend();
    mount();
    await screen.findByText('title: Title 1');
    const release = holdList();
    act(() => void client.invalidateQueries({queryKey: screeningKeys.records('p1')}));
    await waitFor(() => expect(state.lists).toBe(2));
    press('include');
    await waitFor(() => expect(rowInCache('a1').status).toBe('included'));

    await show('elsewhere');
    const before = client.getQueryState(screeningKeys.records('p1', 'title_abstract'))!.dataUpdateCount;
    release();
    await waitFor(() =>
      expect(client.getQueryState(screeningKeys.records('p1', 'title_abstract'))!.dataUpdateCount).toBeGreaterThan(before),
    );
    expect(state.lists).toBe(2);
    expect(rowInCache('a1')).toMatchObject({status: 'included', my_decision: 'include'});
    expect(listInCache().undoable).toEqual({assignment_id: 'a1', decision_id: 'd1', leaves_included: false});
  });

  it('a list read started again after a save shows what the server says now', async () => {
    const {state, holdList} = backend();
    mount();
    await screen.findByText('title: Title 1');
    holdList();
    act(() => void client.invalidateQueries({queryKey: screeningKeys.records('p1')}));
    await waitFor(() => expect(state.lists).toBe(2));
    press('include');
    await waitFor(() => expect(rowInCache('a1').status).toBe('included'));

    // Somebody saves Who decides: that read takes the place of the one on its way.
    state.twoPeople = true;
    await act(async () => void (await client.invalidateQueries({queryKey: screeningKeys.project('p1')})));
    expect(state.lists).toBe(3);
    expect(rowInCache('a1').status).toBe('waiting');
  });

  it('a record read that began before its answer does not take the answer away', async () => {
    const {state} = backend();
    mount();
    await screen.findByText('title: Title 1');
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(
        ASSIGNMENT_URL,
        async () => {
          await held;
          return ok(assignmentFor(ROWS[0]));
        },
        {once: true},
      ),
    );
    const old = client.refetchQueries({queryKey: screeningKeys.assignment('a1')});
    press('include');
    await waitFor(() => expect(state.stored).toHaveLength(1));
    await waitFor(() => expect(queue.snapshot().unsaved).toBe(false));
    release();
    await act(async () => void (await old));
    expect(client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment('a1'))!.status).toBe('decided');
  });

  it('the first answer of a project reads the setup again', async () => {
    const {state} = backend();
    state.chosen = false;
    client.setQueryData(screeningKeys.config('p1'), config({reviewer_count: null}));
    mount();
    await screen.findByText('title: Title 1');
    press('include');
    expect(screen.getByText('open: Author1 2020')).toBeInTheDocument();
    expect(await screen.findByText('open: Author2 2021')).toBeInTheDocument();
    expect(client.getQueryState(screeningKeys.config('p1'))!.isInvalidated).toBe(true);
    await waitFor(() => expect(state.lists).toBe(2));
  });

  describe('what the AI put in To resolve, which the server serves 30 times a minute at most', () => {
    /** The header, which shows its number on every view. */
    const Header = () => {
      useAiDifferences('p1', true);
      return null;
    };
    const differences = () => {
      const asked = {times: 0};
      server.use(http.post('*/api/v1/projects/:projectId/screening/ai/differences', () => ((asked.times += 1), ok([]))));
      return asked;
    };
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const start = async () => {
      const {state} = backend();
      const asked = differences();
      mount(<><Header /><Shell /></>);
      await screen.findByText('title: Title 1');
      await waitFor(() => expect(asked.times).toBe(1));
      return {state, asked};
    };
    beforeEach(() => void vi.useFakeTimers({shouldAdvanceTime: true}));
    afterEach(() => void vi.useRealTimers());

    it('is asked for soon after the first answer, and then not after each one of a fast reader', async () => {
      const {state, asked} = await start();
      for (let answers = 1; answers <= 4; answers += 1) {
        expect(press('exclude')).toBe(true);
        await waitFor(() => expect(state.stored).toHaveLength(answers));
        await pass(2_500);
        expect(asked.times).toBe(2);
      }
      expect(state.lists).toBeGreaterThan(3);
      await pass(15_000);
      expect(asked.times).toBe(3);
      await pass(60_000);
      expect(asked.times).toBe(3);
    });

    it('is asked for at once when the person leaves the records with an answer it does not know', async () => {
      const {state, asked} = await start();
      for (const answers of [1, 2]) {
        press('exclude');
        await waitFor(() => expect(state.stored).toHaveLength(answers));
        await pass(2_500);
      }
      expect(asked.times).toBe(2);
      act(() => screen.getByRole('button', {name: 'elsewhere'}).click());
      await pass(100);
      expect(asked.times).toBe(3);
      await pass(60_000);
      expect(asked.times).toBe(3);
    });
  });

  it('a change of view keeps the failed and the waiting answer', async () => {
    const {state} = backend();
    state.failSaves = true;
    mount();
    await screen.findByText('title: Title 1');
    press('include');
    press('exclude');
    expect(await screen.findByText('not saved: Author1 2020')).toBeInTheDocument();

    await show('two');
    expect(await screen.findByText('not saved: Author1 2020')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();

    state.failSaves = false;
    await act(async () => void (await queue.retry()));
    await waitFor(() => expect(state.stored).toEqual(['a1:include', 'a2:exclude']));
    expect(screen.getByText('all well')).toBeInTheDocument();
  });

  it('a save that fails while no Screening view is mounted says it once, in a toast with Open', async () => {
    const {state} = backend();
    mount();
    await screen.findByText('title: Title 1');
    state.failSaves = true;
    press('include');
    await show('elsewhere');
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const [text, options] = vi.mocked(toast.error).mock.calls[0];
    expect(text).toBe('Not saved: Author1 2020');
    expect(options).toMatchObject({duration: Infinity, action: {label: 'Open'}});

    const {onClick} = options!.action as {onClick: (event: unknown) => void};
    act(() => onClick({preventDefault: () => undefined}));
    expect(screen.getByTestId(ADDRESS)).toHaveTextContent('/projects/p1?tab=screening&screeningTab=title_abstract&read=1');

    await show('one');
    expect(await screen.findByText('not saved: Author1 2020')).toBeInTheDocument();
    expect(toast.dismiss).toHaveBeenCalledWith(options!.id);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('an answer still being saved is stored after the person left', async () => {
    const {state} = backend();
    mount();
    await screen.findByText('title: Title 1');
    press('include');
    press('exclude');
    await show('elsewhere');
    await waitFor(() => expect(state.stored).toEqual(['a1:include', 'a2:exclude']));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('another account sees nothing of it, and a late response changes nothing', async () => {
    const {state} = backend();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(DECIDE_URL, async () => {
        await held;
        return ok({...assignmentFor(ROWS[0]), status: 'decided'});
      }),
    );
    const {unmount} = mount();
    await screen.findByText('title: Title 1');
    press('include');
    press('exclude');

    clearAnswerQueues();
    client.clear();
    unmount();
    auth.userId = 'u2';
    mount();
    await screen.findByText('title: Title 1');
    expect(screen.getByText('all well')).toBeInTheDocument();
    release();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(rowInCache('a1').status).toBe('to_screen');
    expect(state.stored).toEqual([]);
    expect(queue.snapshot()).toMatchObject({unsaved: false, open: {id: 'a1'}});
  });

  it('tells the queue when the list could not be read again, until it can', async () => {
    const {state} = backend();
    mount();
    await screen.findByText('title: Title 1');
    state.failLists = true;
    await act(async () => void (await client.invalidateQueries({queryKey: screeningKeys.project('p1')})));
    await waitFor(() => expect(queue.snapshot().listStale).toBe(true));
    // What a save puts in the list is not a read of it.
    press('include');
    await waitFor(() => expect(rowInCache('a1').status).toBe('included'));
    expect(queue.snapshot().listStale).toBe(true);
    state.failLists = false;
    await act(async () => void (await client.invalidateQueries({queryKey: screeningKeys.project('p1')})));
    await waitFor(() => expect(queue.snapshot().listStale).toBe(false));
  });

  it('leaves a record the server has no more, and says it', async () => {
    const {state} = backend();
    state.gone.add('a1');
    mount();
    expect(await screen.findByText('title: Title 2')).toBeInTheDocument();
    expect(queue.snapshot().notice).toMatchObject({kind: 'gone', record: {id: 'a1'}});
    await waitFor(() => expect(state.lists).toBe(2));
  });

  it('says a refusal in the queue and reads the list at once', async () => {
    const {state} = backend();
    server.use(http.post(DECIDE_URL, () => fail(409, 'SCREENING_REVIEWER_CAP'), {once: true}));
    mount();
    await screen.findByText('title: Title 1');
    press('include');
    await waitFor(() => expect(queue.snapshot().notice).toMatchObject({kind: 'refused', record: {id: 'a1'}}));
    await waitFor(() => expect(state.lists).toBe(2));
  });
});
