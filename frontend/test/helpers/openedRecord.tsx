/** One record of either phase opened by its address, with the real screens around it, and a server that holds what was stored. */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {use, useEffect} from 'react';
import {MemoryRouter, useLocation, useNavigate, useSearchParams, type NavigateFunction} from 'react-router';
import {expect, vi} from 'vitest';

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
} from '@/components/screening/__tests__/screening.fixtures';
import {Announcer} from '@/components/screening/title/Announcer';
import {RecordsPage} from '@/components/screening/title/RecordsPage';
import {SecondLook} from '@/components/screening/title/SecondLook';
import {TitleRecord} from '@/components/screening/title/TitleRecord';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {useGuardedAction} from '@/hooks/useLeaveGuard';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {screeningPlace} from '@/lib/screening/place';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningConfigRead,
  ScreeningDecisionCreate,
  ScreeningRecordRow,
  ScreeningRecordsRead,
} from '@/services/screeningService';
import {held} from '@/test/helpers/held';
import {quiet} from '@/test/helpers/answerClock';
import {server} from '@/test/mocks/server';
const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';
const FILES_URL = '*/api/v1/articles/:articleId/files';

export const ONE = config({title_abstract_decides: 'one_person', reviewer_count: 1, full_text_reviewer_count: 1});
export const TWO = config({title_abstract_decides: 'two_people', reviewer_count: 2, full_text_reviewer_count: 1});

type Decision = ScreeningDecisionCreate['decision'];
type Outcome = NonNullable<ScreeningAssignmentRead['outcome']>;
export const mine = (id: string, decision: Decision, rationale: string | null = null, reason: string | null = null) => ({
  id,
  decision,
  exclusion_reason: reason,
  rationale,
  created_at: '2026-01-01T00:00:00Z',
});
export const peer = (
  id: string,
  decision: Decision,
  name = 'Ana',
  rationale: string | null = null,
  reason: string | null = null,
) => ({
  ...mine(id, decision, rationale, reason),
  reviewer_id: `u-${name}`,
  reviewer_name: name,
});
export const outcome = (
  kind: Outcome['kind'],
  decision: Decision,
  settledByMe = false,
  reason: string | null = null,
  settledByName: string | null = null,
): Outcome => ({
  kind,
  decision,
  exclusion_reason: reason,
  reasons_differ: false,
  settled_by_me: settledByMe,
  settled_by_name: settledByName,
});

const NAMES = ['Barros', 'Costa', 'Dias'];
export const listRow = (n: number, overrides: Partial<ScreeningRecordRow> = {}) =>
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

type Reads = Record<number, Partial<ScreeningAssignmentRead>>;
/** The reasons of a full-text record, in the order of their numbers. */
const REASONS = ['Not met: Adults', 'Animal study', 'Wrong dose', 'Other'];

/**
 * Records by number, each as the server reads it; the rows follow the reads. `texts`: the same of full
 * text, assignment `f1` of article `art1`, each with a PDF unless `state.withoutPdf` has its article.
 */
export function backend(
  reads: Reads,
  {
    fullText = [],
    texts = {},
    /** The inclusion criteria of the protocol, as the title/abstract list has them. */
    inclusion = [],
    onList = () => {},
  }: {fullText?: ScreeningRecordRow[]; texts?: Reads; inclusion?: string[]; onList?: () => void} = {},
) {
  const listed = (prefix: string, of: Reads, more: Partial<ScreeningAssignmentRead> = {}) =>
    Object.entries(of).map(([n, read]) => {
      const id = `${prefix}${n}`;
      return [id, {...assignmentFor(listRow(Number(n), {assignment_id: id})), ruling_id: null, ...more, ...read}] as const;
    });
  const state = {
    reads: new Map([...listed('a', reads), ...listed('f', texts, {exclusion_reasons: REASONS})]),
    withoutPdf: new Set<string>(),
    /** Articles with answers in data extraction or quality assessment, said of an included one. */
    inForms: new Set<string>(),
    decisions: [] as Array<ScreeningDecisionCreate & {id: string}>,
    rulings: [] as Array<ScreeningArbitrationCreate & {id: string}>,
    undone: [] as unknown[],
    /** When the person's own sorted list was learned; the places are the reverse of the starting order. */
    sortedAt: null as string | null,
    undoable: null as ScreeningRecordsRead['undoable'],
    /** What the AI decided alone, by assignment id: it stands while the person has no answer. */
    byAi: new Map<string, NonNullable<ScreeningRecordRow['ai_decision']>>(),
    /** What the next writes meet, one each. */
    refusals: [] as Refusal[],
    unreadable: null as number | null,
    hold: null as Promise<void> | null,
  };
  const patch = (id: string, read: Partial<ScreeningAssignmentRead>) => {
    state.reads.set(id, {...state.reads.get(id)!, ...read});
    return state.reads.get(id)!;
  };
  const rows = (prefix: 'a' | 'f') =>
    [...state.reads].filter(([id]) => id.startsWith(prefix)).map(([id, read]) => {
      const n = Number(id.slice(1));
      let status: ScreeningRecordRow['status'] = 'in_review';
      if (read.status === 'decided' && read.outcome) status = LISTED[read.outcome.decision];
      else if (read.status === 'awaiting_me') status = 'to_screen';
      else if (read.status === 'conflict') status = 'conflict';
      else if (read.my_decision) status = 'waiting';
      return listRow(n, {
        status,
        outcome: read.outcome?.decision ?? null,
        outcome_kind: read.outcome?.kind ?? null,
        ai_decision: read.outcome?.kind === 'ai' ? state.byAi.get(id) : null,
        ...(prefix === 'a' && state.sortedAt && {my_place: 99 - n}),
        my_decision: read.my_decision?.decision ?? null,
        my_answered_at: read.my_decision?.created_at ?? null,
        form_answers: status === 'included' && state.inForms.has(`art${n}`),
        ...(prefix === 'f' && {
          phase: 'full_text' as const,
          assignment_id: id,
          my_exclusion_reason: read.my_decision?.exclusion_reason ?? null,
          has_pdf: !state.withoutPdf.has(`art${n}`),
        }),
      });
    });
  const write = async (): Promise<ReturnType<Refusal> | undefined> => {
    if (state.hold) await state.hold;
    return state.refusals.shift()?.();
  };
  server.use(
    http.get(RECORDS_URL, ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase');
      const undoable = (prefix: string) => (state.undoable?.assignment_id.startsWith(prefix) ? state.undoable : null);
      if (phase === 'full_text') {
        const read = records([...rows('f'), ...fullText], 'full_text');
        return ok({...read, inclusion_criteria: ['Adults'], exclusion_reasons: REASONS, undoable: undoable('f')});
      }
      onList();
      return ok({...records(rows('a')), inclusion_criteria: inclusion, my_order_at: state.sortedAt, undoable: undoable('a')});
    }),
    http.get(FILES_URL, ({params}) => {
      const id = params.articleId as string;
      const main = {
        id: `file-${id}`,
        fileRole: 'MAIN',
        fileType: 'PDF',
        originalFilename: 'main.pdf',
        extractionStatus: 'parsed',
        bytes: 1,
        storageKey: id,
        createdAt: '2026-01-01T00:00:00Z',
      };
      return ok(state.withoutPdf.has(id) ? [] : [main]);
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
      const reason = body.exclusion_reason ?? null;
      const stands = state.reads.get(id)!.my_decision;
      // An equal answer stores nothing, but where it names the one that stands.
      if (
        stands?.decision === body.decision &&
        stands.exclusion_reason === reason &&
        stands.rationale === (body.rationale ?? null) &&
        body.confirms_decision_id !== stands.id
      ) return ok(state.reads.get(id));
      state.decisions.push({id, ...body});
      const decision = mine(`new${state.decisions.length}`, body.decision, body.rationale ?? null, reason);
      state.undoable = {
        assignment_id: id,
        decision_id: decision.id,
        // The answer before it comes back.
        leaves_included: body.decision === 'include' && stands?.decision !== 'include' && state.inForms.has(`art${id.slice(1)}`),
      };
      return ok(
        patch(id, {
          status: 'decided',
          my_decision: decision,
          can_change: true,
          outcome: outcome('solo', body.decision, false, reason),
        }),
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
          outcome: outcome('arbitrated', body.decision!, true, body.exclusion_reason ?? null),
        }),
      );
    }),
    http.post(UNDO_URL, async ({request}) => {
      state.undone.push(await request.json());
      const id = state.undoable!.assignment_id;
      state.undoable = null;
      const before = state.byAi.has(id)
        ? ({status: 'decided', can_answer: true, outcome: outcome('ai', state.byAi.get(id)!.decision)} as const)
        : ({status: 'awaiting_me', outcome: null} as const);
      return ok({
        assignment: patch(id, {...before, my_decision: null, can_change: false}),
        undoable: null,
      });
    }),
  );
  return {state, patch};
}
export const offline = () => HttpResponse.error();

export const signOut = vi.fn();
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

/** As the browser's Back and Forward, or a link, would. */
export let navigate: NavigateFunction;
function Navigator() {
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  }, [go]);
  return null;
}

const request = {requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()};
/** Another section, whose page is still loading until `release`. */
export let elsewhere = held();
function Elsewhere() {
  use(elsewhere.promise);
  return <p>Another section</p>;
}
function Screens({cfg}: {cfg: ScreeningConfigRead}) {
  const [params] = useSearchParams();
  const {view, phase, show, record} = screeningPlace(params, {canManage: false});
  let page = (
    <RecordsPage phase="title_abstract" projectId="p1" config={cfg} show={show} check={undefined} request={request} onSetup={vi.fn()} onAiMatch={vi.fn()} />
  );
  if (phase === 'full_text' && record === null && view !== 'queue') page = <p>Full text here</p>;
  else if (record !== null || view === 'queue') {
    page = <TitleRecord phase={phase} projectId="p1" config={cfg} view={view} record={record} show={show} views={[]} />;
  } else if (view === 'second_look') page = <SecondLook projectId="p1" config={cfg} />;
  if (params.get('tab') !== 'screening') page = <Elsewhere />;
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <Navigator />
      <Announcer projectId="p1" />
      <main>{page}</main>
    </>
  );
}

export let client: AppQueryClient;
/** `before`: what the cache holds as the screen opens. */
export function mount(cfg: ScreeningConfigRead, path: string, before?: (cache: AppQueryClient) => void) {
  elsewhere = held();
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  // The full-text queue reads its list only once the config says that there is that step.
  client.setQueryData(screeningKeys.config('p1'), cfg);
  before?.(client);
  const page = (now: ScreeningConfigRead) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=${path}`]}>
          <SidebarProvider>
            <HeaderActionsProvider>
              <Header />
              <Screens cfg={now} />
              <SidePanelSlot />
              <LeaveGuardDialog />
            </HeaderActionsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(page(cfg));
  /** Another choice arrives while the screen is open. */
  const choose = (now: ScreeningConfigRead) =>
    act(() => {
      client.setQueryData(screeningKeys.config('p1'), now);
      view.rerender(page(now));
    });
  return {...view, choose};
}

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
/** What a timer sets in it is drawn only at the end of an `act`: the second one is for what that asks for. */
export const pause = async (ms: number) => {
  await wait(ms);
  await wait(30);
};
/** The record is on screen and its quiet has passed. */
export const reading = async (name: string) => {
  const heading = await screen.findByRole('heading', {name: `${name} title`});
  quiet();
  return heading;
};
/**
 * An answer was not saved: the message comes first, then the focus moves and the quiet starts again.
 * It goes to Retry, or to the title of the record where the answer has to be given again.
 */
export const notSaved = async (focused = () => button('Retry')) => {
  await waitFor(() => expect(focused()).toHaveFocus());
  quiet();
};
export const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, {key: name});
export const button = (name: string) => screen.getByRole('button', {name});
export const answers = () =>
  within(screen.getByRole('group', {name: 'Your answer'}))
    .getAllByRole('button')
    .map((each) => each.textContent!.replace(/[EMIN↵]$/, ''));
export const noAnswers = () => expect(screen.queryByRole('group', {name: 'Your answer'})).toBeNull();
export const live = () => document.querySelector('body > [role="status"]')!;
export const address = () => screen.getByTestId('address').textContent!.replace('?tab=screening&screeningTab=', '');
/** The answer bar with its line. */
export const bar = () => screen.getByRole('group', {name: 'Your answer'}).closest<HTMLElement>('div.border-t')!;
export const noteField = () => screen.getByLabelText('Note (optional)');

export const CHANGEABLE = {
  status: 'decided',
  my_decision: mine('d1', 'exclude'),
  can_change: true,
  outcome: outcome('solo', 'exclude'),
} as const;
export const DIFFER = {
  status: 'conflict',
  my_decision: mine('d1', 'exclude', 'Wrong dose'),
  peer_decisions: [peer('d2', 'include', 'Ana', 'Adults only')],
  can_resolve: true,
} satisfies Partial<ScreeningAssignmentRead>;

/** Whether the browser asks before the window closes. */
export const closingAsks = () => !window.dispatchEvent(new Event('beforeunload', {cancelable: true}));
