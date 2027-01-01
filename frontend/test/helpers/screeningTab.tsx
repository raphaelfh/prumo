/** The real Screening tab with its header, view switch and panel, and a server that holds both phases. */
import {QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen} from '@testing-library/react';
import {http} from 'msw';
import {use, useEffect} from 'react';
import {MemoryRouter, useLocation, useNavigate, useSearchParams, type NavigateFunction} from 'react-router';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SidePanelSlot} from '@/components/layout/SidePanel';
import {SectionViewSwitcher} from '@/components/navigation/SectionViewSwitcher';
import {ScreeningTab} from '@/components/screening/ScreeningTab';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead, ScreeningOrderRead, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';
import {group} from '@/test/helpers/duplicateGroups';
import {role} from '@/test/helpers/memberRole';
import {server} from '@/test/mocks/server';
import {
  assignmentFor,
  config,
  fail,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';

export const PROJECT = '*/api/v1/projects/:projectId';
export const CONFIG_URL = `${PROJECT}/screening/config`;
export const POLICY_URL = `${PROJECT}/screening/policy`;
export const ORDER_URL = `${PROJECT}/screening/order`;
// The status read (GET) and the request for a check (POST) share the path.
export const CHECK_URL = `${PROJECT}/duplicates/check`;

export const TITLE_ROWS = [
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
export const FULL_ROWS = [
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

export const checkRead = (over: Partial<DuplicateCheckRead> = {}): DuplicateCheckRead => ({
  status: 'done',
  finished_at: '2026-10-01T10:00:00Z',
  records: 2,
  outdated: false,
  ...over,
});

export const FULL_TEXT = {full_text_reviewer_count: 1, full_text_enrolled: 2};
export const NO_CHOICE = {reviewer_count: null, full_text_reviewer_count: null};

/** What the server holds; a test may change it between reads. */
export function backend(cfg: ScreeningConfigRead = config(FULL_TEXT)) {
  role.isManager = cfg.can_manage;
  const state = {
    config: cfg,
    title: TITLE_ROWS as ScreeningRecordRow[],
    fullText: FULL_ROWS as ScreeningRecordRow[],
    groups: [group('k1', ['b1'])],
    /** What the read of the duplicate check waits for. */
    holdCheck: null as Promise<void> | null,
    /** What the read of the records waits for. */
    holdRecords: null as Promise<void> | null,
    configReads: 0,
    checkReads: 0,
    recordReads: [] as (string | null)[],
    answers: [] as unknown[],
    /** The person's own sorting; null: an API that does not know it. */
    order: null as ScreeningOrderRead | null,
    orderReads: 0,
    /** The places while it is on, by assignment id. */
    places: {} as Record<string, number>,
    /** What the next save of the switch meets. */
    refuseOrder: null as (() => Promise<Response> | Response) | null,
  };
  const titleRead = (): ScreeningRecordsRead => {
    const isSorted = state.order?.is_on === true && state.order.learned_at !== null;
    return {
      ...records(state.title.map((r) => ({...r, my_place: isSorted ? state.places[r.assignment_id!] : null}))),
      my_order_at: isSorted ? state.order!.learned_at : null,
      reviewer_count: state.config.reviewer_count,
    };
  };
  const ofPhase = (phase: string | null): ScreeningRecordsRead =>
    phase === 'full_text' ? records(state.fullText, 'full_text') : titleRead();
  server.use(
    http.get(CONFIG_URL, () => {
      state.configReads += 1;
      return ok(state.config);
    }),
    http.get(RECORDS_URL, async ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase');
      state.recordReads.push(phase);
      await state.holdRecords;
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
    http.get(CHECK_URL, async () => {
      state.checkReads += 1;
      await state.holdCheck;
      return ok({check: checkRead(), groups: state.groups.length, removed: 0});
    }),
    http.get(POLICY_URL, () =>
      ok({title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true}),
    ),
    http.post(`${POLICY_URL}/preview`, () => {
      const nothing = {decided_stay: 0, reopen: 0, stop_waiting: 0};
      return ok({title_abstract: nothing, full_text: nothing, affected: 0, affected_titles: []});
    }),
    http.get(ORDER_URL, () => {
      state.orderReads += 1;
      return state.order ? ok(state.order) : fail(404, 'NOT_FOUND');
    }),
    http.put(ORDER_URL, async ({request}) => {
      const {is_on: isOn} = (await request.json()) as {is_on: boolean};
      const refused = await state.refuseOrder?.();
      if (refused) return refused;
      state.order = {...state.order!, is_on: isOn};
      return ok(state.order);
    }),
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
/** As the browser's Back would. */
export let navigate: NavigateFunction;
/** As a link of the shell would: it asks when something would be lost. */
export let leave: ReturnType<typeof useGuardedNavigate>;
function Navigator() {
  const go = useNavigate();
  const ask = useGuardedNavigate();
  useEffect(() => {
    navigate = go;
    leave = ask;
  }, [go, ask]);
  return null;
}
/** While set, another section cannot be drawn: the press is made and Screening is still on screen. */
export const drawing = {held: null as Promise<void> | null};
/** Another section of the project has none of Screening. */
function AnotherSection() {
  if (drawing.held) use(drawing.held);
  return <p>Another section</p>;
}
function Section() {
  return useSearchParams()[0].get('tab') === 'screening' ? <ScreeningTab projectId="p1" /> : <AnotherSection />;
}
const Address = () => <output data-testid="address">{useLocation().search}</output>;

export let client: AppQueryClient;

/** The person came from Articles. */
export function open(place = '') {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={['/projects/p1?tab=articles', `/projects/p1?tab=screening${place && `&${place}`}`]} initialIndex={1}>
        <ProjectProvider>
          <Navigator />
          <LeaveGuardDialog />
          <SidebarProvider>
            <HeaderActionsProvider>
              <div>
                <Header />
                <main>
                  <Section />
                </main>
                <SidePanelSlot />
              </div>
              <Address />
            </HeaderActionsProvider>
          </SidebarProvider>
        </ProjectProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

export const address = () => screen.getByTestId('address').textContent;
export const button = (name: string | RegExp) => screen.getByRole('button', {name});
export const secondLookTab = () => screen.getByRole('tab', {name: /^To resolve/});
/** The header's, not the panel's own menu, which carries the same name while Setup shows. */
export const setupButton = () =>
  screen.getAllByRole('button', {name: 'Setup'}).find((found) => found.hasAttribute('aria-pressed'))!;
export const press = (key: string, init: object = {}) => fireEvent.keyDown(document.body, {key, ...init});
export const togglePanel = () => press('b', {code: 'KeyB', ctrlKey: true, metaKey: true, shiftKey: true});
export const setupPanel = () => screen.findByRole('complementary', {name: 'Setup'});

const listed = async (title: string, heading: string) => {
  await screen.findByRole('checkbox', {name: `Select ${title}`});
  return screen.findByRole('heading', {name: heading});
};
export const SCREENS = {
  list: () => listed('Left to read', '1 left'),
  queue: () => screen.findByRole('heading', {name: 'Left to read'}),
  'every record': () => listed('Answered twice', '1 left'),
  'to resolve': () => screen.findByRole('heading', {name: /to resolve$/}),
  'full-text queue': () => screen.findByRole('heading', {name: 'First report'}),
  'full text': () => listed('First report', '1 left'),
  'every full text': () => listed('Report in question', '1 left'),
  duplicates: () => screen.findByRole('heading', {name: 'Group 1 of 1'}),
  record: () => screen.findByRole('heading', {name: 'Answered twice'}),
  'full-text record': () => screen.findByRole('heading', {name: 'First report'}),
};
