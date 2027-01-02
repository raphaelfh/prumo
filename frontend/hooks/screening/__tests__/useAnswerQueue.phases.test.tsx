/**
 * The queues of title/abstract and full text side by side: each hears, saves, fails and undoes its
 * own, and the lines of the Screening screens name the phase. Every reply is held or given by the
 * test, so nothing waits for the clock.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {useEffect, useState} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {error: vi.fn(), dismiss: vi.fn()})}));

import {
  assignmentFor,
  config,
  DECIDE_URL,
  fail,
  ftConfig,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';
import {Announcer} from '@/components/screening/title/Announcer';
import {UnsavedLine} from '@/components/screening/title/RecordRows';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {assignmentQueryOptions} from '@/hooks/screening/useScreeningAssignment';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {AnswerNotice, AnswerQueue} from '@/lib/screening/answerQueueTypes';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningPhase, ScreeningRecordsRead} from '@/services/screeningService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const TA = 'title_abstract';
const FT = 'full_text';
const OUTCOME = 'Wrong outcome';
type Mine = NonNullable<ScreeningAssignmentRead['my_decision']>;

/** The same three articles in both phases: `t1` and `f1` are one article. */
const ROWS = [TA, FT].flatMap((phase) =>
  [1, 2, 3].map((n) =>
    row({
      phase: phase as ScreeningPhase,
      article_id: `art${n}`,
      assignment_id: `${phase === TA ? 't' : 'f'}${n}`,
      queue_rank: n,
      title: `Title ${n}`,
      first_author: `Author${n}, X`,
      publication_year: 2020 + n,
    }),
  ),
);
const phaseOf = (id: string) => (id.startsWith('t') ? TA : FT);

function backend() {
  const state = {
    answers: new Map<string, Mine>(),
    order: {[TA]: [] as string[], [FT]: [] as string[]},
    /** Saves that reached the server, and what it stored. */
    arrived: [] as string[],
    stored: [] as string[],
    undone: [] as unknown[],
    lists: {[TA]: 0, [FT]: 0},
    failSaves: new Set<string>(),
    failLists: false,
    /** Records the server gives no more. */
    gone: new Set<string>(),
    /** What each kind of reply waits for. */
    held: {} as Partial<Record<'title_abstract' | 'full_text' | 'lists', Promise<void>>>,
  };
  const read = (id: string): ScreeningAssignmentRead => {
    const mine = state.answers.get(id) ?? null;
    return {
      ...assignmentFor(ROWS.find((candidate) => candidate.assignment_id === id)!),
      status: mine ? 'decided' : 'awaiting_me',
      my_decision: mine,
      can_change: mine !== null,
      outcome: mine && {...mine, kind: 'solo', reasons_differ: false, settled_by_me: false},
    };
  };
  const undoable = (phase: ScreeningPhase) => {
    const id = state.order[phase].at(-1);
    return id === undefined ? null : {assignment_id: id, decision_id: state.answers.get(id)!.id, leaves_included: false};
  };
  const store = (id: string, body: {decision: Mine['decision']; exclusion_reason?: string; rationale?: string}) => {
    state.stored.push([id, body.decision, body.exclusion_reason].filter(Boolean).join(' '));
    state.answers.set(id, {
      id: `d-${id}`,
      decision: body.decision,
      exclusion_reason: body.exclusion_reason ?? null,
      rationale: body.rationale ?? null,
      created_at: '2026-01-01T00:00:00Z',
    });
    state.order[phaseOf(id)].push(id);
  };
  server.use(
    http.get(RECORDS_URL, async ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase') as ScreeningPhase;
      state.lists[phase] += 1;
      await state.held.lists;
      if (state.failLists) return fail(500, 'INTERNAL_ERROR');
      const listed = ROWS.filter((r) => r.phase === phase && !state.gone.has(r.assignment_id)).map((r) => {
        const mine = state.answers.get(r.assignment_id);
        return mine ? {...r, status: 'excluded' as const, my_decision: mine.decision, outcome: mine.decision} : r;
      });
      return ok({...records(listed, phase), undoable: undoable(phase)});
    }),
    http.get('*/api/v1/screening/assignments/:assignmentId', ({params}) => {
      const id = params.assignmentId as string;
      return state.gone.has(id) ? fail(404, 'NOT_FOUND') : ok(read(id));
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      state.arrived.push(id);
      const body = (await request.json()) as Parameters<typeof store>[1];
      await state.held[phaseOf(id)];
      if (state.failSaves.has(phaseOf(id))) return HttpResponse.error();
      if (state.gone.has(id)) return fail(404, 'NOT_FOUND');
      store(id, body);
      return ok(read(id));
    }),
    http.post('*/api/v1/projects/:projectId/screening/undo', async ({request}) => {
      const body = (await request.json()) as {phase: ScreeningPhase; decision_id: string};
      state.undone.push(body);
      const id = state.order[body.phase].pop()!;
      state.answers.delete(id);
      // Its article leaves full text with it.
      if (body.phase === TA) state.gone.add(id.replace('t', 'f'));
      return ok({assignment: read(id), undoable: undoable(body.phase)});
    }),
  );
  return {
    state,
    store,
    hold(what: keyof typeof state.held) {
      let release = (): void => undefined;
      state.held[what] = new Promise((resolve) => (release = resolve));
      return release;
    },
  };
}

let ta: AnswerQueue;
let ft: AnswerQueue;
let client: AppQueryClient;

function Queues() {
  const titles = useAnswerQueue('p1', TA);
  const texts = useAnswerQueue('p1', FT);
  useEffect(() => {
    ta = titles.queue; // for the test
    ft = texts.queue;
  });
  return <p>stale: {String(texts.state.listStale)}</p>;
}

function Address() {
  return <p data-testid="address">{useLocation().search}</p>;
}

function Shell() {
  const [away, setAway] = useState(false);
  return (
    <>
      <Address />
      <button onClick={() => setAway(true)}>elsewhere</button>
      {!away && (
        <>
          <Announcer projectId="p1" />
          <Queues />
          <UnsavedLine projectId="p1" />
        </>
      )}
    </>
  );
}

function mount(cfg: ScreeningConfigRead | null = ftConfig()) {
  if (cfg) client.setQueryData(screeningKeys.config('p1'), cfg);
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
        <Shell />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
/** Both lists are read. */
async function ready(cfg?: ScreeningConfigRead) {
  mount(cfg);
  await waitFor(() => expect([ta.snapshot().open?.id, ft.snapshot().open?.id]).toEqual(['t1', 'f1']));
}
const answer = (queue: AnswerQueue, decision: 'include' | 'exclude', exclusionReason?: string) =>
  act(() => void queue.answer(queue.snapshot().open!.id, {decision, exclusionReason}));
const saved = (...queues: AnswerQueue[]) =>
  waitFor(() => expect(queues.map((queue) => queue.snapshot().unsaved)).toEqual(queues.map(() => false)));
const live = () => document.querySelector('body > [role="status"]')!;
const NOT_READ = 'The list of articles was not read again.';

beforeEach(() => {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  clearAnswerQueues();
  client.clear();
});

describe('the queues of both phases', () => {
  it('a full-text answer and a title/abstract answer are sent at once, and each queue sees only its own', async () => {
    const {state, hold} = backend();
    await ready();
    const releases = [hold(TA), hold(FT)];
    answer(ta, 'include');
    answer(ft, 'exclude', OUTCOME);
    await waitFor(() => expect([...state.arrived].sort()).toEqual(['f1', 't1']));
    expect(ta.snapshot().given).toMatchObject({record: {id: 't1'}, decision: 'include'});
    expect(ft.snapshot().given).toMatchObject({record: {id: 'f1'}, decision: 'exclude', exclusionReason: OUTCOME});
    releases.forEach((release) => release());
    await saved(ta, ft);
    expect([...state.stored].sort()).toEqual([`f1 exclude ${OUTCOME}`, 't1 include']);
    expect(ta.snapshot()).toMatchObject({open: {id: 't2'}, undoable: {assignment_id: 't1'}});
    expect(ft.snapshot()).toMatchObject({open: {id: 'f2'}, undoable: {assignment_id: 'f1'}});
    // Both are said.
    expect(live()).toHaveTextContent('Author1 2021: Include saved');
    expect(live()).toHaveTextContent(`Author1 2021: Exclude, ${OUTCOME} saved`);
  });

  it('Undo at full text names the full-text answer', async () => {
    const {state} = backend();
    await ready();
    answer(ft, 'exclude', OUTCOME);
    await saved(ft);
    answer(ta, 'include');
    await saved(ta);
    await act(async () => void (await ft.undo()));
    expect(state.undone).toEqual([{phase: FT, decision_id: 'd-f1'}]);
    expect(ft.snapshot().open?.id).toBe('f1');
    expect(ta.snapshot()).toMatchObject({open: {id: 't2'}, undoable: {assignment_id: 't1'}});
  });

  it('what Undo takes back at full text is not written into the list of title/abstract', async () => {
    const {hold} = backend();
    await ready();
    answer(ta, 'include');
    await saved(ta);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // No list is read again, so what the lists hold is what the answer wrote.
    const release = hold('lists');
    answer(ft, 'exclude', OUTCOME);
    await saved(ft);
    const undoableIn = (phase: ScreeningPhase) =>
      client.getQueryData<ScreeningRecordsRead>(screeningKeys.records('p1', phase))?.undoable;
    expect(undoableIn(FT)).toMatchObject({assignment_id: 'f1'});
    expect(undoableIn(TA)).toMatchObject({assignment_id: 't1'});
    release();
  });

  it('a failure in one phase does not stop the other, and a line names its phase and record', async () => {
    const {state} = backend();
    await ready();
    state.failSaves.add(FT);
    answer(ft, 'exclude', OUTCOME);
    const line = await screen.findByText('Full text, not saved: Author1 2021.');
    answer(ta, 'include');
    await saved(ta);
    expect(state.stored).toEqual(['t1 include']);
    expect(ft.snapshot().failed).toMatchObject({record: {id: 'f1'}, exclusionReason: OUTCOME});

    state.failSaves.add(TA);
    answer(ta, 'include');
    expect(await screen.findByText('Title & abstract, not saved: Author2 2022.')).toBeInTheDocument();
    await userEvent.click(within(line).getByRole('button', {name: 'Retry'}));
    expect(screen.getByTestId('address')).toHaveTextContent('?tab=screening&screeningTab=full_text&read=1');
  });

  it('away from Screening each failure has its own toast, which opens its own phase', async () => {
    const {state, hold} = backend();
    await ready();
    state.failSaves = new Set([TA, FT]);
    const releases = [hold(TA), hold(FT)];
    answer(ta, 'include');
    answer(ft, 'exclude', OUTCOME);
    await userEvent.click(screen.getByRole('button', {name: 'elsewhere'}));
    releases.forEach((release) => release());
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    const options = vi.mocked(toast.error).mock.calls.map((call) => call[1]!);
    expect(new Set(options.map(({id}) => id)).size).toBe(2);
    const opened = options.map(({action}) => {
      act(() => (action as {onClick: (event: unknown) => void}).onClick({preventDefault: () => undefined}));
      return new URLSearchParams(screen.getByTestId('address').textContent!).get('screeningTab');
    });
    expect(opened.sort()).toEqual([FT, TA]);
  });

  it('a read of the other phase opens, closes and says nothing', async () => {
    const {state, store} = backend();
    await ready();
    const before = ft.snapshot();
    const {lists} = state;
    const listsBefore = {...lists};
    // One that waits, one that was answered elsewhere, one that is gone.
    store('t2', {decision: 'include'});
    state.gone.add('t3');
    await act(async () => {
      for (const id of ['t1', 't2', 't3']) await client.prefetchQuery({...assignmentQueryOptions(id), retry: false});
    });
    await waitFor(() => expect(lists[TA]).toBeGreaterThan(listsBefore[TA]));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(ft.snapshot()).toMatchObject({open: before.open, turn: before.turn, notice: null, notes: {}, failed: null});
  });

  it('a record read before the list still gives its note back at Undo', async () => {
    const {store, hold} = backend();
    store('f1', {decision: 'exclude', exclusion_reason: OUTCOME, rationale: 'No outcome of ours.'});
    const release = hold('lists');
    mount();
    await act(async () => void (await client.prefetchQuery(assignmentQueryOptions('f1'))));
    expect(ft.snapshot().loaded).toBe(false);
    release();
    await waitFor(() => expect(ft.snapshot().undoable).toMatchObject({assignment_id: 'f1'}));
    await act(async () => void (await ft.undo()));
    expect(ft.snapshot()).toMatchObject({open: {id: 'f1'}, notes: {f1: 'No outcome of ours.'}});
  });

  it('a title/abstract undo that wins makes the full-text answer refused, said once, and the queue goes on', async () => {
    const {state, store, hold} = backend();
    store('t1', {decision: 'include'});
    mount();
    await waitFor(() => expect(ft.snapshot().open?.id).toBe('f1'));
    const notices: AnswerNotice[] = [];
    let heard = ft.snapshot().notice;
    ft.subscribe(() => {
      const {notice} = ft.snapshot();
      if (notice && notice !== heard) notices.push(notice);
      heard = notice;
    });
    const release = hold(FT);
    answer(ft, 'exclude', OUTCOME);
    await waitFor(() => expect(state.arrived).toEqual(['f1']));
    await act(async () => void (await ta.undo()));
    release();
    await saved(ft);
    expect(notices).toMatchObject([{kind: 'refused', record: {id: 'f1'}}]);
    expect(ft.snapshot()).toMatchObject({open: {id: 'f2'}, failed: null});
    expect(ta.snapshot().open?.id).toBe('t1');

    answer(ft, 'include');
    await saved(ft);
    expect(state.stored).toEqual(['t1 include', 'f2 include']);
    expect(notices.map(({kind}) => kind)).toEqual(['refused', 'saved']);
  });
});

describe('listening to full text is not reading it', () => {
  it.each([
    ['while the config loads', null],
    ['before a choice', config({reviewer_count: null})],
    ['with no full-text step', config({full_text_decides: 'none'})],
  ])('%s the list is not asked for and nothing is said', async (_when, cfg) => {
    const {state} = backend();
    state.failLists = true;
    mount(cfg);
    await waitFor(() => expect(ta.snapshot().listStale).toBe(true));
    expect(state.lists[FT]).toBe(0);
    expect(screen.getByText('stale: false')).toBeInTheDocument();
  });

  it('it is read once the step is there, and a list that is asked for no more is not said to be old', async () => {
    const {state} = backend();
    mount(config());
    await waitFor(() => expect(ta.snapshot().loaded).toBe(true));
    expect(state.lists[FT]).toBe(0);
    act(() => void client.setQueryData(screeningKeys.config('p1'), ftConfig()));
    await waitFor(() => expect(ft.snapshot().open?.id).toBe('f1'));

    state.failLists = true;
    await act(async () => void (await client.invalidateQueries({queryKey: screeningKeys.records('p1', FT)})));
    await waitFor(() => expect(live()).toHaveTextContent(NOT_READ));
    act(() => void client.setQueryData(screeningKeys.config('p1'), config()));
    await waitFor(() => expect(live()).not.toHaveTextContent(NOT_READ));
  });
});
