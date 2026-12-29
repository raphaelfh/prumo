/** The concepts of the Search view, of which one is open at a time: what a closed one says, and where the focus goes. */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {Toaster, toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  conceptHeader,
  conceptStatus,
  lostAnswer,
  openConcept,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  strategyRead,
  suggestionRun,
  termAction,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import type {BlocksStrategy, Term} from '@/lib/search/strategyDocument';

type Concept = BlocksStrategy['concepts'][number];
type Suggestions = NonNullable<Parameters<typeof serveSuggestions>[0]>;

const LATER = {timeout: 3000};
const POLLED = {timeout: 4000};

const concept = (id: string, name: string, ...terms: string[]): Concept => ({
  id,
  name,
  element: null,
  terms: terms.map(word),
});
const PEOPLE = concept('c1', 'People', 'asthma');
const OUTCOME = concept('c2', 'Outcome', 'death', 'survival', 'relapse');
const HEART: Term = {kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower: true};
const WITH_HEADING: Concept = {...PEOPLE, terms: [HEART]};
const strategyOf = (...concepts: Concept[]): BlocksStrategy => ({...(blocksStrategy() as BlocksStrategy), concepts});

interface Start {
  concepts?: Concept[];
  suggestions?: Suggestions;
  options?: Parameters<typeof serveStrategy>[1];
}

async function start({concepts = [PEOPLE, OUTCOME], suggestions, options}: Start = {}) {
  serveSearches(() => [], options?.canReview ?? true);
  const pubmed = servePubmed();
  const strategy = serveStrategy(strategyRead(strategyOf(...concepts)), options);
  const api = serveSuggestions(suggestions);
  renderSearch(STRATEGY_PATH);
  await screen.findByRole('group', {name: concepts[0].name});
  // The suggestions are read after the strategy; a viewer reads none.
  if (options?.canReview !== false) await screen.findByRole('button', {name: /^Suggest terms/});
  return {strategy, api, pubmed};
}

const group = (name: string) => within(screen.getByRole('group', {name}));
const termBox = (name = 'People') => group(name).getByRole('textbox', {name: 'Add a term'});
const nameBox = (name: string) => group(name).getByRole('textbox', {name: 'Concept name'});
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
/** The names of the open concepts. */
const opened = () =>
  screen
    .getAllByRole('heading', {level: 3})
    .flatMap((heading) => within(heading).queryAllByRole('button', {expanded: true}))
    .map((header) => header.closest('[role="group"]')?.getAttribute('aria-label'));

type Strategy = ReturnType<typeof serveStrategy>;
const sent = (strategy: Strategy) => (strategy.puts.at(-1)?.document as BlocksStrategy | undefined)?.concepts;

/** MeSH through our two routes; `hold` keeps the answers back until it is called. */
function serveMesh(synonyms: string[] = []) {
  let gate: Promise<void> | null = null;
  const answered = async (data: object) => {
    await gate;
    return HttpResponse.json({ok: true, data});
  };
  const hit = {descriptor: 'D006333', heading: 'Heart Failure'};
  const url = '*/api/v1/projects/:projectId/search-strategy/mesh';
  server.use(
    http.post(`${url}/search`, () => answered({headings: [hit]})),
    http.post(`${url}/heading`, () => answered({...hit, synonyms})),
  );
  return {
    hold(): () => void {
      let open = () => {};
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => open();
    },
  };
}
const lookUp = async () => {
  await userEvent.type(termBox(), 'heart failure');
  await press('Look up in MeSH');
};

/** Somebody else saves `concepts`, a term is added over them here, and the other version is taken. */
async function takeOther(strategy: Strategy, from: string, ...concepts: Concept[]) {
  strategy.stored = strategyRead(strategyOf(...concepts), 2);
  await userEvent.type(termBox(from), 'mine{Enter}');
  const dialog = await screen.findByRole('dialog', {}, LATER);
  await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

afterEach(() => {
  // Else the page saves what is left as it goes, and the next test's server gets it.
  act(() => clearAllStrategyDrafts());
  toast.dismiss();
  vi.restoreAllMocks();
});

describe('one concept open at a time', () => {
  it('the first is open on arrival, and opening one closes the other', async () => {
    await start();
    expect(opened()).toEqual(['People']);
    expect(termBox('People')).toBeVisible();
    expect(group('Outcome').queryByRole('textbox')).toBeNull();
    await userEvent.click(conceptHeader('Outcome'));
    expect(opened()).toEqual(['Outcome']);
    expect(termBox('Outcome')).toBeVisible();
    expect(group('People').queryByRole('textbox')).toBeNull();
    expect(conceptHeader('Outcome')).toHaveFocus();
    expect(screen.getByText('AND')).toBeVisible();
  });

  it('pressing the open one closes it', async () => {
    await start();
    await userEvent.click(conceptHeader('People'));
    expect(opened()).toEqual([]);
    expect(screen.queryByRole('textbox', {name: 'Add a term'})).toBeNull();
    await userEvent.click(conceptHeader('People'));
    expect(opened()).toEqual(['People']);
  });

  it('the header has number, name, terms, figure', async () => {
    await start();
    await within(conceptHeader('Outcome')).findByText('500 records');
    const alone = '500 records alone, without the limits';
    expect(conceptHeader('People')).toHaveAccessibleName(`Concept 1 People 1 term ${alone}`);
    expect(conceptHeader('Outcome')).toHaveAccessibleName(`Concept 2 Outcome 3 terms ${alone}`);
    const panel = document.getElementById(conceptHeader('Outcome').getAttribute('aria-controls')!);
    expect(panel).not.toBeVisible();
    await openConcept('Outcome');
    expect(panel).toBeVisible();
  });

  it('Tab goes from header to header past a closed concept', async () => {
    await start({concepts: [PEOPLE, OUTCOME, concept('c3', 'Test')]});
    await userEvent.click(conceptHeader('People'));
    await userEvent.tab();
    expect(conceptHeader('Outcome')).toHaveFocus();
    await userEvent.tab();
    expect(conceptHeader('Test')).toHaveFocus();
  });

  it('a viewer opens and reads every concept, and nothing is asked', async () => {
    const {strategy, api, pubmed} = await start({options: {canReview: false}});
    expect(group('People').getByText('asthma')).toBeVisible();
    await openConcept('Outcome');
    expect(group('Outcome').getByText('relapse')).toBeVisible();
    expect(group('People').getByText('asthma')).not.toBeVisible();
    expect(conceptStatus('People')).toBeEmptyDOMElement();
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    expect([strategy.puts, pubmed.checks, pubmed.counted, api.starts]).toEqual([[], [], [], []]);
    expect(api.reads).toBe(0);
  });
});

describe('a closed concept says what waits in it', () => {
  it('what is half typed survives closing and is said in the header', async () => {
    await start();
    await userEvent.type(termBox(), 'hea');
    expect(conceptStatus('People')).toBeEmptyDOMElement();
    await openConcept('Outcome');
    expect(conceptStatus('People')).toHaveTextContent(/^Term not added$/);
    expect(conceptStatus('Outcome')).toBeEmptyDOMElement();
    expect(conceptHeader('People')).toHaveAccessibleDescription('Term not added');
    await openConcept('People');
    expect(termBox()).toHaveValue('hea');
    expect(conceptStatus('People')).toBeEmptyDOMElement();
  });

  const run = (over: Parameters<typeof suggestionRun>[0]) => ({runs: [suggestionRun(over)]});
  const [first] = suggestionRun().candidates;
  type Api = ReturnType<typeof serveSuggestions>;

  it.each<[string, string, {concepts?: Concept[]; suggestions?: Suggestions; act?: (api: Api) => Promise<void>}]>([
    [
      'Name not saved',
      'a name over 200 characters',
      {
        act: async () => {
          await userEvent.clear(nameBox('People'));
          await userEvent.click(nameBox('People'));
          await userEvent.paste('a'.repeat(201));
        },
      },
    ],
    ['Term not added', 'a refused quote', {act: () => userEvent.type(termBox(), '"sepsis{Enter}')}],
    [
      'Term not added · Looking up in MeSH',
      'MeSH has not answered',
      {
        act: async () => {
          serveMesh().hold();
          await lookUp();
        },
      },
    ],
    [
      'Term not added · Choose a MeSH heading',
      'MeSH answered',
      {
        act: async () => {
          serveMesh();
          await lookUp();
          await screen.findByRole('button', {name: 'Heart Failure'});
        },
      },
    ],
    [
      'Names from MeSH',
      'other names of a heading wait',
      {
        concepts: [WITH_HEADING, OUTCOME],
        act: async () => {
          serveMesh(['Cardiac Failure']);
          await termAction('Heart Failure', 'Synonyms from MeSH');
          await screen.findByRole('button', {name: 'Add Cardiac Failure'});
        },
      },
    ],
    [
      'Add a term needs a look',
      'MeSH gave no other names, for it is down',
      {
        concepts: [WITH_HEADING, OUTCOME],
        act: async () => {
          server.use(http.post('*/search-strategy/mesh/heading', () => lostAnswer()));
          await termAction('Heart Failure', 'Synonyms from MeSH');
          await group('People').findByRole('alert');
        },
      },
    ],
    ['Suggesting', 'a run under way', {suggestions: run({status: 'running', candidates: []})}],
    ['1 suggestion', 'one waits', {suggestions: run({candidates: [first]})}],
    ['2 suggestions', 'two wait', {suggestions: run({})}],
    ['No other term suggested', 'the AI had none', {suggestions: run({status: 'nothing', candidates: []})}],
    [
      'Suggestions need a look',
      'a failed run',
      {suggestions: run({status: 'failed', error_code: 'TIMEOUT', candidates: []})},
    ],
    [
      'Suggestions need a look',
      'a run that cannot be read',
      {
        suggestions: run({status: 'running', candidates: []}),
        act: async (api) => {
          api.fail.read = () => refusal(403, 'FORBIDDEN');
          await group('People').findByText('Could not read the suggestions.', {}, POLLED);
        },
      },
    ],
    [
      'Suggestions need a look',
      'a choice not recorded',
      {
        suggestions: run({}),
        act: async (api) => {
          api.fail.decide = lostAnswer;
          await press('Dismiss wheeze');
          await group('People').findByRole('alert');
        },
      },
    ],
  ])('closed, it says: %s (%s)', async (said, _, {concepts, suggestions, act: prepare}) => {
    const {api} = await start({concepts, suggestions});
    await prepare?.(api);
    const alert = group('People').queryByRole('alert')?.textContent;
    expect(conceptStatus('People')).toBeEmptyDOMElement();
    await openConcept('Outcome');
    expect(conceptStatus('People')).toHaveTextContent(new RegExp(`^${said}$`));
    expect(conceptStatus('People')).toHaveAttribute('role', 'status');
    expect(conceptStatus('People')).toBeVisible();
    // Why is where it was.
    await openConcept('People');
    expect(group('People').queryByRole('alert')?.textContent).toBe(alert);
    expect(conceptStatus('People')).toBeEmptyDOMElement();
  });

  it('two things at once are both said', async () => {
    await start({suggestions: run({})});
    await userEvent.type(termBox(), 'hea');
    await openConcept('Outcome');
    expect(conceptStatus('People')).toHaveTextContent(/^Term not added · 2 suggestions$/);
  });

  it('a suggestion that arrives in a closed concept is said there', async () => {
    const {api} = await start({suggestions: run({status: 'running', candidates: []})});
    await openConcept('Outcome');
    const line = conceptStatus('People');
    expect(line).toHaveTextContent(/^Suggesting$/);
    api.state = {...api.state, runs: [suggestionRun()]};
    await waitFor(() => expect(line).toHaveTextContent(/^2 suggestions$/), POLLED);
    expect(conceptStatus('People')).toBe(line);
    expect(conceptHeader('Outcome')).toHaveFocus();
    expect(opened()).toEqual(['Outcome']);
    await openConcept('People');
    expect(screen.getByRole('list', {name: 'Suggested by AI'})).toBeVisible();
  });

  it('a heading picked before closing goes in, and the focus stays where the person is', async () => {
    const mesh = serveMesh();
    const {strategy} = await start();
    await lookUp();
    const heading = await screen.findByRole('button', {name: 'Heart Failure'});
    const answer = mesh.hold();
    await userEvent.click(heading);
    await openConcept('Outcome');
    // The heading is chosen: MeSH is asked for it.
    expect(conceptStatus('People')).toHaveTextContent(/^Term not added · Looking up in MeSH$/);
    answer();
    await waitFor(() => expect(sent(strategy)?.[0].terms).toEqual([word('asthma'), HEART]), LATER);
    expect(conceptHeader('People')).toHaveAccessibleName(/^Concept 1 People 2 terms /);
    expect(conceptStatus('People')).toBeEmptyDOMElement();
    expect(conceptHeader('Outcome')).toHaveFocus();
    expect(opened()).toEqual(['Outcome']);
  });

  it('a closed box still asks before leaving', async () => {
    await start();
    await userEvent.type(termBox(), 'hea');
    await openConcept('Outcome');
    await press('Go to PRISMA');
    const asked = await screen.findByRole('alertdialog');
    await userEvent.click(within(asked).getByRole('button', {name: 'Keep editing'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await openConcept('People');
    await userEvent.clear(termBox());
    await openConcept('Outcome');
    await press('Go to PRISMA');
    await waitFor(() => expect(window.location.search).toBe('?tab=prisma'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('which concept opens', () => {
  const PROPOSALS = [{element: 'outcomes' as const, name: 'Outcomes', description: '', suggested: false}];

  it('the open concept is kept by its id when another version reorders and renames', async () => {
    const {strategy} = await start();
    await openConcept('Outcome');
    await takeOther(strategy, 'Outcome', {...OUTCOME, name: 'Deaths'}, PEOPLE);
    expect(opened()).toEqual(['Deaths']);
    expect(conceptHeader('Deaths')).toHaveAccessibleName(/^Concept 1 Deaths 3 terms /);
  });

  it('an open concept that a colleague removed leaves the first open', async () => {
    const {strategy} = await start();
    await openConcept('Outcome');
    await takeOther(strategy, 'Outcome', PEOPLE, concept('c3', 'Test'));
    expect(opened()).toEqual(['People']);
  });

  it('a new concept opens with the focus in its name', async () => {
    await start();
    await press('Add a concept');
    expect(opened()).toEqual(['Concept 3']);
    expect(nameBox('Concept 3')).toHaveFocus();
  });

  it('Use X opens it', async () => {
    await start({options: {concepts: PROPOSALS}});
    await press('Use Outcomes');
    expect(opened()).toEqual(['Outcomes']);
    expect(nameBox('Outcomes')).toHaveFocus();
  });

  it('removing the open concept opens its neighbour, whose header has the focus', async () => {
    await start({concepts: [PEOPLE, OUTCOME, concept('c3', 'Test')]});
    await openConcept('Outcome');
    await press('Remove concept');
    expect(opened()).toEqual(['Test']);
    expect(conceptHeader('Test')).toHaveFocus();
    // The last one has none after it.
    await press('Remove concept');
    expect(opened()).toEqual(['People']);
    expect(conceptHeader('People')).toHaveFocus();
    await press('Remove concept');
    expect(screen.queryByRole('group', {name: 'People'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Add a concept'})).toHaveFocus();
  });

  it('Undo opens the one that comes back', async () => {
    render(<Toaster />);
    await start();
    // One added here: its name box took the focus then, and does not as it comes back.
    await press('Add a concept');
    await userEvent.type(termBox('Concept 3'), 'sepsis{Enter}');
    await press('Remove concept');
    expect(opened()).toEqual(['Outcome']);
    const undo = await screen.findByRole('button', {name: 'Undo'});
    // As in Safari, where a press gives a button no focus: the message then has none to give back.
    act(() => undo.click());
    expect(opened()).toEqual(['Concept 3']);
    expect(conceptHeader('Outcome')).toHaveFocus();
  });

  it('Search, document and back keep the open one; a new visit opens the first', async () => {
    await start();
    await openConcept('Outcome');
    await press('Document view');
    await waitFor(() => expect(screen.queryByRole('group', {name: 'Outcome'})).toBeNull());
    await press('Strategy view');
    await screen.findByRole('group', {name: 'Outcome'});
    expect(opened()).toEqual(['Outcome']);
    await press('Sources view');
    await waitFor(() => expect(screen.queryByRole('group', {name: 'Outcome'})).toBeNull());
    await press('Strategy view');
    await screen.findByRole('group', {name: 'Outcome'});
    expect(opened()).toEqual(['People']);
  });

  it('a strategy started over opens its first, though the last one was closed', async () => {
    await start();
    await userEvent.click(conceptHeader('People'));
    await press('Start over');
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Start over'}));
    await userEvent.click(await screen.findByRole('button', {name: 'Start with an empty concept'}));
    expect(opened()).toEqual(['Concept 1']);
  });

  describe('in sight', () => {
    // Nothing overflows in jsdom, so `scrollIntoPane` calls the browser's own.
    let scrolled: MockInstance<typeof Element.prototype.scrollIntoView>;
    beforeEach(() => {
      scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    });

    it.each<[string, string, () => Promise<void>, (() => Promise<void>)?]>([
      ['a press', 'Outcome', () => userEvent.click(conceptHeader('Outcome'))],
      ['Use X', 'Outcomes', () => press('Use Outcomes')],
      ['a removal', 'Outcome', () => press('Remove concept')],
      ['Undo', 'People', () => press('Undo'), () => press('Remove concept')],
    ])('the header that was pressed is kept in sight: %s', async (_, name, move, before) => {
      render(<Toaster />);
      await start({options: {concepts: PROPOSALS}});
      expect(scrolled).not.toHaveBeenCalled();
      if (before) {
        await before();
        await screen.findByRole('button', {name: 'Undo'});
      }
      scrolled.mockClear();
      await move();
      expect(opened()).toEqual([name]);
      expect(scrolled.mock.calls).toEqual([[{block: 'nearest'}]]);
      expect(scrolled.mock.contexts).toEqual([conceptHeader(name)]);
    });

    it('nothing scrolls on arrival, nor as the other version is taken', async () => {
      const {strategy} = await start();
      await takeOther(strategy, 'People', OUTCOME, PEOPLE);
      expect(opened()).toEqual(['Outcome']);
      expect(scrolled).not.toHaveBeenCalled();
    });
  });
});
