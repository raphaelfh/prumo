/** *Suggest terms* of a concept, as the Search view shows it. */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {Toaster, toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

const role = vi.hoisted(() => ({isManager: true, loading: false, unread: false, asked: 0}));
// The real hook reads project_members through Supabase. Here a second read gets its answer.
vi.mock('@/hooks/useProjectMemberRole', async () => {
  const {useReducer} = await import('react');
  return {
    useProjectMemberRole: () => {
      const [, redraw] = useReducer((n: number) => n + 1, 0);
      role.asked += 1;
      const isManager = role.isManager && !role.unread;
      return {
        role: role.unread ? null : isManager ? 'manager' : 'reviewer',
        isManager,
        loading: role.loading,
        reload: () => {
          role.unread = false;
          redraw();
        },
      };
    },
  };
});

import {
  blocksStrategy,
  clickTwice,
  lostAnswer,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  strategyRead,
  suggestionRun,
  termCount,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {clearAllStrategyDrafts, patchStrategyDraft} from '@/stores/strategyDrafts';
import type {BlocksStrategy, StrategyDocument, Term} from '@/lib/search/strategyDocument';

type Candidate = ReturnType<typeof suggestionRun>['candidates'][number];
type Suggestions = Parameters<typeof serveSuggestions>[0];

const LATER = {timeout: 3000};
const HEADING: Term = {kind: 'mesh', heading: 'Asthma', descriptor: 'D001249', narrower: true};

const candidate = (index: number, term: Term | string, over: Partial<Candidate> = {}): Candidate =>
  ({
    index,
    term: typeof term === 'string' ? word(term) : term,
    count: termCount(),
    decision: null,
    ...over,
  }) as Candidate;

function start(
  suggestions: Suggestions = {},
  document: StrategyDocument = blocksStrategy(word('asthma')),
  options?: Parameters<typeof serveStrategy>[1],
) {
  serveSearches(() => [], options?.canReview ?? true);
  const strategy = serveStrategy(strategyRead(document), options);
  const api = serveSuggestions(suggestions);
  renderSearch(STRATEGY_PATH);
  return {strategy, api};
}

const group = (name = 'Population') => within(screen.getByRole('group', {name}));
const button = (name = 'Population') => screen.getByRole('button', {name: `Suggest terms for ${name}`});
const findButton = (name = 'Population') => screen.findByRole('button', {name: `Suggest terms for ${name}`});
const box = () => screen.getByRole('list', {name: 'Suggested by AI'});
const findBox = () => screen.findByRole('list', {name: 'Suggested by AI'});
const noBox = () => expect(screen.queryByRole('list', {name: 'Suggested by AI'})).toBeNull();
const row = (text: string) => within(within(box()).getByText(text).closest('li')!);
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const inConcept = (text: string) => screen.queryByRole('button', {name: `Remove ${text}`});
const sent = (strategy: ReturnType<typeof serveStrategy>) =>
  (strategy.puts.at(-1)?.document as BlocksStrategy | undefined)?.concepts[0].terms;
/** Past the save delay, with whatever it sends answered. */
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

beforeEach(() => {
  Object.assign(role, {isManager: true, loading: false, unread: false, asked: 0});
  servePubmed();
});
afterEach(() => {
  vi.useRealTimers();
  // Else the page saves what is left as it goes, and the next test's server gets it.
  act(() => clearAllStrategyDrafts());
  toast.dismiss();
  vi.restoreAllMocks();
});

describe('SuggestTerms: asking', () => {
  it('nothing is asked until the press, which sends the concept, the version and no text', async () => {
    const {api, strategy} = start();
    await findButton();
    await afterDelay();
    expect(api.starts).toEqual([]);
    expect(strategy.puts).toEqual([]);
    await userEvent.click(button());
    await waitFor(() => expect(api.starts).toHaveLength(1));
    expect(api.starts[0]).toEqual({
      request_id: expect.any(String),
      concept_id: 'c1',
      strategy_version: 1,
      sends_question: false,
      engine: 'engine-a',
    });
  });

  it('after a change of engine the line names the new one, before anything is sent to it', async () => {
    const {api} = start();
    await findButton();
    api.fail.start = () => refusal(409, 'ENGINE_CHANGED');
    api.state = {...api.state, model: 'Model B', engine: 'engine-b'};
    await userEvent.click(button());
    expect(await group().findByRole('alert')).toHaveTextContent('The AI model was changed. See above what is sent now');
    await waitFor(() => expect(button()).toHaveAccessibleDescription(/^Sends to Model B/));
    expect(api.starts).toHaveLength(1);
  });

  it.each([
    [false, /^Sends to Model A, on your key or the key of the project: the names of the concepts and the terms of this one\./],
    [true, /^Sends to Model A, .*the review question with its criteria and study designs\./],
  ])('says what goes to the model, and with the question when it goes (%s)', async (sends_question, line) => {
    start({sends_question});
    expect(await findButton()).toHaveAccessibleDescription(line);
    expect(button()).toHaveAccessibleDescription(/Nothing is added by itself\.$/);
  });

  it('with no key the button explains and leads to the settings', async () => {
    const {api} = start({model: null, engine: null, engine_problem: 'MISSING_API_KEY'});
    await findButton();
    expect(button()).not.toHaveAttribute('aria-describedby');
    expect(button()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/needs an AI key/)).toBeNull();
    await userEvent.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    expect(group().getByText('This needs an AI key of yours or of the project.')).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Add your AI key'})).toHaveAttribute('href', '/settings?tab=integrations');
    expect(screen.queryByText(/Sends to/)).toBeNull();
    await afterDelay();
    expect(api.starts).toEqual([]);
  });

  it("with the project's engine retired the button leads to the settings of the project", async () => {
    const {api} = start({model: null, engine: null, engine_problem: 'ENGINE_RETIRED'});
    await findButton();
    expect(role.asked).toBe(0);
    await userEvent.click(button());
    expect(screen.queryByText(/A manager of the project/)).toBeNull();
    expect(screen.getByText('The AI engine of this project is no longer available.')).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Choose an AI engine'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=settings&section=ai-engine',
    );
    expect(api.starts).toEqual([]);
  });

  it.each([
    [false, 'A manager of the project must choose another one.'],
    [true, null],
  ])("with the project's engine retired a reviewer gets no link, nor before the role is known (%s)", async (loading, told) => {
    Object.assign(role, {isManager: false, loading});
    start({model: null, engine: null, engine_problem: 'ENGINE_RETIRED'});
    await userEvent.click(await findButton());
    expect(screen.getByText('The AI engine of this project is no longer available.')).toBeInTheDocument();
    expect(screen.queryByText(/A manager of the project/)?.textContent ?? null).toBe(told);
    expect(screen.queryByRole('link', {name: 'Choose an AI engine'})).toBeNull();
  });

  it.each([
    [true, 'link'],
    [false, 'sentence'],
  ])("a role that could not be read is said, and read again on a press (manager: %s, then the %s)", async (isManager) => {
    Object.assign(role, {isManager, unread: true});
    start({model: null, engine: null, engine_problem: 'ENGINE_RETIRED'});
    await userEvent.click(await findButton());
    expect(group().getByRole('alert')).toHaveTextContent('Could not read your role in the project.');
    expect(screen.queryByText(/A manager of the project/)).toBeNull();
    expect(screen.queryByRole('link', {name: 'Choose an AI engine'})).toBeNull();
    await press('Try again');
    expect(group().queryByRole('alert')).toBeNull();
    expect(screen.queryAllByRole('link', {name: 'Choose an AI engine'})).toHaveLength(isManager ? 1 : 0);
    expect(screen.queryAllByText(/A manager of the project/)).toHaveLength(isManager ? 0 : 1);
    expect(button()).toHaveFocus();
  });

  it.each([
    ['OWN_ENGINE_RETIRED', 'The AI engine you chose for this project is no longer available.'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'The AI connection you chose for this project cannot be used.'],
  ] as const)("%s goes back to the project's engine on the spot", async (engine_problem, sentence) => {
    const {api} = start({model: null, engine: null, engine_problem});
    let works = false;
    server.use(
      http.delete('*/api/v1/projects/p1/llm-engine/me', () => {
        if (!works) return lostAnswer();
        api.state = {...api.state, model: 'Model B', engine: 'engine-b', engine_problem: null};
        return HttpResponse.json({ok: true, data: {cleared: true}});
      }),
    );
    await userEvent.click(await findButton());
    expect(screen.getByText(sentence)).toBeInTheDocument();
    await press("Use the project's engine");
    expect(await group().findByRole('alert')).toBeInTheDocument();
    works = true;
    await press("Use the project's engine");
    await waitFor(() => expect(button()).toHaveAccessibleDescription(/^Sends to Model B/));
    expect(screen.queryByText(sentence)).toBeNull();
    expect(button()).not.toHaveAttribute('aria-expanded');
    expect(button()).toHaveFocus();
    expect(api.starts).toEqual([]);
  });

  it('a read that fails after the change of engine says so and offers to read again', async () => {
    const {api} = start({model: null, engine: null, engine_problem: 'OWN_ENGINE_RETIRED'});
    server.use(
      http.delete('*/api/v1/projects/p1/llm-engine/me', () => {
        api.state = {...api.state, model: 'Model B', engine: 'engine-b', engine_problem: null};
        api.fail.read = lostAnswer;
        return HttpResponse.json({ok: true, data: {cleared: true}});
      }),
    );
    await userEvent.click(await findButton());
    await press("Use the project's engine");
    const alert = (await screen.findByText('Could not read the suggestions.')).closest<HTMLElement>('[role="alert"]')!;
    delete api.fail.read;
    await userEvent.click(within(alert).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(button()).toHaveAccessibleDescription(/^Sends to Model B/));
    expect(screen.queryByText('Could not read the suggestions.')).toBeNull();
  });

  const twoConcepts = () => {
    const one = blocksStrategy(word('asthma')) as BlocksStrategy;
    return {...one, concepts: [...one.concepts, {id: 'c2', name: 'Outcome', element: null, terms: [word('death')]}]};
  };
  const openRun = (concept_id: string) =>
    suggestionRun({id: `run-${concept_id}`, request_id: `request-${concept_id}`, concept_id, status: 'running', candidates: []});
  const UNREAD = 'Could not read the suggestions.';

  it('a read refused during a run says so under that concept, once, and Try again reads again', async () => {
    const {api} = start({runs: [openRun('c2')]}, twoConcepts());
    await findButton('Outcome');
    await group('Outcome').findByText('Asking the AI, then checking each term...');
    api.fail.read = () => refusal(403, 'FORBIDDEN');
    const line = await group('Outcome').findByText(UNREAD, {}, {timeout: 4000});
    expect(screen.getAllByText(UNREAD)).toHaveLength(1);
    expect(screen.queryByText('Asking the AI, then checking each term...')).toBeNull();
    expect(button('Outcome')).toHaveAttribute('aria-disabled', 'true');

    delete api.fail.read;
    api.state = {...api.state, runs: [{...suggestionRun(), concept_id: 'c2'}]};
    await userEvent.click(within(line.closest<HTMLElement>('[role="alert"]')!).getByRole('button', {name: 'Try again'}));
    expect(button('Outcome')).toHaveFocus();
    expect(await findBox()).toBeInTheDocument();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it('polls that keep failing during a run say so under that concept, and Try again reads again', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const {api} = start({runs: [openRun('c2')]}, twoConcepts());
    await findButton('Outcome');
    await group('Outcome').findByText('Asking the AI, then checking each term...');
    api.fail.read = () => refusal(500, 'INTERNAL_ERROR');
    for (const failed of [1, 2, 3]) {
      expect(screen.queryByText(UNREAD)).toBeNull();
      const {reads} = api;
      await act(() => vi.advanceTimersByTimeAsync(2100));
      await waitFor(() => expect(api.reads, `poll ${failed}`).toBeGreaterThan(reads));
    }
    const line = await group('Outcome').findByText(UNREAD);
    expect(screen.getAllByText(UNREAD)).toHaveLength(1);
    expect(screen.queryByText('Asking the AI, then checking each term...')).toBeNull();
    vi.useRealTimers();

    delete api.fail.read;
    api.state = {...api.state, runs: [{...suggestionRun(), concept_id: 'c2'}]};
    await userEvent.click(within(line.closest<HTMLElement>('[role="alert"]')!).getByRole('button', {name: 'Try again'}));
    expect(button('Outcome')).toHaveFocus();
    expect(await findBox()).toBeInTheDocument();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it('with a run open in two concepts, each says that it could not be read', async () => {
    const {api} = start({runs: [openRun('c1'), openRun('c2')]}, twoConcepts());
    await findButton('Outcome');
    await group('Outcome').findByText('Asking the AI, then checking each term...');
    api.fail.read = () => refusal(403, 'FORBIDDEN');
    expect(await group('Outcome').findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    expect(group().getByText(UNREAD)).toBeInTheDocument();
    expect(screen.getAllByText(UNREAD)).toHaveLength(2);
  });

  it('a failed read with the open run of a concept no longer there is told under the concepts', async () => {
    const {api} = start({runs: [openRun('gone')]});
    await findButton();
    api.fail.read = () => refusal(403, 'FORBIDDEN');
    expect(await screen.findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    expect(group().queryByText(UNREAD)).toBeNull();
  });

  it('a first read that fails says so, and Try again reads again', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
    const api = serveSuggestions();
    api.fail.read = lostAnswer;
    renderSearch(STRATEGY_PATH);
    const alert = await screen.findByText('Could not read the suggestions.');
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByRole('button', {name: /^Suggest terms/})).toBeNull();
    // The rest of the page works.
    expect(inConcept('asthma')).toBeEnabled();
    delete api.fail.read;
    await press('Try again');
    expect(await findButton()).toBeInTheDocument();
    expect(screen.queryByText('Could not read the suggestions.')).toBeNull();
    expect(document.body).not.toHaveFocus();
  });

  it('after a changed strategy the other version appears and the next press is accepted', async () => {
    const {api, strategy} = start();
    await findButton();
    strategy.stored = strategyRead(blocksStrategy(word('asthma'), word('wheezing')), 2);
    api.fail.start = () => refusal(409, 'STRATEGY_CHANGED');
    await userEvent.click(button());
    expect(await screen.findByRole('button', {name: 'Remove wheezing'})).toBeInTheDocument();
    expect(group().getByRole('alert')).toHaveTextContent('The strategy changed. Look at it and try again.');
    delete api.fail.start;
    await waitFor(() => expect(button()).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.click(button());
    await waitFor(() => expect(api.starts).toHaveLength(2));
    expect(api.starts[1].strategy_version).toBe(2);
    expect(await group().findByText('Asking the AI, then checking each term...')).toBeInTheDocument();
    expect(group().queryByRole('alert')).toBeNull();
  });

  it('waiting is told, and the button waits', async () => {
    const {api} = start();
    await userEvent.click(await findButton());
    const working = await group().findByText('Asking the AI, then checking each term...');
    expect(working.closest('[role="status"]')).not.toBeNull();
    await waitFor(() => expect(button()).toHaveAttribute('aria-disabled', 'true'));
    // It keeps the focus while it waits.
    expect(button()).toHaveFocus();
    await userEvent.click(button());
    await afterDelay();
    expect(api.starts).toHaveLength(1);
  });

  it('waits for the save without a word, and says why after a failed one', async () => {
    const {api, strategy} = start();
    await findButton();
    strategy.next = {response: lostAnswer};
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a word or a phrase'}), 'sepsis{Enter}');
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).not.toHaveAccessibleDescription(/Save your changes first/);
    await screen.findByText('Not saved', {}, LATER);
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription(/Save your changes first\./);
    await userEvent.click(button());
    await afterDelay();
    expect(api.starts).toEqual([]);
  });

  it('a full concept says why nothing can be suggested', async () => {
    const terms = Array.from({length: 100}, (_, i) => word(`term${i}`));
    const {api} = start({}, blocksStrategy(...terms));
    expect(await findButton()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription(/A concept takes up to 100 terms/);
    await userEvent.click(button());
    await afterDelay();
    expect(api.starts).toEqual([]);
  });

  it('leaving for Sources and coming back finds the run', async () => {
    const {api} = start();
    await userEvent.click(await findButton());
    await group().findByText('Asking the AI, then checking each term...');
    await press('Sources view');
    await waitFor(() => expect(screen.queryByRole('group', {name: 'Population'})).toBeNull());
    api.state = {...api.state, runs: [suggestionRun()]};
    await press('Strategy view');
    expect(within(await findBox()).getByText('wheeze')).toBeInTheDocument();
  });
});

describe('SuggestTerms: what came of it', () => {
  it('a failed run says why and Try again starts another', async () => {
    const {api} = start({runs: [suggestionRun({status: 'failed', error_code: 'INVALID_OUTPUT', candidates: []})]});
    await findButton();
    const alert = group().getByRole('alert');
    expect(alert).toHaveTextContent('The answer of the AI could not be read.');
    await userEvent.click(within(alert).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(api.starts).toHaveLength(1));
    expect(button()).toHaveFocus();
    await waitFor(() => expect(group().queryByRole('alert')).toBeNull());
  });

  it('Try again never closes the explanation that shows the way on', async () => {
    start({
      model: null,
      engine: null,
      engine_problem: 'MISSING_API_KEY',
      runs: [suggestionRun({status: 'failed', error_code: 'INVALID_OUTPUT', candidates: []})],
    });
    await findButton();
    await press('Try again');
    expect(screen.getByRole('link', {name: 'Add your AI key'})).toBeInTheDocument();
    await press('Try again');
    expect(screen.getByRole('link', {name: 'Add your AI key'})).toBeInTheDocument();
    await userEvent.click(button());
    expect(screen.queryByRole('link', {name: 'Add your AI key'})).toBeNull();
  });

  it('nothing to suggest', async () => {
    start({runs: [suggestionRun({status: 'nothing', candidates: []})]});
    await findButton();
    expect(group().getByText('The AI suggested no other term.').closest('[role="status"]')).not.toBeNull();
    noBox();
  });

  it.each([
    [
      1,
      '1 suggested heading does not exist in MeSH and was left out.',
      'MeSH did not answer about 1 suggested heading. It is not shown.',
    ],
    [
      2,
      '2 suggested headings do not exist in MeSH and were left out.',
      'MeSH did not answer about 2 suggested headings. They are not shown.',
    ],
  ])('headings MeSH does not have and headings it did not answer for are told apart (%s)', async (n, unknown, unchecked) => {
    start({runs: [suggestionRun({unknown_headings: n, unchecked_headings: n, candidates: [candidate(0, 'wheeze')]})]});
    await findBox();
    expect(group().getByText(unknown)).toBeInTheDocument();
    expect(group().getByText(unchecked)).toBeInTheDocument();
    await press('Dismiss wheeze');
    noBox();
    expect(group().getByText(unknown)).toBeInTheDocument();
    expect(group().getByText(unchecked)).toBeInTheDocument();
  });

  it('the box names the model of the run and says what a count shows', async () => {
    start({model: 'Model B', runs: [suggestionRun({model: 'Model A'})]});
    await findBox();
    expect(group().getByText('Model: Model A')).toBeInTheDocument();
    expect(screen.queryByText('Model: Model B')).toBeNull();
    expect(group().getByText('A count shows that a term finds records, not that it fits.')).toBeInTheDocument();
    expect(button()).toHaveAccessibleDescription(/^Sends to Model B/);
  });

  it('shows each term with its kind and count, zero and outside the index marked', async () => {
    start({
      runs: [
        suggestionRun({
          candidates: [
            candidate(0, 'wheeze', {count: termCount({count: 12345})}),
            candidate(1, HEADING, {count: termCount({count: 7})}),
            candidate(2, 'whezee', {count: termCount({count: 0})}),
            candidate(3, 'odd phrase here', {count: termCount({count: 0, skipped: true})}),
          ],
        }),
      ],
    });
    await findBox();
    expect(row('wheeze').getByText('Title or abstract')).toBeInTheDocument();
    expect(row('wheeze').getByText('12,345')).toBeInTheDocument();
    expect(row('Asthma').getByText('Subject heading (MeSH)')).toBeInTheDocument();
    expect(row('Asthma').getByText('7')).toBeInTheDocument();
    expect(row('whezee').getByText('No records in PubMed')).toBeInTheDocument();
    expect(row('odd phrase here').getByText("Not in PubMed's phrase index")).toBeInTheDocument();
    expect(row('odd phrase here').queryByText('No records in PubMed')).toBeNull();
  });

  it('a word that was not counted says so', async () => {
    start({
      runs: [
        suggestionRun({
          candidates: [
            candidate(0, 'wheeze', {count: termCount({status: 'not_counted', count: null})}),
            candidate(1, 'dyspnea', {count: termCount({status: 'failed', count: null})}),
          ],
        }),
      ],
    });
    await findBox();
    for (const text of ['wheeze', 'dyspnea']) {
      expect(row(text).getByText('Not checked in PubMed')).toBeInTheDocument();
      expect(row(text).queryByText('No records in PubMed')).toBeNull();
    }
  });

  it('a term with markup is shown as text', async () => {
    const text = '<img src=x onerror=alert(1)>';
    start({runs: [suggestionRun({candidates: [candidate(0, text)]})]});
    await findBox();
    expect(within(box()).getByText(text)).toHaveClass('wrap-anywhere');
    expect(box().querySelector('img')).toBeNull();
  });
});

describe('SuggestTerms: deciding', () => {
  const withRun = (over: Parameters<typeof suggestionRun>[0] = {}) => ({runs: [suggestionRun(over)]});
  const one = () => withRun({candidates: [candidate(0, 'wheeze')]});

  it('nothing enters the strategy without a press', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    await afterDelay();
    expect(inConcept('wheeze')).toBeNull();
    expect(strategy.puts).toEqual([]);
    expect(api.decisions).toEqual([]);
  });

  it('Add puts the term in the draft and records it at once, before the save', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    await press('Add wheeze');
    expect(inConcept('wheeze')).toBeInTheDocument();
    await waitFor(() =>
      expect(api.decisions).toEqual([{runId: 'run-1', decisions: [{candidate: 0, verdict: 'accepted'}]}]),
    );
    expect(strategy.puts).toEqual([]);
    expect(within(box()).queryByText('wheeze')).toBeNull();
    await waitFor(() => expect(sent(strategy)).toEqual([word('asthma'), word('wheeze')]), LATER);
  });

  it('a save that fails after Add keeps the decision', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    strategy.next = {response: lostAnswer};
    await press('Add wheeze');
    await screen.findByText('Not saved', {}, LATER);
    expect(inConcept('wheeze')).toBeInTheDocument();
    expect(within(box()).queryByText('wheeze')).toBeNull();
    expect(api.decisions).toHaveLength(1);
    expect(screen.queryByText(/Your choice was not recorded/)).toBeNull();
    // Only a conflict closes *Add*.
    expect(screen.getByRole('button', {name: 'Add bronchial spasm'})).toBeEnabled();
  });

  /** Adds `wheeze` over a version somebody else saved meanwhile. */
  async function conflicted() {
    const both = start(withRun());
    await findBox();
    both.strategy.stored = strategyRead(blocksStrategy(word('asthma'), word('theirs')), 2);
    await press('Add wheeze');
    const dialog = await screen.findByRole('dialog', {}, LATER);
    return {...both, dialog};
  }

  it('a conflict answered with Use theirs keeps the decision', async () => {
    const {api, dialog} = await conflicted();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    expect(await screen.findByRole('button', {name: 'Remove theirs'})).toBeInTheDocument();
    expect(inConcept('wheeze')).toBeNull();
    expect(within(box()).getByText('bronchial spasm')).toBeInTheDocument();
    expect(screen.queryByText('wheeze')).toBeNull();
    expect(api.decisions).toHaveLength(1);
  });

  it('in a conflict nothing is added nor recorded, and Dismiss works', async () => {
    const {api} = await conflicted();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const add = screen.getByRole('button', {name: 'Add bronchial spasm'});
    expect(add).toBeDisabled();
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription(/Save your changes first\./);
    await userEvent.click(add);
    expect(api.decisions).toHaveLength(1);
    await press('Dismiss bronchial spasm');
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    expect(api.decisions[1].decisions).toEqual([{candidate: 1, verdict: 'dismissed'}]);
  });

  it('nothing is recorded when the draft did not take the term: the concept filled up', async () => {
    const terms = Array.from({length: 99}, (_, i) => word(`term${i}`));
    const {api, strategy} = start(withRun(), blocksStrategy(...terms));
    await findBox();
    const buttons = ['Add wheeze', 'Add bronchial spasm'].map((name) => screen.getByRole('button', {name}));
    // Before React can render between the two.
    await act(async () => buttons.forEach((add) => add.click()));
    expect(inConcept('wheeze')).toBeInTheDocument();
    expect(inConcept('bronchial spasm')).toBeNull();
    const second = screen.getByRole('button', {name: 'Add bronchial spasm'});
    expect(second).toBeDisabled();
    expect(second).toHaveAccessibleDescription(/A concept takes up to 100 terms/);
    // Not onto the *Add* that has just closed.
    expect(screen.getByRole('button', {name: 'Dismiss bronchial spasm'})).toHaveFocus();
    await waitFor(() => expect(sent(strategy)).toHaveLength(100), LATER);
    expect(api.decisions).toEqual([{runId: 'run-1', decisions: [{candidate: 0, verdict: 'accepted'}]}]);
  });

  it('two quick adds both go in', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    const buttons = ['Add wheeze', 'Add bronchial spasm'].map((name) => screen.getByRole('button', {name}));
    await act(async () => buttons.forEach((add) => add.click()));
    await waitFor(() => expect(sent(strategy)).toEqual(['asthma', 'wheeze', 'bronchial spasm'].map(word)), LATER);
    expect(api.decisions.flatMap((made) => made.decisions)).toHaveLength(2);
  });

  it('nothing is recorded when the draft did not take the term: the concept was removed', async () => {
    const {api} = start(withRun());
    await findBox();
    const remove = screen.getByRole('button', {name: 'Remove concept'});
    const add = screen.getByRole('button', {name: 'Add wheeze'});
    await act(async () => {
      remove.click();
      add.click();
    });
    expect(screen.queryByRole('group', {name: 'Population'})).toBeNull();
    await afterDelay();
    expect(api.decisions).toEqual([]);
  });

  it('nothing is recorded when the draft refuses: a conflict came before the page showed it', async () => {
    const {api} = start(withRun());
    await findBox();
    const add = screen.getByRole('button', {name: 'Add wheeze'});
    await act(async () => {
      const current = strategyRead(blocksStrategy(word('theirs')), 2);
      patchStrategyDraft('p1', {conflict: {current, yourQueryText: ''}});
      add.click();
    });
    await afterDelay();
    expect(api.decisions).toEqual([]);
    expect(inConcept('wheeze')).toBeNull();
  });

  it('pressing Add twice records it once', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    await clickTwice(screen.getByRole('button', {name: 'Add wheeze'}));
    await waitFor(() => expect(sent(strategy)).toEqual([word('asthma'), word('wheeze')]), LATER);
    expect(api.decisions).toHaveLength(1);
  });

  it('a decision that fails leaves the term in and offers Try again', async () => {
    const {api} = start(one());
    await findBox();
    api.fail.decide = lostAnswer;
    await press('Add wheeze');
    const alert = await group().findByRole('alert');
    expect(alert).toHaveTextContent('Your choice was not recorded. The strategy is as you left it.');
    noBox();
    expect(inConcept('wheeze')).toBeInTheDocument();
    delete api.fail.decide;
    await userEvent.click(within(alert).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    expect(api.decisions[1]).toEqual(api.decisions[0]);
    await waitFor(() => expect(group().queryByRole('alert')).toBeNull());
    expect(button()).toHaveFocus();
  });

  it('removing the term later records nothing and does not offer it again', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    await press('Add wheeze');
    await press('Remove wheeze');
    await waitFor(() => expect(api.decisions).toHaveLength(1));
    await afterDelay();
    expect(within(box()).queryByText('wheeze')).toBeNull();
    expect(inConcept('wheeze')).toBeNull();
    expect(api.decisions).toHaveLength(1);
    expect(strategy.puts).toEqual([]);
  });

  it('Dismiss changes no strategy', async () => {
    const {api, strategy} = start(withRun());
    await findBox();
    await press('Dismiss wheeze');
    await waitFor(() =>
      expect(api.decisions).toEqual([{runId: 'run-1', decisions: [{candidate: 0, verdict: 'dismissed'}]}]),
    );
    expect(within(box()).queryByText('wheeze')).toBeNull();
    await afterDelay();
    expect(strategy.puts).toEqual([]);
    expect(inConcept('wheeze')).toBeNull();
  });

  it('a candidate typed by hand meanwhile goes', async () => {
    const {api} = start(withRun());
    await findBox();
    await userEvent.click(screen.getAllByRole('radio', {name: 'Nearby words'}).at(-1)!);
    await userEvent.type(
      screen.getByRole('textbox', {name: 'Add a word or a phrase'}),
      'Bronchial  Spasm{Enter}',
    );
    // As nearby words it is the same text.
    expect(within(box()).queryByText('bronchial spasm')).toBeNull();
    expect(within(box()).getByText('wheeze')).toBeInTheDocument();
    await afterDelay();
    expect(api.decisions).toEqual([]);
  });

  it('a renamed concept keeps its candidates', async () => {
    start(withRun());
    await findBox();
    await userEvent.type(screen.getByRole('textbox', {name: 'Concept name'}), ' at risk');
    expect(group('Population at risk').getByText('wheeze')).toBeInTheDocument();
    expect(button('Population at risk')).toBeInTheDocument();
  });

  it('Undo of a removed concept brings them back', async () => {
    render(<Toaster />);
    start(withRun());
    await findBox();
    await press('Remove concept');
    noBox();
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    expect(within(await findBox()).getByText('wheeze')).toBeInTheDocument();
  });

  it('focus goes to the next row, then to the button', async () => {
    start(withRun({candidates: ['one', 'two', 'three'].map((text, index) => candidate(index, text))}));
    await findBox();
    await press('Add one');
    expect(screen.getByRole('button', {name: 'Add two'})).toHaveFocus();
    await press('Dismiss three');
    expect(screen.getByRole('button', {name: 'Dismiss two'})).toHaveFocus();
    await press('Dismiss two');
    noBox();
    expect(button()).toHaveFocus();
  });

  it('results do not take the focus', async () => {
    const {api} = start();
    await userEvent.click(await findButton());
    await group().findByText('Asking the AI, then checking each term...');
    const words = screen.getByRole('textbox', {name: 'Add a word or a phrase'});
    await userEvent.type(words, 'half');
    api.state = {...api.state, runs: [suggestionRun()]};
    await screen.findByText('wheeze', {}, {timeout: 4000});
    expect(words).toHaveFocus();
  });
});

describe('SuggestTerms: where it is not', () => {
  it('a viewer sees and asks nothing', async () => {
    const {api} = start({runs: [suggestionRun()]}, undefined, {canReview: false});
    await screen.findByRole('group', {name: 'Population'});
    await afterDelay();
    expect(api.reads).toBe(0);
    expect(screen.queryByRole('button', {name: /^Suggest terms/})).toBeNull();
    noBox();
  });

  it('a pasted query asks nothing', async () => {
    const {api} = start({runs: [suggestionRun()]}, textStrategy());
    await screen.findByRole('textbox', {name: 'PubMed query'});
    await afterDelay();
    expect(api.reads).toBe(0);
    expect(screen.queryByRole('button', {name: /^Suggest terms/})).toBeNull();
  });

  it('a server without the route shows no button', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
    const api = serveSuggestions();
    api.fail.read = () => new Response(JSON.stringify({detail: 'Not Found'}), {status: 404});
    renderSearch(STRATEGY_PATH);
    await screen.findByRole('group', {name: 'Population'});
    await waitFor(() => expect(api.reads).toBe(1));
    await afterDelay();
    expect(screen.queryByRole('button', {name: /^Suggest terms/})).toBeNull();
    expect(screen.queryByText('Could not read the suggestions.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
