/** The full-text queue on its real reading screen and list, and a server that holds what was stored. */
import {QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, within} from '@testing-library/react';
import {SlidersHorizontal} from 'lucide-react';
import {http, HttpResponse} from 'msw';
import {BrowserRouter, MemoryRouter, useLocation, useSearchParams} from 'react-router';
import {expect, vi} from 'vitest';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SidePanelSlot} from '@/components/layout/SidePanel';
import {
  assignmentFor,
  DECIDE_URL,
  fail,
  FT,
  ftConfig,
  ok,
  records,
  RECORDS_URL,
  row,
} from '@/components/screening/__tests__/screening.fixtures';
import {Announcer} from '@/components/screening/title/Announcer';
import {RecordsPage} from '@/components/screening/title/RecordsPage';
import {TitleRecord} from '@/components/screening/title/TitleRecord';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate, ScreeningRecordRow} from '@/services/screeningService';
import {quiet} from '@/test/helpers/answerClock';
import {server} from '@/test/mocks/server';

export const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';
const FILES_URL = '*/api/v1/articles/:articleId/files';
const BLOCKS_URL = '*/api/v1/article-files/:fileId/text-blocks';

const REASONS = ['Not met: Adults', 'Animal study', 'Other'];
export const ABSTRACT = 'Adults walked every day.';
const CFG = ftConfig({title_abstract_decides: 'one_person', reviewer_count: 1, full_text_reviewer_count: 1, exclusion_reasons: ['Animal study']});
const NAMES = ['Barros', 'Costa', 'Dias'];

export const file = (n: number, overrides = {}) => ({
  id: `f${n}`,
  fileRole: 'MAIN',
  fileType: 'PDF',
  originalFilename: `main-${n}.pdf`,
  extractionStatus: 'parsed',
  bytes: 1,
  storageKey: `k/f${n}.pdf`,
  createdAt: '2026-06-21T00:00:00Z',
  ...overrides,
});

/** A full-text queue of `size` records, each with a PDF unless `state.files` says otherwise. */
export function backend(size = NAMES.length) {
  const listed = NAMES.slice(0, size).map((name, at) => {
    const n = at + 1;
    const said = {article_id: `art${n}`, queue_rank: n, title: `${name} title`, first_author: `${name}, X`, publication_year: 2020};
    return {
      text: row({...FT, ...said, assignment_id: `ft${n}`, has_pdf: true}),
      title: row({...said, assignment_id: `ta${n}`, status: 'included', my_decision: n === 3 ? null : 'include'}),
    };
  });
  const state = {
    answers: new Map<string, NonNullable<ScreeningAssignmentRead['my_decision']>>(),
    order: [] as string[],
    bodies: [] as Array<ScreeningDecisionCreate & {id: string}>,
    refusals: [] as Array<() => HttpResponse<never> | ReturnType<typeof fail>>,
    hold: null as Promise<void> | null,
    gone: new Set<string>(),
    files: new Map<string, unknown[]>(listed.map((_, at) => [`art${at + 1}`, [file(at + 1)]])),
    failFiles: false,
    reasons: REASONS,
    rows: listed.map(({text}) => text),
    /** Requests that would be about AI. */
    ai: [] as string[],
  };
  const read = (id: string): ScreeningAssignmentRead => {
    const mine = state.answers.get(id) ?? null;
    const base = assignmentFor(state.rows.find((one) => one.assignment_id === id)!);
    return {
      ...base,
      exclusion_reasons: state.reasons,
      article: {...base.article, abstract: ABSTRACT, authors: ['Barros X', 'Silva Y'], pmid: '123'},
      status: mine ? 'decided' : 'awaiting_me',
      my_decision: mine,
      can_change: mine !== null,
      outcome: mine && {kind: 'solo', decision: mine.decision, exclusion_reason: mine.exclusion_reason, reasons_differ: false, settled_by_me: false},
    };
  };
  const undoable = () => {
    const id = state.order.at(-1);
    return id === undefined ? null : {assignment_id: id, decision_id: state.answers.get(id)!.id, leaves_included: false};
  };
  const LISTED = {include: 'included', exclude: 'excluded', maybe: 'maybe', not_retrieved: 'not_retrieved'} as const;
  const shown = (one: ScreeningRecordRow) => {
    const mine = state.answers.get(one.assignment_id!);
    if (!mine) return one;
    return {
      ...one,
      status: LISTED[mine.decision],
      my_decision: mine.decision,
      my_exclusion_reason: mine.exclusion_reason,
      my_answered_at: mine.created_at,
      outcome: mine.decision,
    };
  };
  server.use(
    http.get('*/api/v1/projects/:projectId/screening/ai/*', ({request}) => {
      state.ai.push(request.url);
      return fail(404, 'NOT_FOUND');
    }),
    http.get(RECORDS_URL, ({request}) => {
      const criteria = {inclusion_criteria: ['Adults'], reviewer_count: 1};
      if (new URL(request.url).searchParams.get('phase') !== 'full_text') {
        return ok({...records(listed.map(({title}) => title)), ...criteria, undoable: null});
      }
      const rows = state.rows.filter((one) => !state.gone.has(one.assignment_id!)).map(shown);
      return ok({...records(rows, 'full_text'), ...criteria, exclusion_reasons: state.reasons, undoable: undoable()});
    }),
    http.get(ASSIGNMENT_URL, ({params}) => {
      const id = params.assignmentId as string;
      return state.gone.has(id) ? fail(404, 'NOT_FOUND') : ok(read(id));
    }),
    http.get(FILES_URL, ({params}) =>
      state.failFiles ? fail(500, 'INTERNAL_ERROR') : ok(state.files.get(params.articleId as string)),
    ),
    http.get(BLOCKS_URL, () => ok([])),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      const body = (await request.json()) as ScreeningDecisionCreate;
      await state.hold;
      const refused = state.refusals.shift();
      if (refused) return refused();
      state.bodies.push({id, ...body});
      state.answers.set(id, {
        id: `d${state.bodies.length}`,
        decision: body.decision,
        exclusion_reason: body.exclusion_reason ?? null,
        rationale: body.rationale ?? null,
        created_at: `2026-01-01T00:00:0${state.bodies.length}Z`,
      });
      state.order = [...state.order.filter((other) => other !== id), id];
      return ok(read(id));
    }),
    http.post(UNDO_URL, () => {
      const id = state.order.pop()!;
      state.answers.delete(id);
      return ok({assignment: read(id), undoable: undoable()});
    }),
  );
  return state;
}
export type Backend = ReturnType<typeof backend>;
export const offline = () => HttpResponse.error();
export const stored = (state: Backend) =>
  state.bodies.map(({id, decision, exclusion_reason: reason}) => `${id}:${decision}${reason ? `, ${reason}` : ''}`);
/** The record at `n` has no PDF: neither its row nor its files. */
export const withoutPdf = (state: Backend, n: number) => {
  state.files.set(`art${n}`, []);
  state.rows = state.rows.map((one, at) => (at === n - 1 ? {...one, has_pdf: false} : one));
};
export function held() {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {hold, release};
}

function Header() {
  const back = useHeaderBack();
  return (
    <header>
      {back && <button onClick={back.onBack}>{back.label}</button>}
      {useHeaderActions()}
      {usePanelToggle()}
    </header>
  );
}

const SETUP = {id: 'setup', label: 'Setup', icon: SlidersHorizontal, content: <p>Who decides here</p>};
function Screens() {
  const [params] = useSearchParams();
  const address = useLocation().search;
  const phase = params.get('screeningTab') === 'full_text' ? 'full_text' : 'title_abstract';
  const article = params.get('article');
  return (
    <>
      <output data-testid="address">{address}</output>
      <Announcer projectId="p1" />
      {article ? (
        <TitleRecord phase={phase} projectId="p1" config={CFG} view="list" show={null} record={article} views={[SETUP]} />
      ) : params.get('read') === '1' ? (
        <TitleRecord phase={phase} projectId="p1" config={CFG} view="queue" show={null} record={null} views={[SETUP]} />
      ) : address === '?tab=screening&screeningTab=full_text' ? (
        <RecordsPage
          phase="full_text"
          projectId="p1"
          config={CFG}
          check={undefined}
          request={{requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()}}
          onSetup={vi.fn()}
          onAiMatch={vi.fn()}
          show={null}
        />
      ) : (
        <p>Another screen</p>
      )}
    </>
  );
}

export let client: AppQueryClient;
/** `browser`: on the browser's own history, whose Back is heard as in the app. */
export function mount(path = 'full_text&read=1', {browser = false} = {}) {
  const at = `/projects/p1?tab=screening&screeningTab=${path}`;
  if (browser) {
    window.history.replaceState({idx: 0}, '', '/projects/p1?tab=screening&screeningTab=full_text');
    window.history.pushState({idx: 1}, '', at);
  }
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  client.setQueryData(screeningKeys.config('p1'), CFG);
  const app = (
    <ProjectProvider>
      <SidebarProvider>
        <HeaderActionsProvider>
          <Header />
          <main>
            <Screens />
          </main>
          <SidePanelSlot />
        </HeaderActionsProvider>
      </SidebarProvider>
    </ProjectProvider>
  );
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        {browser ? (
          <BrowserRouter>
            <LeaveGuardDialog />
            {app}
          </BrowserRouter>
        ) : (
          <MemoryRouter initialEntries={[at]}>{app}</MemoryRouter>
        )}
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

export const title = (name: string) => screen.findByRole('heading', {name: `${name} title`});
/** The record is on screen and its quiet has passed. */
export const reading = async (name: string) => {
  const heading = await title(name);
  quiet();
  return heading;
};
export const pdfBox = () => screen.findByRole('region', {name: 'PDF pages'});
export const key = (name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, {key: name, ...init});
export const button = (name: string | RegExp) => screen.getByRole('button', {name});
export const live = () => document.querySelector('body > [role="status"]')!;
export const address = () => screen.getByTestId('address').textContent;
export const QUESTION = {name: 'Which criterion rules it out?'};
export const question = () => screen.getByRole('group', QUESTION);
export const noQuestion = () => expect(screen.queryByRole('group', QUESTION)).toBeNull();
export const panel = () => screen.getByRole('complementary', {name: 'Criteria'});
export const offers = () =>
  within(screen.getByRole('group', {name: 'Your answer'}))
    .getAllByRole('button')
    .map((one) => one.textContent!.replace(/(?<=[a-z])[EIN]$/, ''));
/** Exclude, which gives a second press its own time. */
export const ask = () => {
  key('e');
  quiet();
};
