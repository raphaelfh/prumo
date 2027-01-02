/**
 * The Search view of the protocol page and Sources as the shell mounts them: a real history, the
 * header slot and the leave guard. They are two pages: going from one to the other unmounts the first.
 * Articles, the other view of the page of Sources, is a text box here: Sources is kept, hidden, under it.
 * A test file that opens the Search view mocks `useAuth` itself.
 */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {QueryClient, QueryClientProvider, type DefaultOptions} from '@tanstack/react-query';
import {BrowserRouter, Route, Routes, useLocation, useNavigate} from 'react-router';
import {http, HttpResponse} from 'msw';
import {expect} from 'vitest';

import {ArticlesPage} from '@/components/articles/ArticlesPage';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {OldLinks} from '@/components/navigation/OldLinks';
import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {SearchSection} from '@/components/search/SearchSection';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGuardedAction, useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import {articlesViewOf} from '@/lib/protocol/view';
import type {ProtocolRead} from '@/lib/protocol/fields';
import type {PubmedCheckRead, PubmedRecordsRead, SearchListRead, SearchRow, SearchStarted} from '@/services/searchService';
import type {StrategyDocument, Term} from '@/lib/search/strategyDocument';
import type {ConceptCounts, StrategyPageRead, StrategyRead} from '@/services/strategyService';
import type {components} from '@/types/api/schema';
import {queryDefaultOptions} from '@/lib/query-client';

type TermCount = components['schemas']['TermCount'];
type PubmedRecordsQuery = components['schemas']['PubmedRecordsQuery'];
type RegisterCheck = components['schemas']['RegisterCheck'];
type RegisterPick = components['schemas']['RegisterPick'];
type RegisterRunQuery = components['schemas']['RegisterRunQuery'];
type RegisterWordCount = components['schemas']['RegisterWordCount'];
type SuggestionRun = components['schemas']['SuggestionRunRead'];
type SuggestionsRead = components['schemas']['SuggestionsRead'];
type SuggestionStart = components['schemas']['SuggestionStart'];
type SuggestionDecisions = components['schemas']['SuggestionDecisions'];

export const SEARCHES_URL = '*/api/v1/projects/:projectId/searches';
export const LIST_PATH = '/projects/p1?tab=articles&articlesTab=sources';

export const searchRow = (over: Partial<SearchRow> = {}): SearchRow => ({
  id: 's1',
  source: 'embase',
  source_label: null,
  searched_on: '2026-12-01',
  kind: 'database',
  platform: null,
  query_text: null,
  query_origin: 'pasted',
  limits_note: null,
  reported_count: 812,
  not_imported_reason: null,
  reading: null,
  skipped: [],
  imported: 812,
  refused: 0,
  files: [],
  import_run: null,
  register_run: null,
  not_found_count: 0,
  not_found: [],
  unreadable_count: 0,
  unreadable: [],
  created_at: '2026-12-01T10:00:00Z',
  created_by_name: 'Ana',
  corrected_at: null,
  withdrawn_at: null,
  withdrawn_by_name: null,
  strategy: null,
  can_change: false,
  ...over,
});

/** Serves the list; counts its reads. `hold` keeps the next answers back until it is called. */
export function serveSearches(searches: () => SearchRow[], canReview = true, unnamed: Partial<SearchListRead> = {}) {
  let gate: Promise<void> | null = null;
  const listed = (): SearchListRead => ({
    searches: searches(),
    can_review: canReview,
    compared_with: null,
    unnamed_files: [],
    unnamed_records: 0,
    ...unnamed,
  });
  const reads = {
    count: 0,
    /** Answers instead of the list. */
    fail: null as null | (() => Response),
    hold(): () => void {
      let open = () => {};
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
  };
  server.use(
    http.get(SEARCHES_URL, async () => {
      reads.count += 1;
      await gate;
      return reads.fail?.() ?? HttpResponse.json({ok: true, data: listed()});
    }),
  );
  return reads;
}

export const STRATEGY_URL = '*/api/v1/projects/:projectId/search-strategy';
export const DOCUMENT_PATH = '/projects/p1?tab=protocol';
export const STRATEGY_PATH = `${DOCUMENT_PATH}&protocolTab=search`;

export const textStrategy = (query_text = 'asthma', over: object = {}) =>
  ({
    version: 1,
    mode: 'text',
    query_text,
    limits_note: null,
    known_articles: [],
    reused: [],
    ...over,
  }) as unknown as StrategyDocument;

/** A small stand-in for the server's renderer: enough for the query to change when a term does. */
const queryOf = (document: StrategyDocument): string =>
  document.mode === 'text'
    ? document.query_text
    : document.concepts
        .filter((concept) => concept.terms.length > 0)
        .map((concept) => `(${concept.terms.map(renderedTerm).join(' OR ')})`)
        .join(' AND ');

const renderedTerm = (term: Term) =>
  term.kind === 'mesh' ? `"${term.heading}"[mh]` : `"${term.text}"[tiab${term.kind === 'nearby' ? ':~0' : ''}]`;

export const blocksStrategy = (...terms: Term[]) =>
  ({
    version: 1,
    mode: 'blocks',
    concepts: [{id: 'c1', name: 'Population', element: null, terms}],
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  }) as StrategyDocument;

export const word = (text: string): Term => ({kind: 'word', text});

export const CHECK_URL = '*/api/v1/projects/:projectId/searches/pubmed/check';
const RECORDS_URL = '*/api/v1/projects/:projectId/searches/pubmed/records';
export const COUNTS_URL = '*/api/v1/projects/:projectId/search-strategy/term-counts';
export const CONCEPT_COUNTS_URL = '*/api/v1/projects/:projectId/search-strategy/concept-counts';
export const RUN_URL = '*/api/v1/projects/:projectId/searches/pubmed';

export const checkRead = (over: Partial<PubmedCheckRead> = {}): PubmedCheckRead => ({
  count: 812,
  reading: 'read by PubMed',
  skipped: [],
  warnings: [],
  limit: 9999,
  ...over,
});

export const termCount = (over: Partial<TermCount> = {}): TermCount => ({
  status: 'counted',
  count: 40,
  skipped: false,
  ...over,
});

/** One page of a query's records: `n` of them, titled by their place in the order ("Record 1" and so on). */
export const recordsRead = ({count = 1234, page = 0, n = 10, not_shown = 0} = {}): PubmedRecordsRead => ({
  count,
  not_shown,
  records: Array.from({length: n}, (_, index) => {
    const place = page * 10 + index + 1;
    return {
      pmid: String(30_000_000 + place),
      title: `Record ${place}`,
      journal: 'Heart',
      year: 2024,
      abstract: `Abstract ${place}`,
      mesh: [`Heading ${place}`],
      doi: `10.1000/r${place}`,
    };
  }),
});

/**
 * The check, the term counts, the concept counts and the records. `answer`, `countOf`, `conceptCount` and
 * `recordsAnswer` decide what is said; a `Response` is sent as it is. `hold` keeps the next answers of one
 * route back; those of the concepts were made before the wait.
 */
export function servePubmed() {
  type Route = 'check' | 'counts' | 'concepts' | 'records';
  const gates: Record<Route, Promise<void> | null> = {check: null, counts: null, concepts: null, records: null};
  const pubmed = {
    checks: [] as string[],
    counted: [] as string[][],
    concepts: [] as {strategy_version: number; concept_id: string}[],
    answer: (_query: string): PubmedCheckRead | Response => checkRead(),
    countOf: (_term: string): TermCount => termCount(),
    countsFail: null as null | (() => Response),
    conceptCount: (_id: string): ConceptCounts | Response => ({count: 500, without: 300}),
    /** The bodies of the requests for records. */
    records: [] as PubmedRecordsQuery[],
    recordsAnswer: ({page}: PubmedRecordsQuery): PubmedRecordsRead | Response => recordsRead({page}),
    hold(route: Route): () => void {
      let open = () => {};
      gates[route] = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gates[route] = null;
        open();
      };
    },
  };
  server.use(
    http.post(CHECK_URL, async ({request}) => {
      const {query_text} = (await request.json()) as {query_text: string};
      pubmed.checks.push(query_text);
      await gates.check;
      const answer = pubmed.answer(query_text);
      return answer instanceof Response ? answer : HttpResponse.json({ok: true, data: answer});
    }),
    http.post(COUNTS_URL, async ({request}) => {
      const {terms} = (await request.json()) as {terms: Term[]};
      const texts = terms.map((term) => (term.kind === 'mesh' ? term.heading : term.text));
      pubmed.counted.push(texts);
      await gates.counts;
      if (pubmed.countsFail) return pubmed.countsFail();
      return HttpResponse.json({ok: true, data: {counts: texts.map((text) => pubmed.countOf(text))}});
    }),
    http.post(CONCEPT_COUNTS_URL, async ({request}) => {
      const body = (await request.json()) as {strategy_version: number; concept_id: string};
      pubmed.concepts.push(body);
      const answer = pubmed.conceptCount(body.concept_id);
      await gates.concepts;
      return answer instanceof Response ? answer : HttpResponse.json({ok: true, data: answer});
    }),
    http.post(RECORDS_URL, async ({request}) => {
      const body = (await request.json()) as PubmedRecordsQuery;
      pubmed.records.push(body);
      await gates.records;
      const answer = pubmed.recordsAnswer(body);
      return answer instanceof Response ? answer : HttpResponse.json({ok: true, data: answer});
    }),
  );
  return pubmed;
}

export const refusal = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

/** `limit_fields` of the server: nulls for a text strategy, whose limits are inside the query. */
function limitFields(document: StrategyDocument): StrategyRead['protocol_fields'] {
  const {dates, languages} = (document.mode === 'blocks' && document.limits) || {};
  return {
    search_date_from: dates?.from_date ?? null,
    search_date_to: dates?.to_date ?? null,
    language_restrictions: languages?.languages.map((name) => name[0].toUpperCase() + name.slice(1)).join(', ') ?? null,
  };
}

export const strategyRead = (document: StrategyDocument = textStrategy(), row_version = 1): StrategyRead => ({
  row_version,
  document,
  query_text: queryOf(document),
  updated_at: '2026-12-20T12:00:00Z',
  updated_by_name: 'Bia',
  protocol_fields: limitFields(document),
});

/** The server's strip: U+0085 is a space to it. */
const stripped = (text: string) => text.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');

/** The name and the note of a review are stored without the spaces around them. */
function asStored(document: StrategyDocument): StrategyDocument {
  const {peer_review: review} = document;
  if (!review) return document;
  return {
    ...document,
    peer_review: {...review, name: stripped(review.name), note: review.note ? stripped(review.note) : null},
  };
}

const failure = (status: number, code: string, details: unknown = null) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

const NO_SUGGESTIONS: SuggestionsRead = {
  model: 'Model A',
  engine: 'engine-a',
  engine_problem: null,
  sends_question: false,
  runs: [],
};

/** A 500: no answer the client can trust. */
export const lostAnswer = () => failure(500, 'INTERNAL_ERROR');

/**
 * The strategy routes, answering as the server does: a save over another
 * version is a 409 with the stored one, unless the two documents are equal.
 * `projectId` serves that project alone, over one served for all. No term was ever
 * suggested: for another state, call `serveSuggestions` after this.
 */
export function serveStrategy(
  initial: StrategyRead | null = null,
  {canReview = true, concepts = [] as StrategyPageRead['concepts'], keywords = [] as string[], projectId = ':projectId'} = {},
) {
  const url = STRATEGY_URL.replace(':projectId', projectId);
  let gate: Promise<void> | null = null;
  const server_ = {
    stored: initial,
    gets: 0,
    puts: [] as {row_version: number | null; document: StrategyDocument}[],
    /** Answers the next save instead of the server, after storing it when `store`. */
    next: null as null | {response: () => Response; store?: boolean},
    /** Keeps the next answers back until the returned function is called; each was read before the wait. */
    hold(): () => void {
      let open = () => {};
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
  };
  server.use(
    http.get(`${url}/suggestions`, () => HttpResponse.json({ok: true, data: NO_SUGGESTIONS})),
    http.get(url, async () => {
      server_.gets += 1;
      const data = {strategy: server_.stored, concepts, keywords, can_review: canReview};
      await gate;
      return HttpResponse.json({ok: true, data});
    }),
    http.put(url, async ({request}) => {
      const body = (await request.json()) as {row_version: number | null; document: StrategyDocument};
      server_.puts.push(body);
      await gate;
      const next = server_.next;
      server_.next = null;
      if (next && !next.store) return next.response();
      const {stored} = server_;
      const matches = body.row_version === (stored?.row_version ?? null);
      const equal = JSON.stringify(stored?.document) === JSON.stringify(body.document);
      if (!matches && !stored) return failure(409, 'STRATEGY_CHANGED');
      if (!matches && !equal) {
        return failure(409, 'STRATEGY_CHANGED', {current: stored, your_query_text: queryOf(body.document)});
      }
      if (matches) server_.stored = strategyRead(asStored(body.document), (body.row_version ?? 0) + 1);
      if (next) return next.response();
      return HttpResponse.json({ok: true, data: server_.stored});
    }),
  );
  return server_;
}

/** Two presses before React can render: `user.dblClick` lets it render in between. */
export const clickTwice = (element: HTMLElement) =>
  act(async () => {
    element.click();
    element.click();
  });

/** The button that opens and closes the concept of that name: it is there when the concept is closed too. */
export function conceptHeader(name: string): HTMLElement {
  const heading = within(screen.getByRole('group', {name})).getByRole('heading', {level: 3});
  return within(heading).getByRole('button', {expanded: heading.querySelector('[aria-expanded="true"]') !== null});
}

/** Only the open concept is reachable by role: a test that acts in another one opens it first. */
export async function openConcept(name: string): Promise<void> {
  if (conceptHeader(name).getAttribute('aria-expanded') !== 'true') await userEvent.click(conceptHeader(name));
}

/** The line under the header that says what waits in a closed concept. */
export const conceptStatus = (name: string): HTMLElement =>
  document.getElementById(conceptHeader(name).getAttribute('aria-describedby') ?? '')!;

/** Opens the menu of a term and presses one of its items. */
export async function termAction(term: string, item: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', {name: `Options for ${term}`}));
  await userEvent.click(await screen.findByText(item, {selector: '[role^="menuitem"]'}));
  // The menu gives the focus back, and the change is made, after it has closed.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** The change is made after the menu has closed. */
const chooseItem = async (entry: string) => {
  await userEvent.click(await screen.findByRole('menuitem', {name: entry}));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};

/** Opens the notes for the report, and in them the row `name`. */
export async function openNote(name: string): Promise<HTMLElement> {
  for (const fold of ['Notes for your report', name]) {
    const button = await screen.findByRole('button', {name: fold}, {timeout: 3000});
    if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  }
  return screen.findByRole('region', {name});
}
export const LIMITS_NOTE = 'Limits in this query, and why';
export const REUSED_NOTE = 'Reused search or published filter';
export const REVIEW_NOTE = 'Peer review of the query';

export const ADD = 'Add files or log a search';
/** Waits for the header's button that adds a search. */
export const addButton = () => screen.findByRole('button', {name: ADD});
/** Chooses an entry of the header's menu. */
export async function addSearch(entry: string): Promise<void> {
  await userEvent.click(await addButton());
  await chooseItem(entry);
}

/** The run of that id; without one, whatever the page shows. */
const runOf = (id?: string) =>
  id === undefined ? screen : within(document.querySelector<HTMLElement>(`[data-search-id="${id}"]`)!);
/** Chooses an item of a run's menu. */
export async function rowAction(entry: string, id?: string): Promise<void> {
  await userEvent.click(await runOf(id).findByRole('button', {name: 'More actions'}));
  await chooseItem(entry);
}
/** What the menu of a run offers, in its order; closes it again. No menu: nothing. */
export async function rowActions(id?: string): Promise<(string | null)[]> {
  const menu = runOf(id).queryByRole('button', {name: 'More actions'});
  if (!menu) return [];
  await userEvent.click(menu);
  const names = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => {
    if (screen.queryByRole('menu')) throw new Error('the menu is open');
  });
  return names;
}

/** Reads the slot apart from the page, as `Topbar` does: a page under its reader would fill it again and again. */
const Header = () => <header>{useHeaderActions()}</header>;

function Shell() {
  const go = useGuardedNavigate();
  const guarded = useGuardedAction();
  const navigate = useNavigate();
  const {pathname, search} = useLocation();
  const projectId = pathname.split('/')[2];
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  return (
    <>
      <Header />
      <nav>
        <button type="button" onClick={() => go(STRATEGY_PATH)}>
          Strategy view
        </button>
        <button type="button" onClick={() => go(LIST_PATH)}>
          Sources view
        </button>
        <button type="button" onClick={() => go('/projects/p1?tab=articles')}>
          Articles view
        </button>
        <button type="button" onClick={() => go(DOCUMENT_PATH)}>
          Document view
        </button>
        <button type="button" onClick={() => go(`${DOCUMENT_PATH}&protocolTab=board`)}>
          Board view
        </button>
        <button type="button" onClick={() => go('/projects/p1?tab=prisma')}>
          Go to PRISMA
        </button>
        <button type="button" onClick={() => go(STRATEGY_PATH.replace('p1', 'p2'))}>
          Go to another project
        </button>
        <button type="button" onClick={() => go(`${LIST_PATH}&searchPanel=paste`)}>
          Go to the paste panel
        </button>
        <button type="button" onClick={() => go(`${LIST_PATH}&searchPanel=log`)}>
          Go to another panel
        </button>
        <button type="button" onClick={() => guarded(() => void navigate('/auth'))}>
          Sign out
        </button>
      </nav>
      {/* Keyed as `ProjectView` does it. */}
      {tab === 'protocol' && <ProtocolPage key={projectId} projectId={projectId} projectName="Heart study" />}
      {tab === 'articles' && (
        <ArticlesPage
          key={projectId}
          view={articlesViewOf(params)}
          articles={<input aria-label="Find an article" />}
          sources={<SearchSection projectId={projectId} />}
        />
      )}
      <LeaveGuardDialog />
    </>
  );
}

/** A protocol of project p1 that names these databases and holds no query. */
export function protocolNaming(...databases: string[]) {
  const protocol = createProtocolServer();
  protocol.query.read = protocolQueryRead({databases});
  return protocol;
}

interface ProtocolOf {
  /** The protocol of project p1. */
  protocol?: ReturnType<typeof createProtocolServer>;
  /** What the page reads of it, when it is not simply what is stored. */
  read?: (stored: ProtocolRead) => ProtocolRead;
  /** Query defaults of the app, for a test that depends on what the cache answers. */
  queries?: DefaultOptions['queries'];
}

/** The history starts at `path`, after one entry outside the project; no draft is kept from before. */
export function renderSearch(path: string = LIST_PATH, {protocol = createProtocolServer(), read, queries}: ProtocolOf = {}) {
  server.use(...protocol.handlers, ...createProtocolServer({}, 'p2').handlers);
  if (read) {
    const answer = () => HttpResponse.json({ok: true, data: read(protocol.read())});
    server.use(http.get('*/api/v1/projects/p1/protocol', answer));
  }
  clearAllStrategyDrafts();
  usePubmedImportRuns.setState({refusedQueries: {}, underWay: {}});
  window.history.replaceState(null, '', '/dashboard');
  window.history.pushState(null, '', path);
  const queryClient = new QueryClient({defaultOptions: {...queryDefaultOptions, queries: {networkMode: 'always', ...queries, retry: false, gcTime: queries?.gcTime ?? 0}}});
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <HeaderActionsProvider>
          <Routes>
            <Route element={<OldLinks />}>
              <Route path="*" element={<Shell />} />
            </Route>
          </Routes>
        </HeaderActionsProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  /** What the page asked for has arrived and is drawn. First wait for what was asked. */
  const landed = async () => {
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  return {...view, queryClient, landed};
}

export const REGISTER_URL = '*/api/v1/projects/:projectId/searches/clinicaltrials';
export const REGISTER_PATH = `${LIST_PATH}&searchPanel=register`;

export const registerCheck = (over: Partial<RegisterCheck> = {}): RegisterCheck => ({
  expression: '("heart failure") AND ("readmission")',
  count: 1410,
  words: [
    {concept_id: 'c1', text: 'heart failure'},
    {concept_id: 'c2', text: 'readmission'},
  ],
  left_out: [],
  as_phrase: [],
  ...over,
});

export const searchStarted = (over: Partial<SearchStarted> = {}): SearchStarted => ({
  search_id: 'new',
  sync_run_id: 'r1',
  import_status: 'pending',
  count: 1410,
  ...over,
});

/**
 * The register's three routes. `answer`, `countOf` and `started` decide what is
 * said; a `Response` is sent as it is. `hold` keeps the next answers of one route back.
 */
export function serveRegister() {
  type Route = 'check' | 'words' | 'run';
  const gates: Partial<Record<Route, Promise<void>>> = {};
  const register = {
    checks: [] as RegisterPick[],
    asked: [] as string[][],
    runs: [] as RegisterRunQuery[],
    answer: (_pick: RegisterPick): RegisterCheck | Response => registerCheck(),
    countOf: (_word: string): RegisterWordCount => ({status: 'counted', count: 40}),
    wordsFail: null as null | (() => Response),
    started: (): SearchStarted | Response => searchStarted(),
    hold(route: Route): () => void {
      let open = () => {};
      gates[route] = new Promise<void>((resolve) => (open = resolve));
      return () => {
        delete gates[route];
        open();
      };
    },
  };
  const answered = (answer: object) =>
    answer instanceof Response ? answer : HttpResponse.json({ok: true, data: answer});
  server.use(
    http.post(`${REGISTER_URL}/check`, async ({request}) => {
      const pick = (await request.json()) as RegisterPick;
      register.checks.push(pick);
      await gates.check;
      return answered(register.answer(pick));
    }),
    http.post(`${REGISTER_URL}/words`, async ({request}) => {
      const {words} = (await request.json()) as {words: string[]};
      register.asked.push(words);
      await gates.words;
      return register.wordsFail?.() ?? answered({counts: words.map((text) => register.countOf(text))});
    }),
    http.post(REGISTER_URL, async ({request}) => {
      register.runs.push((await request.json()) as RegisterRunQuery);
      await gates.run;
      return answered(register.started());
    }),
  );
  return register;
}

export const SUGGESTIONS_URL = '*/api/v1/projects/:projectId/search-strategy/suggestions';

/** A run that ended with two words, unless `over` says otherwise. */
export const suggestionRun = (over: Partial<SuggestionRun> = {}): SuggestionRun => ({
  id: 'run-1',
  request_id: 'request-1',
  concept_id: 'c1',
  status: 'done',
  error_code: null,
  model: 'Model A',
  candidates: ['wheeze', 'bronchial spasm'].map((text, index) => ({
    index,
    term: {kind: 'word', text},
    count: termCount(),
    decision: null,
  })),
  unknown_headings: 0,
  unchecked_headings: 0,
  ...over,
});

/**
 * The three suggestion routes, answering as the server does. Change `state` to
 * change what is read. `fail.<route>` answers that route instead; a start with
 * `stores` still stores its run. `hold` keeps the next answers of one route
 * back; each was made before the wait.
 */
export function serveSuggestions(initial: Partial<SuggestionsRead> = {}) {
  type Route = 'read' | 'start' | 'decide';
  const gates: Partial<Record<Route, Promise<void>>> = {};
  const api = {
    state: {...NO_SUGGESTIONS, ...initial},
    reads: 0,
    starts: [] as SuggestionStart[],
    decisions: [] as (SuggestionDecisions & {runId: string})[],
    /** The most decision requests that were open at once. */
    decidingAtOnce: 0,
    fail: {} as Partial<Record<Route, () => Response>>,
    stores: false,
    hold(route: Route): () => void {
      let open = () => {};
      gates[route] = new Promise<void>((resolve) => (open = resolve));
      return () => {
        delete gates[route];
        open();
      };
    },
  };
  let deciding = 0;
  server.use(
    http.get(SUGGESTIONS_URL, async () => {
      api.reads += 1;
      const answer = api.fail.read?.() ?? HttpResponse.json({ok: true, data: api.state});
      await gates.read;
      return answer;
    }),
    http.post(SUGGESTIONS_URL, async ({request}) => {
      const body = (await request.json()) as SuggestionStart;
      api.starts.push(body);
      const failed = api.fail.start?.();
      if (!failed || api.stores) {
        const run = suggestionRun({
          id: `run-${api.starts.length + 1}`,
          request_id: body.request_id,
          concept_id: body.concept_id,
          status: 'running',
          candidates: [],
        });
        api.state = {...api.state, runs: [run, ...api.state.runs.filter((one) => one.concept_id !== body.concept_id)]};
      }
      const answer = failed ?? HttpResponse.json({ok: true, data: api.state}, {status: 202});
      await gates.start;
      return answer;
    }),
    http.post(`${SUGGESTIONS_URL}/:runId/decisions`, async ({request, params}) => {
      const runId = String(params.runId);
      const body = (await request.json()) as SuggestionDecisions;
      api.decisions.push({runId, ...body});
      api.decidingAtOnce = Math.max(api.decidingAtOnce, (deciding += 1));
      let answer: Response | undefined = api.fail.decide?.();
      if (!answer) {
        const runs = api.state.runs.map((run) =>
          run.id !== runId
            ? run
            : {
                ...run,
                candidates: run.candidates.map((one) => ({
                  ...one,
                  decision: body.decisions.find((made) => made.candidate === one.index)?.verdict ?? one.decision,
                })),
              },
        );
        api.state = {...api.state, runs};
        answer = HttpResponse.json({ok: true, data: runs.find((run) => run.id === runId)});
      }
      await gates.decide;
      deciding -= 1;
      return answer;
    }),
  );
  return api;
}

/** A sentence whose number is an element of its own: the total of PubMed. */
export const sentence = (says: RegExp) => (_: string, element: Element | null) =>
  element?.tagName === 'P' && says.test(element.textContent ?? '');

/** Around what is about an earlier query: all of it in the muted colour, which still reads. */
export const EARLIER_LOOK = '[class~="**:text-muted-foreground"]';
