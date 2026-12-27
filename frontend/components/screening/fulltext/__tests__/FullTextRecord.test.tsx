/**
 * The reading screen of the full-text queue, from the first record to the last: the PDF, the reason of
 * an Exclude, a record without a PDF, Skip, and where the focus is after each. Real copy, queues,
 * panel, viewer and header; the API and the PDF engine are mocked.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SlidersHorizontal} from 'lucide-react';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useSearchParams} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'reviewer'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('@/services/articlesService', async (original) => ({
  ...(await original<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(async () => ({ok: true, data: {doi: null}})),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
  uploadArticleFile: vi.fn(),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

/** What the viewer was asked to load, and whether it fails. */
const pdf = vi.hoisted(() => ({loads: [] as unknown[], error: null as Error | null}));
vi.mock('@/pdf-viewer/engines/pdfjs', async () => {
  const {createMockEngine} = await import('@/pdf-viewer/engines/mock');
  const engine = createMockEngine({numPages: 3});
  return {
    pdfJsEngine: {
      load: async (source: unknown) => {
        pdf.loads.push(source);
        if (pdf.error) throw pdf.error;
        return engine.load(source as never);
      },
    },
  };
});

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
} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {Announcer} from '@/components/screening/title/Announcer';
import {TitleHome} from '@/components/screening/title/TitleHome';
import {TitleRecord} from '@/components/screening/title/TitleRecord';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions, useHeaderBack, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import {mockViewport} from '@/pdf-viewer/__tests__/mockViewport';
import {uploadArticleFile} from '@/services/articlesService';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate, ScreeningRecordRow} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';
const FILES_URL = '*/api/v1/articles/:articleId/files';
const BLOCKS_URL = '*/api/v1/article-files/:fileId/text-blocks';

const REASONS = ['Not met: Adults', 'Animal study', 'Other'];
const ABSTRACT = 'Adults walked every day.';
const CFG = ftConfig({title_abstract_decides: 'one_person', reviewer_count: 1, full_text_reviewer_count: 1, exclusion_reasons: ['Animal study']});
const NAMES = ['Barros', 'Costa', 'Dias'];

const file = (n: number, overrides = {}) => ({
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
function backend(size = NAMES.length) {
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
    return id === undefined ? null : {assignment_id: id, decision_id: state.answers.get(id)!.id};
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
type Backend = ReturnType<typeof backend>;
const offline = () => HttpResponse.error();
const stored = (state: Backend) =>
  state.bodies.map(({id, decision, exclusion_reason: reason}) => `${id}:${decision}${reason ? `, ${reason}` : ''}`);
/** The record at `n` has no PDF: neither its row nor its files. */
const withoutPdf = (state: Backend, n: number) => {
  state.files.set(`art${n}`, []);
  state.rows = state.rows.map((one, at) => (at === n - 1 ? {...one, has_pdf: false} : one));
};
function held() {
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
        <TitleRecord phase={phase} projectId="p1" config={CFG} view="home" record={article} views={[SETUP]} />
      ) : params.get('read') === '1' ? (
        <TitleRecord phase={phase} projectId="p1" config={CFG} view="queue" record={null} views={[SETUP]} />
      ) : address === '?tab=screening&screeningTab=full_text' ? (
        <TitleHome
          phase="full_text"
          projectId="p1"
          config={CFG}
          check={undefined}
          request={{requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()}}
          onSetup={vi.fn()}
          onMethods={vi.fn()}
        />
      ) : (
        <p>Another screen</p>
      )}
    </>
  );
}

let client: AppQueryClient;
function mount(path = 'full_text&read=1') {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  client.setQueryData(screeningKeys.config('p1'), CFG);
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=${path}`]}>
          <SidebarProvider>
            <HeaderActionsProvider>
              <Header />
              <main>
                <Screens />
              </main>
              <SidePanelSlot />
            </HeaderActionsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const title = (name: string) => screen.findByRole('heading', {name: `${name} title`});
/** The record is on screen and its quiet has passed. */
const reading = async (name: string) => {
  const heading = await title(name);
  quiet();
  return heading;
};
const pdfBox = () => screen.findByRole('region', {name: 'PDF pages'});
const key = (name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, {key: name, ...init});
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const live = () => document.querySelector('body > [role="status"]')!;
const address = () => screen.getByTestId('address').textContent;
const QUESTION = {name: 'Which criterion rules it out?'};
const question = () => screen.getByRole('group', QUESTION);
const noQuestion = () => expect(screen.queryByRole('group', QUESTION)).toBeNull();
const panel = () => screen.getByRole('complementary', {name: 'Criteria'});
const offers = () =>
  within(screen.getByRole('group', {name: 'Your answer'}))
    .getAllByRole('button')
    .map((one) => one.textContent!.replace(/(?<=[a-z])[EIN]$/, ''));
/** Exclude, which gives a second press its own time. */
const ask = () => {
  key('e');
  quiet();
};

beforeEach(() => {
  cover.value = false;
  pdf.loads = [];
  pdf.error = null;
  localStorage.clear();
  setSingleKeys(true);
  mockViewport(300);
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('Full text: the reason of an Exclude', () => {
  it('E, then a digit stores Exclude with that reason and opens the next record, its title focused', async () => {
    const state = backend();
    mount();
    expect(await reading('Barros')).toHaveFocus();
    ask();
    expect(stored(state)).toEqual([]);
    key('2');
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    noQuestion();
    expect(screen.getByText('You: Exclude,')).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Exclude, Animal study saved'));
  });

  it.each([
    ['the panel open on Criteria: asked there', false, true],
    ['the panel closed: the list rises above the bar', false, false],
    ['at 390: the list rises above the bar', true, false],
  ])('%s, under one heading', async (_where, covers, inPanel) => {
    cover.value = covers;
    backend();
    mount();
    await reading('Barros');
    if (!covers && !inPanel) await userEvent.click(button('Toggle side panel'));
    (await title('Barros')).focus();
    ask();
    const main = screen.getByRole('main');
    expect(main.contains(question())).toBe(!inPanel);
    if (inPanel) expect(panel()).toContainElement(question());
    else expect(question().closest('section')).toHaveClass('max-h-[60%]');
    expect(screen.getByText(inPanel ? 'Choose one in the panel.' : 'Choose one above.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', QUESTION)).toHaveLength(1);
    // A panel that closes is there until it has slid away.
    await waitFor(() => expect(screen.queryByRole('heading', {name: 'Criteria'})).toBeNull());
    expect(within(question()).getAllByRole('button').map((one) => one.textContent)).toHaveLength(3);
  });

  it('Setup open: a click on Exclude ends the visit and asks, a digit answers', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Setup'));
    expect(await screen.findByText('Who decides here')).toBeVisible();
    await userEvent.click(button('Exclude'));
    expect(screen.getByText('Who decides here')).not.toBeVisible();
    expect(panel()).toContainElement(question());
    expect(screen.getByRole('heading', QUESTION)).toHaveFocus();
    quiet();
    key('1');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Not met: Adults']));
  });

  it('Setup open: Esc then cancels only the question', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Setup'));
    await userEvent.click(button('Exclude'));
    quiet();
    key('Escape');
    noQuestion();
    expect(address()).toContain('read=1');
    expect(panel()).toBeInTheDocument();
    expect(button('Exclude')).toHaveFocus();
  });

  it('the criteria are numbered before E, from the record itself', async () => {
    const state = backend();
    state.reasons = ['Not met: Adults', 'A reason of the record', 'Other'];
    mount();
    await reading('Barros');
    expect(within(panel()).getAllByRole('listitem').map((one) => one.textContent!.trim())).toEqual([
      '1 Adults',
      '2 A reason of the record',
      '3 Other',
    ].map((text) => expect.stringMatching(text.replace(' ', '\\s+'))));
    expect(within(panel()).queryByRole('button', {name: /Adults/})).toBeNull();
  });
});

describe.each([
  ['the panel', false],
  ['the raised list', true],
])('Full text: the focus, from %s', (_from, covers) => {
  beforeEach(() => {
    cover.value = covers;
  });

  it('E goes to the heading of the question, and Enter there picks nothing', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    expect(screen.getByRole('heading', QUESTION)).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(question()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it.each(['Esc', 'Cancel'])('%s goes to Exclude', async (how) => {
    backend();
    mount();
    await reading('Barros');
    ask();
    if (how === 'Esc') key('Escape');
    else await userEvent.click(button('Cancel'));
    noQuestion();
    expect(button('Exclude')).toHaveFocus();
  });

  it.each(['mouse', 'touch'])('a reason by %s goes to the title of the next record', async (pointer) => {
    const user = userEvent.setup();
    const state = backend();
    mount();
    await reading('Barros');
    const press = (target: Element) =>
      pointer === 'mouse' ? user.click(target) : user.pointer({keys: '[TouchA]', target});
    await press(button('Exclude'));
    quiet();
    await press(within(question()).getByRole('button', {name: /Other/}));
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
  });

  it('Skip goes to the title of the next record', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Skip'));
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('a refusal of another answer closes the question and goes to the title', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    mount();
    await reading('Barros');
    key('i');
    const next = await reading('Costa');
    ask();
    expect(question()).toBeInTheDocument();
    release();
    await waitFor(noQuestion);
    expect(next).toHaveFocus();
    expect(stored(state)).toEqual([]);
  });

  it('an answer that did not save goes to Retry, which stores it with its reason', async () => {
    const state = backend();
    state.refusals = [offline];
    mount();
    await reading('Barros');
    ask();
    key('2');
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(await title('Barros')).toBeInTheDocument();
    expect(screen.getByText('Not saved.')).toBeInTheDocument();
    expect(screen.getByText('Your answer: Exclude,').parentElement).toHaveTextContent('Animal study');
    noQuestion();
    quiet();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    await title('Costa');
  });

  it('a reason that left the protocol: not saved, the new list, no Retry, and the title', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [
      () => {
        state.reasons = ['Not met: Adults', 'Other'];
        return fail(409, 'SCREENING_UNKNOWN_EXCLUSION_REASON');
      },
    ];
    mount();
    await reading('Barros');
    ask();
    key('2');
    await title('Costa');
    release();
    const back = await title('Barros');
    await waitFor(() => expect(back).toHaveFocus());
    expect(screen.getByText("The protocol's exclusion reasons changed. Pick again.")).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
    quiet();
    ask();
    await waitFor(() => expect(within(question()).getAllByRole('button')).toHaveLength(2));
    key('2');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
  });
});

describe('Full text: the PDF', () => {
  it('a title cut to one line, the authors and my own earlier answer; the whole title on a click', async () => {
    backend();
    mount();
    const heading = await reading('Barros');
    expect(heading).toHaveClass('truncate', 'text-base');
    expect(screen.getByText('Barros X, Silva Y')).toBeInTheDocument();
    expect(screen.getByText('Title & abstract: you answered Include')).toBeInTheDocument();
    await userEvent.click(heading);
    expect(heading).not.toHaveClass('truncate');
    key('i');
    expect(await title('Costa')).toHaveClass('truncate');
  });

  it('the line about title/abstract is absent without an answer of mine', async () => {
    const state = backend();
    state.rows = state.rows.slice(2);
    mount();
    await reading('Dias');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/you answered/)).toBeNull();
  });

  it('the scroll keys move the PDF from the title, also with single keys off, and on the next record', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    setSingleKeys(false);
    const box = await pdfBox();
    expect(box).toHaveAttribute('tabindex', '0');
    key('PageDown');
    const page = box.scrollTop;
    expect(page).toBeGreaterThan(0);
    key('PageUp');
    expect(box.scrollTop).toBe(0);
    key(' ');
    expect(box.scrollTop).toBe(page);
    key(' ', {shiftKey: true});
    expect(box.scrollTop).toBe(0);
    key('ArrowDown');
    expect(box.scrollTop).toBeGreaterThan(0);
    expect(box.scrollTop).toBeLessThan(page);
    key('ArrowUp');
    expect(box.scrollTop).toBe(0);

    setSingleKeys(true);
    key('i');
    const next = await reading('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    const second = await pdfBox();
    expect(second).not.toBe(box);
    key('PageDown');
    expect(second.scrollTop).toBe(page);
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('they leave a field, a button, the panel and the question alone', async () => {
    backend();
    mount();
    await reading('Barros');
    const box = await pdfBox();
    const stays = (target: HTMLElement) => {
      target.focus();
      expect(target).toHaveFocus();
      // Not taken: the browser does what it does with the key there.
      expect(key('PageDown')).toBe(true);
      expect(box.scrollTop).toBe(0);
    };
    stays(button('Include'));
    stays(within(panel()).getByRole('button', {name: 'Abstract and details'}));
    await userEvent.click(button('Note'));
    stays(screen.getByLabelText('Note (optional)'));
    (await title('Barros')).focus();
    ask();
    stays(screen.getByRole('heading', QUESTION));
  });

  it('they move the parsed text when that is what shows', async () => {
    backend();
    mount();
    const heading = await reading('Barros');
    await pdfBox();
    await userEvent.click(button('Parsed text view'));
    const text = await screen.findByRole('region', {name: 'Parsed text'});
    heading.focus();
    key('PageDown');
    expect(text.scrollTop).toBeGreaterThan(0);
  });

  it.each([false, true])('Abstract and details opens under the criteria and pauses no key (phone: %s)', async (covers) => {
    cover.value = covers;
    const state = backend();
    mount();
    const heading = await reading('Barros');
    if (covers) {
      expect(screen.queryByText(/you answered/)).toBeNull();
      await userEvent.click(button('Criteria'));
    }
    const fold = button('Abstract and details');
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(ABSTRACT)).toBeNull();
    await userEvent.click(fold);
    expect(screen.getByText(ABSTRACT)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: '123'})).toBeInTheDocument();
    if (covers) expect(screen.getByText('Title & abstract: you answered Include')).toBeInTheDocument();
    expect(screen.queryByText(/Answer keys wait/)).toBeNull();
    heading.focus();
    ask();
    expect(screen.queryByRole('button', {name: 'Abstract and details'})).toBeNull();
    key('3');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
  });

  it('on a phone the title is out of sight while the question is asked, and still there to be read', async () => {
    cover.value = true;
    backend();
    mount();
    const heading = await reading('Barros');
    expect(heading.closest('.sr-only')).toBeNull();
    ask();
    expect(heading.closest('.sr-only')).not.toBeNull();
    key('Escape');
    expect(heading.closest('.sr-only')).toBeNull();
  });

  it('a file that does not load: our sentence, no raw message, Retry loads it, and I stores', async () => {
    const state = backend();
    pdf.error = new Error('XHR 403 https://storage.example/secret');
    mount();
    const heading = await reading('Barros');
    expect(await screen.findByText('This PDF did not load.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/XHR|storage\.example/);
    pdf.error = null;
    await userEvent.click(within(screen.getByRole('main')).getByRole('button', {name: 'Retry'}));
    expect(heading).toHaveFocus();
    expect(await pdfBox()).toBeInTheDocument();
    expect(pdf.loads).toHaveLength(2);
    expect(pdf.loads[1]).toBe(pdf.loads[0]);
    key('i');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('the viewer announces nothing with each record, and names the state of a file in the menu', async () => {
    backend();
    mount();
    await title('Barros');
    await pdfBox();
    for (const status of screen.queryAllByRole('status')) expect(status).not.toHaveTextContent(/Loading PDF|Parsed text ready/);
    fireEvent.keyDown(screen.getByRole('combobox', {name: 'Select document'}), {key: 'Enter'});
    expect(await screen.findByRole('option', {name: /Parsed text ready.*main-1\.pdf/})).toBeInTheDocument();
  });

  it('Abstract and details comes to the top of its pane when it opens', async () => {
    backend();
    mount();
    await reading('Barros');
    const fold = button('Abstract and details');
    const box = fold.parentElement!.parentElement!;
    box.style.overflowY = 'auto';
    vi.spyOn(box, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 300, 400));
    vi.spyOn(fold, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 460, 300, 40));
    await userEvent.click(fold);
    expect(box.scrollTop).toBe(344);
    // Closing it moves nothing.
    await userEvent.click(fold);
    expect(box.scrollTop).toBe(344);
  });

  it('while the server reads the text there is no notice', async () => {
    const state = backend();
    state.files.set('art1', [file(1, {extractionStatus: 'pending'})]);
    mount();
    await reading('Barros');
    await pdfBox();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it('a text that cannot be read: the notice, with its Retry, and I stores', async () => {
    const state = backend();
    state.files.set('art1', [file(1, {extractionStatus: 'parse_failed'})]);
    mount();
    await reading('Barros');
    const said = 'The text of this PDF could not be read. You can still read the PDF and answer.';
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(button('Try again')).toBeInTheDocument();
    key('i');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('two files: the main one first; another one answers nothing, gives the focus to the title, and E asks', async () => {
    const state = backend();
    state.files.set('art1', [file(1), file(9, {fileRole: 'SUPPLEMENT', originalFilename: 'tables.pdf'})]);
    mount();
    const heading = await reading('Barros');
    await pdfBox();
    const switcher = screen.getByRole('combobox', {name: 'Select document'});
    expect(switcher).toHaveTextContent('main-1.pdf');
    fireEvent.keyDown(switcher, {key: 'Enter'});
    fireEvent.keyDown(await screen.findByRole('option', {name: /tables\.pdf/}), {key: 'Enter'});
    await waitFor(() => expect(switcher).toHaveTextContent('tables.pdf'));
    await waitFor(() => expect(heading).toHaveFocus());
    expect(stored(state)).toEqual([]);
    ask();
    expect(question()).toBeInTheDocument();
  });

  it('no AI is asked for or shown', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    await pdfBox();
    expect(state.ai).toEqual([]);
    expect(document.body.textContent).not.toMatch(/\bAI\b/);
  });
});

describe('Full text: no PDF', () => {
  /** Chooses a file in the open dialog and sends it. */
  const upload = async (state: Backend) => {
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      state.files.set('art1', [file(1)]);
      return {ok: true, data: {parseQueued: true}} as never;
    });
    await userEvent.upload(await screen.findByLabelText(/Select Files/), new File(['%PDF'], 'a.pdf', {type: 'application/pdf'}));
    await userEvent.click(button(/Upload 1 file/));
  };

  it('says so, with the abstract, the details, Add PDF and Not retrieved; E and I do nothing, N answers', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    const heading = await reading('Barros');
    expect(heading).not.toHaveClass('truncate');
    expect(screen.getByText('There is no PDF for this record yet.')).toBeInTheDocument();
    expect(screen.getByText(ABSTRACT)).toBeInTheDocument();
    expect(screen.getByRole('complementary', {name: 'About this record'})).toBeInTheDocument();
    await waitFor(() => expect(offers()).toEqual(['Add PDF', 'Not retrieved']));
    expect(button('Note')).toBeInTheDocument();
    expect(button('Skip')).toBeInTheDocument();
    key('e');
    noQuestion();
    key('i');
    quiet();
    expect(heading).toBeInTheDocument();
    key('n');
    await title('Costa');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:not_retrieved']));
  });

  it('after Add PDF the same record has its PDF and E, the title has the focus, and nothing is answered', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    const heading = await reading('Barros');
    await userEvent.click(button('Add PDF'));
    await upload(state);
    expect(await pdfBox()).toBeInTheDocument();
    expect(offers()).toEqual(['Exclude', 'Include']);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toBeInTheDocument();
    quiet();
    ask();
    expect(question()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it('the dialog closed without a file gives the focus back to Add PDF', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    await reading('Barros');
    await userEvent.click(button('Add PDF'));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button('Add PDF')).toHaveFocus());
  });

  it.each([
    ['its text is not read yet', ['a.pdf'], [{ok: true, data: {parseQueued: false}}]],
    ['only one of two was stored', ['a.pdf', 'b.pdf'], [{ok: true, data: {parseQueued: true}}, {ok: false, error: new Error('Lost')}]],
    ['all were stored', ['a.pdf'], [{ok: true, data: {parseQueued: true}}]],
  ])('Add PDF on the next record starts empty and stays open: %s', {timeout: 15_000}, async (_, names, results) => {
    const state = backend();
    withoutPdf(state, 1);
    withoutPdf(state, 2);
    mount();
    await reading('Barros');
    await userEvent.click(button('Add PDF'));
    vi.mocked(uploadArticleFile).mockReset();
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      state.files.set('art1', [file(1)]);
      return results.shift() as never;
    });
    const chosen = names.map((name) => new File(['%PDF'], name, {type: 'application/pdf'}));
    await userEvent.upload(await screen.findByLabelText(/Select Files/), chosen);
    await userEvent.click(button(/Upload \d file/));
    await pdfBox();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    (await title('Barros')).focus();
    quiet();
    key('i');
    await reading('Costa');
    await userEvent.click(button('Add PDF'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveTextContent(/[ab]\.pdf/);
    // Longer than the dialog of a stored file stays open.
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_200)));
    expect(dialog).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button('Add PDF')).toHaveFocus());
    expect(vi.mocked(uploadArticleFile).mock.calls.every(([sent]) => sent.articleId === 'art1')).toBe(true);
  });

  it('the files read failed: Retry, and Not retrieved is not offered for a row that has a PDF', async () => {
    const state = backend();
    state.failFiles = true;
    mount();
    await reading('Barros');
    expect(await screen.findByText('The article files could not be loaded.')).toBeInTheDocument();
    expect(offers()).toEqual(['Exclude', 'Include']);
    key('n');
    state.failFiles = false;
    await userEvent.click(button('Try again'));
    expect(await pdfBox()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });
});

describe('Full text: Skip, the end and Undo', () => {
  it('Skip twice, then the end: the first skipped is back, and nothing is stored', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('j');
    await reading('Costa');
    key('j');
    await reading('Dias');
    key('j');
    const first = await reading('Barros');
    await waitFor(() => expect(first).toHaveFocus());
    key('k');
    expect(await title('Barros')).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it('a tap on Skip works with a PDF open', async () => {
    const user = userEvent.setup();
    backend();
    mount();
    await reading('Barros');
    await pdfBox();
    await user.pointer({keys: '[TouchA]', target: button('Skip')});
    expect(await title('Costa')).toBeInTheDocument();
  });

  it('the only one left has no Skip, and J leaves it', async () => {
    backend(1);
    mount();
    const heading = await reading('Barros');
    expect(screen.queryByRole('button', {name: 'Skip'})).toBeNull();
    key('j');
    expect(heading).toBeInTheDocument();
  });

  it('the last record: the home, with the last record and Undo, which opens it with its note and no question', async () => {
    const state = backend(1);
    mount();
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'Dogs only');
    (await title('Barros')).focus();
    quiet();
    ask();
    key('2');
    expect(await screen.findByRole('heading', {name: '1 screened.'})).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=full_text');
    expect(screen.getByText('Barros 2020.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Undo'}).parentElement!.parentElement).toHaveTextContent('Exclude, Animal study');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    await userEvent.click(button('Undo'));
    await reading('Barros');
    noQuestion();
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Dogs only');
    expect(state.answers.size).toBe(0);
  });

  it('Back goes to the full-text home', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Full text'));
    expect(address()).toBe('?tab=screening&screeningTab=full_text');
  });
});

describe('Full text: saving, and the other phase', () => {
  it('a slow save: the third press is refused and says Saving, and picks nothing', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    mount();
    await reading('Barros');
    key('i');
    await reading('Costa');
    key('i');
    await reading('Dias');
    ask();
    expect(screen.getByText('Choose one in the panel.')).toBeInTheDocument();
    key('1');
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
    const said = 'Not taken yet. Your last answers are being saved.';
    expect(live()).toHaveTextContent(said);
    const once = within(live() as HTMLElement).getByText(said);
    quiet();
    key('2');
    expect(within(live() as HTMLElement).getByText(said)).toBe(once);
    release();
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include', 'ft2:include']));
    expect(await screen.findByText('Choose one in the panel.')).toBeInTheDocument();
    quiet();
    key('1');
    await waitFor(() => expect(stored(state).at(-1)).toBe('ft3:exclude, Not met: Adults'));
  });

  it('the record leaves full text while the question is open: said once, and the next one opens', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    state.gone.add('ft1');
    await act(() => client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
    const next = await title('Costa');
    noQuestion();
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(live().textContent).toBe('Barros 2020 is no longer in your queue.'));
  });

  it('an answer refused because the record left full text says so', async () => {
    const state = backend();
    state.refusals = [
      () => {
        state.gone.add('ft1');
        return fail(404, 'NOT_FOUND');
      },
    ];
    mount();
    await reading('Barros');
    key('i');
    await title('Costa');
    const said = 'Barros 2020: It is no longer at full text.';
    await waitFor(() => expect(live()).toHaveTextContent(said));
    expect(within(screen.getByRole('main')).getByText(said)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/no longer exists/);
  });

  it.each(['Retry of an answer that did not arrive', 'a reason that is no longer offered'])(
    'the record left full text, found by the read before it is sent again: %s',
    async (how) => {
      const state = backend();
      state.refusals = [
        () => {
          state.gone.add('ft1');
          return how.startsWith('Retry') ? offline() : fail(409, 'SCREENING_UNKNOWN_EXCLUSION_REASON');
        },
      ];
      mount();
      await reading('Barros');
      ask();
      key('2');
      const main = within(screen.getByRole('main'));
      const retry = await main.findByRole('button', {name: 'Retry'});
      if (!how.startsWith('Retry')) expect(main.getByText('It is no longer at full text.')).toBeInTheDocument();
      await userEvent.click(retry);
      await title('Costa');
      expect(main.getByText('Barros 2020: It is no longer at full text.')).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/no longer exists/);
    },
  );

  it('a changed answer refused because the record left: the home says that, and nothing else', async () => {
    const state = backend();
    state.answers.set('ft1', {id: 'd1', decision: 'include', exclusion_reason: null, rationale: null, created_at: '2026-01-01T00:00:00Z'});
    state.refusals = [
      () => {
        state.gone.add('ft1');
        return fail(404, 'NOT_FOUND');
      },
    ];
    mount('full_text&article=art1');
    await reading('Barros');
    ask();
    key('2');
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=full_text'));
    const main = within(screen.getByRole('main'));
    expect(await main.findByText('Barros 2020: It is no longer at full text.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/may not open it/);
    expect(live()).toHaveTextContent('Barros 2020: It is no longer at full text.');
  });

  it('the reasons and their numbers stay while the question is open, also when the protocol changes', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    const before = question().textContent;
    state.reasons = ['Not met: Adults', 'Wrong dose', 'Animal study', 'Other'];
    await act(() => client.invalidateQueries({queryKey: screeningKeys.assignment('ft1')}));
    await waitFor(() =>
      expect(client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment('ft1'))?.exclusion_reasons).toHaveLength(4),
    );
    expect(question().textContent).toBe(before);
    // The next time it opens it has the new ones.
    key('Escape');
    ask();
    expect(question()).toHaveTextContent('Wrong dose');
    key('3');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
  });

  it('a title/abstract save that failed shows here with its record and phase, and Retry opens it there', async () => {
    const state = backend();
    server.use(
      http.get(RECORDS_URL, ({request}) => {
        const phase = new URL(request.url).searchParams.get('phase');
        if (phase === 'full_text') return ok({...records(state.rows, 'full_text'), reviewer_count: 1, undoable: null});
        const waiting = row({assignment_id: 'ta1', article_id: 'art1', title: 'Barros title', first_author: 'Barros, X', publication_year: 2020});
        return ok({...records([waiting, {...waiting, assignment_id: 'ta2', article_id: 'art2', queue_rank: 2, title: 'Costa title'}]), reviewer_count: 1, undoable: null});
      }),
      http.get(ASSIGNMENT_URL, ({params}) => {
        const id = params.assignmentId as string;
        const n = Number(id.at(-1));
        return ok(assignmentFor({...state.rows[n - 1], assignment_id: id}));
      }),
    );
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [offline];
    const first = mount('title_abstract&read=1');
    await reading('Barros');
    key('i');
    await title('Costa');
    first.unmount();
    mount();
    await reading('Barros');
    release();
    const line = await within(screen.getByRole('main')).findByText(/Title & abstract, not saved: Barros 2020/);
    await userEvent.click(within(line).getByRole('button', {name: 'Retry'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
    expect(await screen.findByText('Not saved.')).toBeInTheDocument();
  });
});
