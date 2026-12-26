/**
 * One title/abstract record opened by its address: what it offers, what the server stores, where the
 * page goes after, and what is said when an answer or a ruling is not stored. The addresses are read
 * by the real `screeningPlace`; real copy, queue and lists; only the API is mocked.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useSearchParams} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SidePanelSlot} from '@/components/layout/SidePanel';
import {
  ARBITRATE_URL,
  assignmentFor,
  config,
  DECIDE_URL,
  fail,
  ok,
  records,
  RECORDS_URL,
  row,
  VIEWER,
} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {AllRecords} from '@/components/screening/title/AllRecords';
import {Announcer} from '@/components/screening/title/Announcer';
import {SecondLook} from '@/components/screening/title/SecondLook';
import {TitleHome} from '@/components/screening/title/TitleHome';
import {TitleRecord} from '@/components/screening/title/TitleRecord';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {useGuardedAction} from '@/hooks/useLeaveGuard';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {clearAnswerQueues} from '@/lib/screening/answerQueue';
import {screeningPlace} from '@/lib/screening/place';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningConfigRead,
  ScreeningDecisionCreate,
  ScreeningRecordRow,
} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';

const ONE = config({title_abstract_decides: 'one_person', reviewer_count: 1, full_text_reviewer_count: 1});
const TWO = config({title_abstract_decides: 'two_people', reviewer_count: 2, full_text_reviewer_count: 1});

type Decision = ScreeningDecisionCreate['decision'];
type Outcome = NonNullable<ScreeningAssignmentRead['outcome']>;
const mine = (id: string, decision: Decision, rationale: string | null = null) => ({
  id,
  decision,
  exclusion_reason: null,
  rationale,
  created_at: '2026-01-01T00:00:00Z',
});
const peer = (id: string, decision: Decision, name = 'Ana', rationale: string | null = null) => ({
  ...mine(id, decision, rationale),
  reviewer_id: `u-${name}`,
  reviewer_name: name,
});
const outcome = (kind: Outcome['kind'], decision: Decision, settledByMe = false): Outcome => ({
  kind,
  decision,
  exclusion_reason: null,
  reasons_differ: false,
  settled_by_me: settledByMe,
});

const NAMES = ['Barros', 'Costa', 'Dias'];
const listRow = (n: number, overrides: Partial<ScreeningRecordRow> = {}) =>
  row({
    article_id: `art${n}`,
    assignment_id: `a${n}`,
    queue_rank: n,
    title: `${NAMES[n - 1]} title`,
    first_author: `${NAMES[n - 1]}, X`,
    publication_year: 2020,
    ...overrides,
  });

const LISTED = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;
type Refusal = () => HttpResponse<never> | ReturnType<typeof fail>;

/** Records by number, each as the server reads it; the rows follow the reads. */
function backend(reads: Record<number, Partial<ScreeningAssignmentRead>>, {fullText = [] as ScreeningRecordRow[]} = {}) {
  const state = {
    reads: new Map(
      Object.entries(reads).map(([n, read]) => [`a${n}` as string, {...assignmentFor(listRow(Number(n))), ruling_id: null, ...read}] as const),
    ),
    decisions: [] as Array<ScreeningDecisionCreate & {id: string}>,
    rulings: [] as Array<ScreeningArbitrationCreate & {id: string}>,
    undone: [] as unknown[],
    undoable: null as {assignment_id: string; decision_id: string} | null,
    /** What the next writes meet, one each. */
    refusals: [] as Refusal[],
    unreadable: null as number | null,
    hold: null as Promise<void> | null,
  };
  const patch = (id: string, read: Partial<ScreeningAssignmentRead>) => {
    state.reads.set(id, {...state.reads.get(id)!, ...read});
    return state.reads.get(id)!;
  };
  const rows = () =>
    [...state.reads].map(([id, read]) => {
      const n = Number(id.slice(1));
      let status: ScreeningRecordRow['status'] = 'in_review';
      if (read.status === 'decided' && read.outcome) status = LISTED[read.outcome.decision];
      else if (read.status === 'awaiting_me') status = 'to_screen';
      else if (read.status === 'conflict') status = 'conflict';
      return listRow(n, {
        status,
        my_decision: read.my_decision?.decision ?? null,
        my_answered_at: read.my_decision?.created_at ?? null,
      });
    });
  const write = async (): Promise<ReturnType<Refusal> | undefined> => {
    if (state.hold) await state.hold;
    return state.refusals.shift()?.();
  };
  server.use(
    http.get(RECORDS_URL, ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase');
      if (phase === 'full_text') return ok(records(fullText, 'full_text'));
      return ok({...records(rows()), undoable: state.undoable});
    }),
    http.get(ASSIGNMENT_URL, ({params}) => {
      if (state.unreadable) return fail(state.unreadable, 'NO');
      return ok(state.reads.get(params.assignmentId as string));
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      const body = (await request.json()) as ScreeningDecisionCreate;
      const refused = await write();
      if (refused) return refused;
      state.decisions.push({id, ...body});
      const decision = mine(`new${state.decisions.length}`, body.decision, body.rationale ?? null);
      state.undoable = {assignment_id: id, decision_id: decision.id};
      return ok(
        patch(id, {status: 'decided', my_decision: decision, can_change: true, outcome: outcome('solo', body.decision)}),
      );
    }),
    http.post(ARBITRATE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      const body = (await request.json()) as ScreeningArbitrationCreate;
      const refused = await write();
      if (refused) return refused;
      if (body.seen_ruling_id !== (state.reads.get(id)!.ruling_id ?? null)) return fail(409, 'SCREENING_STALE_DECISIONS');
      state.rulings.push({id, ...body});
      return ok(
        patch(id, {
          status: 'decided',
          can_resolve: true,
          ruling_id: `mine${state.rulings.length}`,
          outcome: outcome('arbitrated', body.decision!, true),
        }),
      );
    }),
    http.post(UNDO_URL, async ({request}) => {
      state.undone.push(await request.json());
      const id = state.undoable!.assignment_id;
      state.undoable = null;
      return ok({
        assignment: patch(id, {status: 'awaiting_me', my_decision: null, can_change: false, outcome: null}),
        undoable: null,
      });
    }),
  );
  return {state, patch};
}
const offline = () => HttpResponse.error();

const signOut = vi.fn();
function Header() {
  const leave = useGuardedAction();
  const back = useHeaderBack();
  return (
    <header>
      {back && <button onClick={back.onBack}>{back.label}</button>}
      {useHeaderActions()}
      {usePanelToggle()}
      <button onClick={() => leave(signOut)}>Sign out</button>
    </header>
  );
}

const request = {requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()};
function Screens({cfg}: {cfg: ScreeningConfigRead}) {
  const [params] = useSearchParams();
  const {view, record} = screeningPlace(params, {canManage: false, chosen: true});
  let page = (
    <TitleHome projectId="p1" config={cfg} check={undefined} request={request} onSetup={vi.fn()} onMethods={vi.fn()} />
  );
  if (view === 'full_text') page = <p>Full text here</p>;
  else if (record !== null || view === 'queue') {
    page = <TitleRecord projectId="p1" config={cfg} view={view} record={record} views={[]} />;
  } else if (view === 'all_records') page = <AllRecords projectId="p1" config={cfg} />;
  else if (view === 'second_look') page = <SecondLook projectId="p1" config={cfg} />;
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <Announcer projectId="p1" />
      <main>{page}</main>
    </>
  );
}

let client: AppQueryClient;
function mount(cfg: ScreeningConfigRead, path: string) {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=${path}`]}>
          <SidebarProvider>
            <HeaderActionsProvider>
              <Header />
              <Screens cfg={cfg} />
              <SidePanelSlot />
              <LeaveGuardDialog />
            </HeaderActionsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const reading = async (name: string) => {
  const heading = await screen.findByRole('heading', {name: `${name} title`});
  await pause(370);
  return heading;
};
const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, {key: name});
const button = (name: string) => screen.getByRole('button', {name});
const answers = () =>
  within(screen.getByRole('group', {name: 'Your answer'}))
    .getAllByRole('button')
    .map((each) => each.textContent!.replace(/[EMI↵]$/, ''));
const noAnswers = () => expect(screen.queryByRole('group', {name: 'Your answer'})).toBeNull();
const live = () => document.querySelector('body > [role="status"]')!;
const address = () => screen.getByTestId('address').textContent!.replace('?tab=screening&screeningTab=', '');
const noteField = () => screen.getByLabelText('Note (optional)');

const CHANGEABLE = {
  status: 'decided',
  my_decision: mine('d1', 'exclude'),
  can_change: true,
  outcome: outcome('solo', 'exclude'),
} as const;
const DIFFER = {
  status: 'conflict',
  my_decision: mine('d1', 'exclude', 'Wrong dose'),
  peer_decisions: [peer('d2', 'include', 'Ana', 'Adults only')],
  can_resolve: true,
} satisfies Partial<ScreeningAssignmentRead>;

/** Whether the browser asks before the window closes. */
const closingAsks = () => !window.dispatchEvent(new Event('beforeunload', {cancelable: true}));

beforeEach(() => {
  localStorage.clear();
  signOut.mockClear();
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
  client.clear();
});

describe('OpenedRecord: look again', () => {
  it('Keep writes nothing and goes back', async () => {
    const {state} = backend({1: CHANGEABLE});
    mount(ONE, 'all_records&article=art1');
    expect(await reading('Barros')).toHaveFocus();
    expect(answers()).toEqual(['Keep Exclude', 'Maybe', 'Include']);
    key('Enter');
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.decisions).toEqual([]);
  });

  it.each([
    ['title_abstract&read=1&article=art1', 'Back to reading', 'title_abstract&read=1'],
    ['title_abstract&article=art1', 'Title & abstract', 'title_abstract'],
    ['all_records&article=art1', 'All records', 'all_records'],
    ['second_look&article=art1', 'Second look', 'second_look'],
  ])('%s: Back reads "%s"', async (path, label, back) => {
    backend({1: CHANGEABLE, 2: {}});
    mount(ONE, path);
    await reading('Barros');
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: label}));
    expect(address()).toBe(back);
  });

  it('a change waits for its save, then goes back', async () => {
    const {state} = backend({1: CHANGEABLE});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    key('i');
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    await pause(370);
    key('m'); // nothing is given on a record whose answer is on its way
    expect(address()).toBe('all_records&article=art1');
    release();
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.decisions.map(({decision}) => decision)).toEqual(['include']);
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Include saved'));
  });

  it('a change carries its note: mine is there, and the suggestion that was served', async () => {
    const {state} = backend({
      1: {...CHANGEABLE, my_decision: mine('d1', 'exclude', 'Wrong dose'), ai_suggestion: {id: 's1', suggestion: 'include', confidence: 0.8, reason: 'x', criteria: [], created_at: '2026-01-01T00:00:00Z', prompt_version: '1', engine: {}} as never},
    });
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    expect(noteField()).toHaveValue('Wrong dose');
    await userEvent.type(noteField(), ' after all');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(state.decisions[0]).toMatchObject({decision: 'include', rationale: 'Wrong dose after all', ai_suggestion_id: 's1'});
  });

  it("one person's Maybe answered again is a decision, not a ruling, and can be undone and changed", async () => {
    const {state} = backend({
      1: {status: 'conflict', my_decision: mine('d1', 'maybe'), can_change: true, can_resolve: true},
    });
    mount(ONE, 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Keep Maybe', 'Include']);
    key('i');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.decisions.map(({decision}) => decision)).toEqual(['include']);
    expect(state.rulings).toEqual([]);
    cleanup();

    mount(ONE, 'title_abstract&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Keep Include']);
    key('u');
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    expect(state.undone).toHaveLength(1);
    expect(await screen.findByRole('heading', {name: 'Barros title'})).toBeInTheDocument();
  });

  it('a record that waits for me takes a first answer', async () => {
    const {state} = backend({1: {}, 2: {}});
    mount(ONE, 'all_records&article=art2');
    await reading('Costa');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    key('e');
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.decisions).toMatchObject([{id: 'a2', decision: 'exclude'}]);
  });
});

describe('OpenedRecord: a record that takes no answer', () => {
  const TWO_PEOPLE = 'Two people decide, so only your last answer can be taken back.';
  it.each<[string, Partial<ScreeningAssignmentRead>, ScreeningConfigRead, string, string | null]>([
    ['my answer, alone so far', {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}, TWO, 'Waiting for others', TWO_PEOPLE],
    [
      'my answer, and a colleague gave one',
      {status: 'decided', my_decision: mine('d1', 'exclude'), peer_decisions: [peer('d2', 'exclude')], outcome: outcome('consensus', 'exclude')},
      TWO,
      'Excluded',
      TWO_PEOPLE,
    ],
    [
      'a full-text answer',
      {status: 'decided', my_decision: mine('d1', 'include'), outcome: outcome('solo', 'include')},
      ONE,
      'Included',
      'This record already has a full-text answer.',
    ],
    ['decided by a colleague', {status: 'decided', peer_decisions: [peer('d2', 'exclude')], outcome: outcome('solo', 'exclude')}, ONE, 'Excluded', null],
    ['in review', {status: 'awaiting_others'}, TWO, 'In review', null],
    ['a viewer', {status: 'awaiting_others'}, {...ONE, ...VIEWER}, 'In review', null],
  ])('%s', async (_case, read, cfg, status, sentence) => {
    const {state} = backend({1: read});
    mount(cfg, 'all_records&article=art1');
    await reading('Barros');
    noAnswers();
    expect(screen.queryByRole('button', {name: 'Note'})).toBeNull();
    expect(screen.getByText(status)).toBeInTheDocument();
    if (sentence) expect(screen.getByText(sentence)).toBeInTheDocument();
    else expect(screen.queryByText(/can be taken back|full-text answer|no longer be changed/)).toBeNull();
    for (const pressed of ['e', 'm', 'i', 'Enter']) key(pressed);
    await pause(50);
    expect(state.decisions).toEqual([]);
    expect(address()).toBe('all_records&article=art1');
  });

  it('my last answer can be taken back there', async () => {
    const {state} = backend({1: {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}});
    state.undoable = {assignment_id: 'a1', decision_id: 'd1'};
    mount(TWO, 'title_abstract&article=art1');
    await reading('Barros');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    expect(state.undone).toMatchObject([{decision_id: 'd1'}]);
  });
});

describe('OpenedRecord: settling', () => {
  it('shows the answers and their notes, sends the ids shown and the suggestion, then opens the next', async () => {
    const {state} = backend({
      1: {...DIFFER, ai_suggestion: {id: 's1', suggestion: 'include', confidence: 0.8, reason: 'x', criteria: [], created_at: '2026-01-01T00:00:00Z', prompt_version: '1', engine: {}} as never},
      2: DIFFER,
    });
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    expect(screen.getAllByText('You').at(-1)!.parentElement).toHaveTextContent('You: Exclude');
    const notes = screen.getByRole('region', {name: 'Notes'});
    expect(notes).toHaveTextContent('YouWrong dose');
    expect(notes).toHaveTextContent('AnaAdults only');
    await userEvent.click(button('Note'));
    expect(noteField()).toHaveValue('');
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(address()).toBe('second_look&article=art2'));
    expect(state.rulings).toMatchObject([
      {id: 'a1', decision: 'include', rationale: 'We talked', ruled_on_decision_ids: ['d1', 'd2'], ai_suggestion_id: 's1'},
    ]);
    expect(state.decisions).toEqual([]);
    expect(await reading('Costa')).toHaveFocus();

    // After the last one, the list.
    key('e');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(await screen.findByText('Nothing needs a second look.')).toBeInTheDocument();
    expect(state.rulings).toHaveLength(2);
  });

  it('after the last of title/abstract comes the first of full text, in its own view', async () => {
    backend({1: DIFFER}, {fullText: [listRow(3, {phase: 'full_text', assignment_id: 'f3', status: 'conflict'})]});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    await waitFor(() => expect(address()).toBe('full_text&article=art3'));
  });

  it('there is no Maybe without a full-text step', async () => {
    const {state} = backend({1: DIFFER});
    mount(config({...TWO, full_text_reviewer_count: null}), 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Include']);
    key('m');
    await pause(50);
    expect(state.rulings).toEqual([]);
  });

  it('a settled record can be settled again; Keep writes nothing', async () => {
    const settled = {...DIFFER, status: 'decided', outcome: outcome('arbitrated', 'include')} as const;
    const {state} = backend({1: settled});
    mount(TWO, 'all_records&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Keep Include']);
    key('Enter');
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.rulings).toEqual([]);
    cleanup();

    mount(TWO, 'all_records&article=art1');
    await reading('Barros');
    key('e');
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.rulings).toMatchObject([{decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2']}]);
  });

  it('a stale 409 reloads and says so; the choice stays, and is sent on the new answers', async () => {
    const {state, patch} = backend({1: DIFFER});
    state.refusals = [
      () => {
        patch('a1', {peer_decisions: [peer('d3', 'maybe')]});
        return fail(409, 'SCREENING_STALE_DECISIONS');
      },
    ];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    expect(
      await screen.findByText('The answers changed since you opened this record. It has been reloaded.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ana').parentElement).toHaveTextContent('Ana: Maybe');
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    await pause(370);
    key('i');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toMatchObject([{decision: 'include', ruled_on_decision_ids: ['d1', 'd3']}]);
  });
});

describe('OpenedRecord: what was not stored stays', () => {
  it('a change without a connection: the choice and its note stay, and Retry sends them', async () => {
    const {state} = backend({1: CHANGEABLE});
    state.refusals = [offline];
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('Small');
    expect(address()).toBe('all_records&article=art1');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.decisions).toMatchObject([{decision: 'include', rationale: 'Small'}]);
  });

  it('…Keep then takes it back: what stood is what the server holds', async () => {
    const {state} = backend({1: CHANGEABLE});
    state.refusals = [offline];
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    key('i');
    await screen.findByRole('button', {name: 'Retry'});
    await pause(370);
    await userEvent.click(screen.getByRole('button', {name: /^Keep Exclude/}));
    await waitFor(() => expect(address()).toBe('all_records'));
    expect(state.decisions).toEqual([]);
  });

  it('…and kept over a ruling that did arrive, it goes without the note of the other one', async () => {
    const {state, patch} = backend({1: {...DIFFER, status: 'decided', outcome: outcome('arbitrated', 'include')}});
    state.refusals = [offline];
    mount(TWO, 'all_records&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Wrong dose');
    act(() => noteField().blur());
    await userEvent.click(button('Exclude'));
    await screen.findByRole('button', {name: 'Retry'});
    patch('a1', {outcome: outcome('arbitrated', 'exclude', true)}); // read only when it is sent again
    await pause(370);
    await userEvent.click(screen.getByRole('button', {name: /^Keep Include/}));
    await waitFor(() => expect(state.rulings).toHaveLength(1));
    expect(state.rulings[0].decision).toBe('include');
    expect(state.rulings[0].rationale ?? null).toBeNull();
  });

  it('a change the record takes no more: the choice, its note, the reason and Retry are there', async () => {
    const {state, patch} = backend({1: CHANGEABLE});
    state.refusals = [
      () => {
        patch('a1', {can_change: false});
        return fail(409, 'SCREENING_DECISION_FINAL');
      },
    ];
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    await pause(100); // and once the record is read again
    expect(answers()).toEqual(['Include']);
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('Small');
    expect(address()).toBe('all_records&article=art1');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.decisions).toMatchObject([{decision: 'include', rationale: 'Small'}]));
  });

  it.each(['refused', 'not sent'])('an answer that was %s counts as unsaved until it is stored or left', async (why) => {
    const {state} = backend({1: {}, 2: CHANGEABLE, 3: {}});
    if (why === 'refused') {
      state.refusals = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    } else {
      state.refusals = [offline];
      mount(ONE, 'title_abstract&read=1');
      await reading('Barros');
      key('e');
      await screen.findByRole('button', {name: 'Retry'});
      cleanup();
    }
    mount(ONE, 'all_records&article=art2');
    await reading('Costa');
    expect(closingAsks()).toBe(why === 'not sent');
    await userEvent.click(button('Include'));
    if (why === 'not sent') {
      await userEvent.click(button('Retry')); // the other record's
      await screen.findByText('Another answer had to be saved first. Send this one again.');
    } else await screen.findByText('This record already has all its reviewers.');

    expect(closingAsks()).toBe(true);
    await userEvent.click(button('Sign out'));
    const question = await screen.findByRole('alertdialog');
    expect(question).toHaveTextContent('answer');
    expect(signOut).not.toHaveBeenCalled();
    await userEvent.click(within(question).getByRole('button', {name: 'Keep editing'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    if (why === 'refused') await userEvent.click(button('All records'));
    else await userEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('all_records'));
    await waitFor(() => expect(closingAsks()).toBe(false));
    await userEvent.click(button('Sign out'));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it.each(['the answer', 'Retry'])(
    'a ruling not saved on a record that then closed is still a ruling, sent by %s',
    async (by) => {
      const {state, patch} = backend({1: DIFFER});
      state.refusals = [offline, () => fail(409, 'SCREENING_NOT_IN_CONFLICT')];
      mount(TWO, 'second_look&article=art1');
      await reading('Barros');
      key('e'); // my own answer was Exclude too
      await screen.findByRole('button', {name: 'Retry'});
      patch('a1', {can_resolve: false});
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(answers()).toEqual(['Exclude']));
      await pause(370);
      const press = () => userEvent.click(button(by === 'Retry' ? 'Retry' : 'Exclude'));
      await press();
      await waitFor(() => expect(state.refusals).toEqual([]));
      expect(state.decisions).toEqual([]);
      await pause(400);
      await press();
      await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2']}]));
      expect(state.decisions).toEqual([]);
    },
  );

  it('Retry sends the note as it reads now', async () => {
    const {state} = backend({1: DIFFER});
    state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    await screen.findByRole('button', {name: 'Retry'});
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked'}]));
  });

  it('nothing is typed while an answer is saved: the letters would answer the next record', async () => {
    const {state} = backend({1: DIFFER, 2: DIFFER});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    await userEvent.click(button('Include'));
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    expect(noteField()).toBeDisabled();
    expect(button('Note')).toBeDisabled();
    release();
    await reading('Costa');
    expect(button('Note')).toBeEnabled();
    expect(state.rulings).toMatchObject([{id: 'a1', rationale: 'We talked'}]);
  });

  it('a change refused after the person went back is said in the list, once to a screen reader', async () => {
    const {state} = backend({1: CHANGEABLE});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    state.refusals = [() => fail(409, 'SCREENING_PHASE_ADVANCED')];
    mount(ONE, 'all_records&article=art1');
    await reading('Barros');
    key('i');
    await screen.findByText('Saving…');
    key('Escape');
    await waitFor(() => expect(address()).toBe('all_records'));
    release();
    expect(await within(screen.getByRole('main')).findByText(/^Barros 2020: /)).toBeInTheDocument();
    expect(live()).toHaveTextContent(/^Barros 2020: /);
    expect(screen.getAllByRole('status').filter((each) => /Barros/.test(each.textContent))).toEqual([live()]);
  });

  it('a ruling while the answer of another record is not saved: that one first, then this one', async () => {
    const {state} = backend({1: {}, 2: DIFFER, 3: {}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&read=1');
    await reading('Barros');
    key('e');
    await screen.findByRole('button', {name: 'Retry'});
    cleanup();
    mount(TWO, 'second_look&article=art2');
    await reading('Costa');
    key('i');
    await pause(50);
    expect(screen.getByText('Barros 2020')).toBeInTheDocument();
    expect(button('Include')).toHaveAccessibleDescription(/Not saved/);
    expect(state.rulings).toEqual([]);
    await userEvent.click(button('Retry'));
    expect(await screen.findByText('Another answer had to be saved first. Send this one again.')).toBeInTheDocument();
    expect(state.decisions).toMatchObject([{id: 'a1', decision: 'exclude'}]);
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{id: 'a2', decision: 'include'}]));
  });

  it('Retry of a ruling a colleague made the same way meanwhile: it is theirs, and my note was not stored', async () => {
    const {state, patch} = backend({1: DIFFER, 2: DIFFER});
    state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await screen.findByRole('button', {name: 'Retry'});
    patch('a1', {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'include', false)});
    await userEvent.click(button('Retry'));
    expect(
      await screen.findByText('A colleague settled this record the same way. Your note was not stored.'),
    ).toBeInTheDocument();
    expect(live()).toHaveTextContent('A colleague settled this record the same way.');
    expect(state.rulings).toEqual([]);
    expect(address()).toBe('second_look&article=art1');
    expect(noteField()).toHaveValue('We talked');
    // Sent again, it is a ruling of mine.
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked'}]));
  });
});

describe('OpenedRecord: a colleague settles the record differently meanwhile', () => {
  const SAID = 'A colleague settled this record as Exclude meanwhile.';
  const theirs = {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'exclude')} as const;

  it.each(['the first try', 'Retry'])('%s does not override it: how it was settled shows, and the choice and note stay', async (sent) => {
    const {state, patch} = backend({1: DIFFER, 2: DIFFER});
    if (sent === 'Retry') state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    if (sent === 'Retry') {
      await userEvent.click(button('Include'));
      await screen.findByRole('button', {name: 'Retry'});
    }
    patch('a1', theirs);
    await userEvent.click(button(sent === 'Retry' ? 'Retry' : 'Include'));

    expect(await screen.findByText(SAID)).toBeInTheDocument();
    expect(live()).toHaveTextContent(SAID);
    expect(state.rulings).toEqual([]);
    expect(address()).toBe('second_look&article=art1');
    expect(answers()).toEqual(['Keep Exclude', 'Maybe', 'Include']);
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('We talked');
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();

    // Decided again with theirs in view.
    await pause(370);
    await userEvent.click(button('Include'));
    await waitFor(() =>
      expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked', seen_ruling_id: 'r9'}]),
    );
  });

  it('…and Keep takes theirs, and sends nothing', async () => {
    const {state, patch} = backend({1: DIFFER});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    patch('a1', theirs);
    key('i');
    await screen.findByText(SAID);
    await pause(370);
    await userEvent.click(screen.getByRole('button', {name: /^Keep Exclude/}));
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toEqual([]);
  });

  it('a ruling that had to wait for another answer is sent as it was given, though the list was read since', async () => {
    const {state, patch} = backend({1: {}, 2: DIFFER, 3: {}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&read=1');
    await reading('Barros');
    key('e');
    await screen.findByRole('button', {name: 'Retry'});
    cleanup();
    mount(TWO, 'second_look&article=art2');
    await reading('Costa');
    key('i');
    await pause(50);
    await userEvent.click(button('Retry')); // the other record's
    await screen.findByText('Another answer had to be saved first. Send this one again.');
    patch('a2', theirs);
    await act(() => client.invalidateQueries());
    await screen.findByRole('button', {name: /^Keep Exclude/});
    await userEvent.click(button('Retry'));
    expect(await screen.findByText(SAID)).toBeInTheDocument();
    expect(state.rulings).toEqual([]);
  });
});

describe('The focus never falls to the body', () => {
  it('All records opened from the home: its heading', async () => {
    backend({1: CHANGEABLE});
    mount(ONE, 'title_abstract');
    await userEvent.click(await screen.findByRole('button', {name: /All records/}));
    expect(address()).toBe('all_records');
    expect(screen.getByRole('heading', {name: 'All records'})).toHaveFocus();
  });

  it('the last record of Second look is settled: its heading', async () => {
    backend({1: DIFFER});
    mount(TWO, 'second_look');
    await userEvent.click(await screen.findByRole('button', {name: 'Barros title'}));
    await reading('Barros');
    key('i');
    await screen.findByText('Nothing needs a second look.');
    expect(screen.getByRole('heading', {name: 'Second look'})).toHaveFocus();
  });

  it('the focused row leaves the list: its heading', async () => {
    const {patch} = backend({1: DIFFER, 2: DIFFER});
    mount(TWO, 'second_look');
    const row = await screen.findByRole('button', {name: 'Costa title'});
    act(() => row.focus());
    patch('a2', {status: 'decided', can_resolve: true, outcome: outcome('arbitrated', 'include')});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(screen.getByRole('heading', {name: 'Second look'})).toHaveFocus();
  });

  it('…but one that nobody was in takes no focus', async () => {
    const {patch} = backend({1: DIFFER, 2: DIFFER});
    mount(TWO, 'second_look');
    const row = await screen.findByRole('button', {name: 'Costa title'});
    act(() => row.focus());
    act(() => row.blur());
    patch('a2', {status: 'decided', can_resolve: true, outcome: outcome('arbitrated', 'include')});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(document.body).toHaveFocus();
  });
});

describe('OpenedRecord: a record that is not there', () => {
  const GONE = 'That record is no longer here, or you may not open it.';
  const PLACES = [
    ['title_abstract&article=', 'title_abstract'],
    ['second_look&article=', 'second_look'],
    ['all_records&article=', 'all_records'],
  ];
  const CASES = PLACES.flatMap(([path, back]) =>
    ([null, 403, 404] as const).map((status) => [path, status ?? 'not in the read', back, status] as const),
  );
  it.each(CASES)('%s (%s) goes back with one sentence', async (path, _case, back, status) => {
    const {state} = backend({1: CHANGEABLE});
    state.unreadable = status;
    mount(ONE, `${path}${status ? 'art1' : 'nobody'}`);
    await waitFor(() => expect(address()).toBe(back));
    expect(await within(screen.getByRole('main')).findAllByText(GONE)).toHaveLength(1);
    expect(live()).toHaveTextContent(GONE);
  });

  it('…also to the queue, until the next step there, and to the home when nothing is left to read', async () => {
    backend({1: {}, 2: {}});
    mount(ONE, 'title_abstract&read=1&article=nobody');
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    await reading('Barros');
    expect(within(screen.getByRole('main')).getByText(GONE)).toBeInTheDocument();
    key('j');
    await reading('Costa');
    expect(within(screen.getByRole('main')).queryByText(GONE)).toBeNull();
    cleanup();
    clearAnswerQueues();

    backend({1: CHANGEABLE});
    mount(ONE, 'title_abstract&read=1&article=nobody');
    await waitFor(() => expect(address()).toBe('title_abstract'));
    expect(await within(screen.getByRole('main')).findByText(GONE)).toBeInTheDocument();
  });
});
