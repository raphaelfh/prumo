/**
 * The reading screen of the title/abstract queue: which record is open, where the focus is, what
 * the server stored and what is said. Real copy, queue, panel and header; only the API is mocked.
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
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

import {SidePanelSlot} from '@/components/layout/SidePanel';
import {
  assignmentFor,
  config,
  DECIDE_URL,
  fail,
  MANAGER,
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
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningDecisionCreate} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';

const NAMES = ['Barros', 'Costa', 'Dias', 'Esteves'];
const ROWS = NAMES.map((name, n) =>
  row({
    article_id: `art${n + 1}`,
    assignment_id: `a${n + 1}`,
    queue_rank: n + 1,
    title: `${name} title`,
    first_author: `${name}, X`,
    publication_year: 2020,
  }),
);
const TEXT = 'Adults walked every day.';

type Suggestion = NonNullable<ScreeningAssignmentRead['ai_suggestion']>;
const SUGGESTION = {
  id: 's1',
  suggestion: 'include',
  confidence: 0.8,
  reason: 'It is a trial in adults.',
  criteria: [],
  created_at: '2026-12-01T00:00:00Z',
  prompt_version: '1',
  engine: {},
} as unknown as Suggestion;

function backend(size = NAMES.length) {
  const rows = ROWS.slice(0, size);
  const state = {
    answers: new Map<string, NonNullable<ScreeningAssignmentRead['my_decision']>>(),
    order: [] as string[],
    bodies: [] as Array<ScreeningDecisionCreate & {id: string}>,
    /** What the next saves meet, one each. */
    saves: [] as Array<() => HttpResponse<never> | ReturnType<typeof fail>>,
    /** The saves, or the reads of a record, wait for it: see `held`. */
    holdSaves: null as Promise<void> | null,
    holdReads: null as Promise<void> | null,
    chosen: true,
    gone: new Set<string>(),
    broken: new Set<string>(),
    failLists: false,
    suggestion: null as Suggestion | null,
  };
  const read = (id: string): ScreeningAssignmentRead => {
    const mine = state.answers.get(id) ?? null;
    const base = assignmentFor(rows.find((candidate) => candidate.assignment_id === id)!);
    return {
      ...base,
      article: {
        ...base.article,
        abstract: TEXT,
        authors: ['Barros X', 'Silva Y'],
        pmid: '123',
        mesh_terms: ['Walking'],
        article_type: 'Clinical Trial',
        language: 'por',
      },
      status: mine ? 'decided' : 'awaiting_me',
      my_decision: mine,
      can_change: mine !== null,
      ai_suggestion: state.suggestion,
      outcome: mine && {kind: 'solo', decision: mine.decision, exclusion_reason: null, reasons_differ: false, settled_by_me: false},
    };
  };
  const undoable = () => {
    const id = state.order.at(-1);
    return id === undefined ? null : {assignment_id: id, decision_id: state.answers.get(id)!.id};
  };
  server.use(
    http.get('*/api/v1/projects/:projectId/screening/config', () => ok(config({reviewer_count: 1}))),
    http.get(RECORDS_URL, () => {
      if (state.failLists) return fail(500, 'INTERNAL_ERROR');
      const listed = rows
        .filter(({assignment_id: id}) => !state.gone.has(id))
        .map((r) => {
          const mine = state.answers.get(r.assignment_id);
          return mine
            ? {...r, status: 'excluded' as const, my_decision: mine.decision, my_answered_at: mine.created_at, outcome: mine.decision}
            : r;
        });
      return ok({
        ...records(listed),
        inclusion_criteria: ['Adults with heart failure'],
        exclusion_reasons: ['Wrong population'],
        reviewer_count: state.chosen ? 1 : null,
        undoable: undoable(),
      });
    }),
    http.get(ASSIGNMENT_URL, async ({params}) => {
      const id = params.assignmentId as string;
      await state.holdReads;
      if (state.gone.has(id)) return fail(404, 'NOT_FOUND');
      return state.broken.has(id) ? fail(400, 'BROKEN') : ok(read(id));
    }),
    http.post(DECIDE_URL, async ({params, request}) => {
      const id = params.assignmentId as string;
      const body = (await request.json()) as ScreeningDecisionCreate;
      await state.holdSaves;
      const refused = state.saves.shift();
      if (refused) return refused();
      state.bodies.push({id, ...body});
      state.answers.set(id, {
        id: `d${state.bodies.length}`,
        decision: body.decision,
        exclusion_reason: null,
        rationale: body.rationale ?? null,
        created_at: `2026-01-01T00:00:0${state.bodies.length}Z`,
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
  return state;
}
function held() {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {hold, release};
}
const offline = () => HttpResponse.error();
const stored = (state: ReturnType<typeof backend>) => state.bodies.map(({id, decision}) => `${id}:${decision}`);

const request = {requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()};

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

function Screens({cfg}: {cfg: ScreeningConfigRead}) {
  const [params] = useSearchParams();
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <Announcer projectId="p1" />
      {params.get('read') === '1' && !params.get('article') ? (
        <TitleRecord
          projectId="p1"
          config={cfg}
          view="queue"
          record={null}
          views={[{id: 'setup', label: 'Setup', icon: SlidersHorizontal, content: <p>Who decides here</p>}]}
        />
      ) : params.get('article') ? null : (
        <TitleHome phase="title_abstract" projectId="p1" config={cfg} check={undefined} request={request} onSetup={vi.fn()} onMethods={vi.fn()} />
      )}
    </>
  );
}

let client: AppQueryClient;
function mount({cfg = config({reviewer_count: 1}), path = 'read=1'}: {cfg?: ScreeningConfigRead; path?: string} = {}) {
  client = new AppQueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=title_abstract&${path}`]}>
          <SidebarProvider>
            <HeaderActionsProvider>
              <Header />
              <main>
                <Screens cfg={cfg} />
              </main>
              <SidePanelSlot />
            </HeaderActionsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
/** The record is on screen and its quiet has passed. */
const reading = async (name: string) => {
  const heading = await screen.findByRole('heading', {name: `${name} title`});
  quiet();
  return heading;
};
/** It takes the focus from code only and is no control: neither the browser's frame nor one of ours. */
const expectNoFrame = (heading: HTMLElement) => {
  expect(heading).toHaveClass('outline-hidden');
  expect(heading.className).not.toMatch(/focus(-visible)?:/);
};
const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, {key: name});
const button = (name: string) => screen.getByRole('button', {name});
const live = () => document.querySelector('body > [role="status"]')!;
const address = () => screen.getByTestId('address').textContent;
const noteField = () => screen.getByLabelText('Note (optional)');

beforeEach(() => {
  cover.value = false;
  localStorage.clear();
});
afterEach(() => {
  cleanup(); // first: a screen still there would read the list again, in the next test
  clearAnswerQueues();
});

describe('TitleRecord: reading and answering', () => {
  it('shows the record, its details and the way back; the focus is on the title, with no frame', async () => {
    backend();
    mount();
    const heading = await reading('Barros');
    expect(heading).toHaveFocus();
    expectNoFrame(heading);
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    const details = screen.getByRole('complementary', {name: 'About this record'});
    for (const text of ['Barros X, Silva Y', 'Lancet', '2021', 'Clinical Trial', 'Portuguese', 'Walking']) {
      expect(within(details).getByText(text)).toBeInTheDocument();
    }
    expect(within(details).getByRole('link', {name: '123'})).toHaveAttribute('href', 'https://pubmed.ncbi.nlm.nih.gov/123/');
    expect(within(details).queryByText('DOI')).toBeNull();

    await userEvent.click(button('Title & abstract'));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
  });

  it('the text keeps its left edge when the panel narrows the record: its padding follows the window', async () => {
    backend();
    mount();
    await reading('Barros');
    const padded = screen.getByRole('article').parentElement as HTMLElement;
    expect(padded).toHaveClass('p-4', 'min-[50rem]:p-6');
    expect(padded.className).not.toMatch(/@\[[^\]]+\]\/record:p/);
  });

  it('I stores include and shows the next record, focus on its title', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('i');
    const next = await screen.findByRole('heading', {name: 'Costa title'});
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(stored(state)).toEqual(['a1:include']));
    expect(screen.getByText('Barros 2020.')).toBeInTheDocument();
    expect(screen.getByText('You: Include.')).toBeInTheDocument();
  });

  it('an answer before the text is there is refused', async () => {
    const state = backend();
    const {hold, release} = held();
    state.holdReads = hold;
    mount();
    await screen.findByRole('button', {name: 'Include'});
    await pause(50);
    key('i');
    await userEvent.click(button('Include'));
    release();
    await reading('Barros');
    expect(stored(state)).toEqual([]);
  });

  it('J and K move without an answer', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('j');
    expect(await reading('Costa')).toHaveFocus();
    key('k');
    expect(await reading('Barros')).toHaveFocus();
    expect(stored(state)).toEqual([]);
  });

  it('B looks again at the last record, from the queue, and Esc goes back to the home', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(stored(state)).toHaveLength(1));
    key('Escape');
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=title_abstract'));
    await userEvent.click(await screen.findByRole('button', {name: /^Continue/}));
    await reading('Costa');
    key('b');
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1&article=art1');
  });

  it('after the last answer the home says that nothing is left', async () => {
    const state = backend(1);
    mount();
    await reading('Barros');
    key('e');
    expect(await screen.findByText(/1 screened/)).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Exclude saved'));
    expect(stored(state)).toEqual(['a1:exclude']);
  });
});

describe('TitleRecord: a save that fails', () => {
  it('comes back with its answer, Retry has the focus and Enter sends it', async () => {
    const state = backend();
    state.saves = [offline];
    mount();
    await reading('Barros');
    key('i');
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(screen.getByRole('heading', {name: 'Barros title'})).toBeInTheDocument();
    expect(screen.getByText('Not saved.')).toBeInTheDocument();
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(live()).toHaveTextContent('Not saved: Barros 2020');

    await userEvent.keyboard('{Enter}');
    expect(await reading('Costa')).toHaveFocus();
    expect(stored(state)).toEqual(['a1:include']);
  });

  it('I on the returned record replaces its answer and does not touch the next one', async () => {
    const state = backend();
    state.saves = [offline];
    mount();
    await reading('Barros');
    key('e');
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    key('i'); // within the quiet of its return
    await pause(50);
    expect(stored(state)).toEqual([]);
    quiet();
    key('i');
    await reading('Costa');
    expect(stored(state)).toEqual(['a1:include']);
  });

  it('a note typed on the next record is still there after a failed save', async () => {
    const state = backend();
    const {hold, release} = held();
    state.holdSaves = hold;
    state.saves = [offline];
    mount();
    await reading('Barros');
    key('i');
    await screen.findByRole('heading', {name: 'Costa title'});
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    release();
    // It does not switch under the typing: the line says it.
    expect(await screen.findByText('Not saved:')).toBeInTheDocument();
    expect(screen.getByText('Barros 2020')).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Costa title'})).toBeInTheDocument();
    expect(noteField()).toHaveFocus();

    act(() => noteField().blur());
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(screen.getByRole('heading', {name: 'Barros title'})).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    // Its note is open, and the title has the focus: nobody is put in the field.
    expect(await reading('Costa')).toHaveFocus();
    expect(noteField()).toHaveValue('Small');
  });

  it('409 confirm needed: the sentence with the number, then Retry stores it', async () => {
    const needed = () =>
      HttpResponse.json(
        {ok: false, error: {code: 'SCREENING_CONFIRM_NEEDED', message: 'x', details: {affected: 12}}},
        {status: 409},
      );
    const state = backend();
    state.chosen = false;
    state.saves = [needed];
    mount({cfg: config({...MANAGER, reviewer_count: null})});
    await reading('Barros');
    key('e');
    expect(await screen.findByText(/^12 articles already have extraction or quality data/)).toBeInTheDocument();
    await userEvent.click(button('Open Setup'));
    expect(screen.getByText('Who decides here')).toBeVisible();
    expect(within(screen.getByRole('banner')).getByRole('button', {name: 'Setup'})).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(button('Retry'));
    await screen.findByRole('heading', {name: 'Costa title'});
    expect(stored(state)).toEqual(['a1:exclude']);
  });

  it('…and Open Setup is for a manager only', async () => {
    const state = backend();
    state.chosen = false;
    state.saves = [() => fail(409, 'SCREENING_CONFIRM_NEEDED')];
    mount({cfg: config({reviewer_count: null})});
    await reading('Barros');
    key('e');
    await screen.findByRole('button', {name: 'Retry'});
    expect(screen.queryByRole('button', {name: 'Open Setup'})).toBeNull();
  });
});

describe('TitleRecord: the home after the last answer', () => {
  it('names the answer on its way, which Undo takes back', async () => {
    const state = backend(2);
    mount();
    await reading('Barros');
    key('e');
    await waitFor(() => expect(stored(state)).toHaveLength(1));
    await reading('Costa');
    const {hold, release} = held();
    state.holdSaves = hold;
    key('i');
    expect(await screen.findByRole('button', {name: 'Undo'})).toBeInTheDocument();
    await waitFor(() => expect(address()).not.toContain('read=1'));
    expect(screen.getByText('Costa 2020.')).toBeInTheDocument();
    expect(screen.queryByText('Barros 2020.')).toBeNull();
    await userEvent.click(button('Undo'));
    release();
    expect(await reading('Costa')).toHaveFocus();
    expect([...state.answers.keys()]).toEqual(['a1']);
  });

  it('shows why that answer was refused', async () => {
    const state = backend(1);
    const {hold, release} = held();
    state.holdSaves = hold;
    state.saves = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    mount();
    await reading('Barros');
    key('i');
    await waitFor(() => expect(address()).not.toContain('read=1'));
    release();
    expect(
      await within(screen.getByRole('main')).findByText('Barros 2020: This record already has all its reviewers.'),
    ).toBeInTheDocument();
  });
});

describe('TitleRecord: a press belongs to the record it began on', () => {
  it('a slow press does not answer the record that came back meanwhile', async () => {
    const state = backend();
    const {hold, release} = held();
    state.holdSaves = hold;
    state.saves = [offline];
    mount();
    await reading('Barros');
    key('e');
    await reading('Costa');
    const user = userEvent.setup();
    await user.pointer({keys: '[MouseLeft>]', target: button('Include')});
    release();
    await reading('Barros');
    await user.pointer({keys: '[/MouseLeft]', target: button('Include')});
    await pause(100);
    expect(stored(state)).toEqual([]);
    expect(button('Exclude')).toHaveAccessibleDescription('Not saved.');
  });
});

describe('TitleRecord: the note', () => {
  it('nothing is typed on a record that is about to close: the letters would answer the next one', async () => {
    const state = backend();
    state.chosen = false;
    const {hold, release} = held();
    state.holdSaves = hold;
    mount({cfg: config({reviewer_count: null})});
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    await userEvent.click(button('Exclude'));
    expect(noteField()).toBeDisabled();
    release();
    await reading('Costa');
    expect(state.bodies).toMatchObject([{id: 'a1', rationale: 'Small'}]);
    expect(button('Note')).toBeEnabled();
  });

  it('typing answers nothing; the note goes with its record', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Note'));
    expect(noteField()).toHaveFocus();
    await userEvent.type(noteField(), 'mild even');
    expect(noteField()).toHaveValue('mild even');
    expect(screen.getByRole('heading', {name: 'Barros title'})).toBeInTheDocument();

    await userEvent.click(button('Exclude'));
    expect(await reading('Costa')).toHaveFocus();
    expect(screen.queryByLabelText('Note (optional)')).toBeNull();
    key('i');
    await waitFor(() => expect(state.bodies).toHaveLength(2));
    expect(state.bodies[0]).toMatchObject({id: 'a1', decision: 'exclude', rationale: 'mild even'});
    expect(state.bodies[1]).not.toHaveProperty('rationale');
  });

  it('Note pressed again closes an empty field, and goes into a written one', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.click(button('Note'));
    expect(screen.queryByLabelText('Note (optional)')).toBeNull();
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'x');
    await userEvent.click(button('Note'));
    expect(noteField()).toHaveFocus();
  });
});

describe('TitleRecord: undo', () => {
  it('U opens the undone record, focus on its title', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(stored(state)).toHaveLength(1));
    key('u');
    key('i'); // before the undone record is open: answers nobody
    expect(await reading('Barros')).toHaveFocus();
    expect(live()).toHaveTextContent('Answer undone');
    expect(stored(state)).toEqual(['a1:exclude']);
    expect(state.answers.size).toBe(0);
  });

  it.each([
    ['the home', 2],
    ['nothing left', 1],
  ])('from %s too', async (_from, size) => {
    const state = backend(size);
    mount();
    await reading('Barros');
    key('e');
    await waitFor(() => expect(stored(state)).toHaveLength(1));
    if (size > 1) {
      await reading('Costa');
      key('Escape');
    }
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    expect(await reading('Barros')).toHaveFocus();
    expect(address()).toContain('read=1');
  });
});

describe('TitleRecord: what is said', () => {
  it('with a slow save and two answers the live region names each saved record, never the next', async () => {
    const state = backend();
    const {hold, release} = held();
    state.holdSaves = hold;
    mount();
    await screen.findByRole('heading', {name: 'Barros title'});
    const said: string[] = [];
    const observer = new MutationObserver(() => said.push(live().textContent));
    observer.observe(live(), {childList: true, characterData: true, subtree: true});
    quiet();
    key('e');
    await screen.findByRole('heading', {name: 'Costa title'});
    quiet();
    key('i');
    release();
    await waitFor(() => expect(stored(state)).toHaveLength(2));
    await waitFor(() => expect([...new Set(said)]).toEqual(['Barros 2020: Exclude saved', 'Costa 2020: Include saved']));
    observer.disconnect();
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
  });

  it('a refusal is said in the line and in the live region, and the next record is open', async () => {
    const state = backend();
    state.saves = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    mount();
    await reading('Barros');
    key('e');
    const text = 'Barros 2020: This record already has all its reviewers.';
    await waitFor(() => expect(live()).toHaveTextContent(text));
    expect(within(document.querySelector('main')!).getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Costa title'})).toBeInTheDocument();
  });

  it('the suggestion shows only when served, and its id is sent', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    expect(screen.queryByText(SUGGESTION.reason)).toBeNull();
    key('i');
    await waitFor(() => expect(state.bodies[0]).not.toHaveProperty('ai_suggestion_id'));
    cleanup();
    clearAnswerQueues();
    client.clear();

    state.suggestion = SUGGESTION;
    mount();
    await reading('Costa');
    expect(screen.getByText(SUGGESTION.reason)).toBeInTheDocument();
    key('i');
    await waitFor(() => expect(state.bodies[1]).toMatchObject({id: 'a2', ai_suggestion_id: 's1'}));
  });

  it('a suggestion that went stale: the record was read again, and the answer is given again', async () => {
    const state = backend();
    state.suggestion = SUGGESTION;
    state.saves = [() => fail(409, 'SCREENING_AI_SUGGESTION_STALE')];
    mount();
    await reading('Barros');
    state.suggestion = {...SUGGESTION, id: 's2', reason: 'Another reading.'};
    key('i');
    expect(await screen.findByText('The AI suggestion changed, so the record was read again. Answer it again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
    expect(screen.getByText('Another reading.')).toBeInTheDocument();
    expect(await reading('Barros')).toHaveFocus();
    key('i');
    await waitFor(() => expect(state.bodies).toMatchObject([{id: 'a1', ai_suggestion_id: 's2'}]));
  });
});

describe('TitleRecord: what cannot be read', () => {
  it('open record gone: said once, the next loads', async () => {
    const state = backend();
    state.gone.add('a1');
    // The list still has it: it goes between the two reads.
    server.use(http.get(RECORDS_URL, () => ok({...records(ROWS), reviewer_count: 1}), {once: true}));
    mount();
    expect(await reading('Costa')).toHaveFocus();
    expect(live()).toHaveTextContent('Barros 2020 is no longer in your queue.');
  });

  it('a record that did not load has one line and Retry', async () => {
    const state = backend();
    state.broken.add('a1');
    mount();
    expect(await screen.findByText('This record did not load.')).toBeInTheDocument();
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    key('i');
    expect(stored(state)).toEqual([]);
    state.broken.clear();
    await userEvent.click(button('Retry'));
    expect(await reading('Barros')).toHaveFocus();
    expect(screen.queryByText('This record did not load.')).toBeNull();
  });

  it('the list not read again after a refusal: one line with Retry, and reading goes on', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    state.failLists = true;
    state.saves = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    key('e');
    const main = within(screen.getByRole('main'));
    const line = 'The list of records was not read again.';
    expect(await main.findByText(line)).toBeInTheDocument();
    expect(live()).toHaveTextContent(`Barros 2020: This record already has all its reviewers.${line}`);
    expect(await reading('Costa')).toBeInTheDocument();
    state.failLists = false;
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(main.queryByText(line)).toBeNull());
    expect(screen.getByRole('heading', {name: 'Costa title'})).toHaveFocus();
  });

  it('the list not read at all: one line with Retry', async () => {
    const state = backend();
    state.failLists = true;
    mount();
    expect(await screen.findByText('Could not load the records')).toBeInTheDocument();
    state.failLists = false;
    await userEvent.click(button('Retry'));
    expect(await reading('Barros')).toHaveFocus();
  });
});

describe('TitleRecord: Criteria and the other views', () => {
  it('Criteria is open on a first visit and does not pause the keys; Setup does, and Esc leaves it', async () => {
    const state = backend();
    mount({cfg: config({reviewer_count: 1, exclusion_reasons: ['Children only']})});
    await reading('Barros');
    expect(screen.getByText('Adults with heart failure')).toBeInTheDocument();
    // The protocol's own, not the usual reasons of the read.
    expect(screen.getByText('Children only')).toBeInTheDocument();
    expect(screen.queryByText('Wrong population')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Criteria'})?.closest('main') ?? null).toBeNull();

    await userEvent.click(button('Setup'));
    expect(screen.getByText('Answer keys wait while Setup is open. Esc closes it.')).toBeInTheDocument();
    key('i');
    expect(stored(state)).toEqual([]);
    key('Escape');
    expect(screen.getByRole('heading', {name: 'Barros title'})).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Answer keys wait/)).toBeNull());
    key('i');
    await reading('Costa');
    await waitFor(() => expect(stored(state)).toEqual(['a1:include']));
  });

  it('? shows the keys', async () => {
    backend();
    mount();
    await reading('Barros');
    fireEvent.keyDown(document.body, {key: '?', shiftKey: true});
    expect(await screen.findByText('Show the keys')).toBeVisible();
    expect(screen.getByText('Answer keys wait while Keys is open. Esc closes it.')).toBeInTheDocument();
  });

  it('the focus stays in the panel when a record is answered from there', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    const inPanel = document.querySelector<HTMLElement>('[id^="side-panel:"] button')!;
    inPanel.focus();
    key('i');
    await reading('Costa');
    await waitFor(() => expect(stored(state)).toHaveLength(1));
    expect(inPanel).toHaveFocus();
  });

  it('phone: Criteria is above the bar, the answers stay reachable', async () => {
    cover.value = true;
    const state = backend();
    mount();
    await reading('Barros');
    expect(screen.queryByText('Adults with heart failure')).toBeNull();
    await userEvent.click(button('Criteria'));
    const sheet = screen.getByRole('region', {name: 'Criteria'});
    expect(within(sheet).getByText('Adults with heart failure')).toBeInTheDocument();
    expect(screen.getAllByText('Adults with heart failure')).toHaveLength(1);
    const heading = within(sheet).getByRole('heading', {name: 'Criteria'});
    expect(heading).toHaveFocus();
    expectNoFrame(heading);
    expect(sheet.compareDocumentPosition(button('Include')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('main')).not.toHaveAttribute('inert');

    await userEvent.click(button('Include'));
    await reading('Costa');
    await waitFor(() => expect(stored(state)).toEqual(['a1:include']));
    expect(screen.getByRole('region', {name: 'Criteria'})).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', {name: 'Close'}));
    expect(screen.queryByRole('region', {name: 'Criteria'})).toBeNull();
    expect(button('Criteria')).toHaveFocus();
  });
});
