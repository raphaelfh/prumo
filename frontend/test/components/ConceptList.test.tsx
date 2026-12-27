import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {Toaster, toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  renderSearch,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {StrategyPageRead} from '@/services/strategyService';

const MESH_SEARCH = '*/api/v1/projects/:projectId/search-strategy/mesh/search';
const MESH_HEADING = '*/api/v1/projects/:projectId/search-strategy/mesh/heading';

type Term = BlocksStrategy['concepts'][number]['terms'][number];
const word = (text: string): Term => ({kind: 'word', text});
const HEART: Term = {kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower: true};

const blocks = (...concepts: [name: string, terms: Term[]][]) =>
  ({
    version: 1,
    mode: 'blocks',
    concepts: concepts.map(([name, terms], i) => ({id: `c${i + 1}`, name, element: null, terms})),
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  }) as unknown as StrategyDocument;

const PROPOSALS: StrategyPageRead['concepts'] = [
  {element: 'population', name: 'Population', description: 'Adults with heart failure', suggested: true},
  {element: 'outcomes', name: 'Outcomes', description: '', suggested: false},
];

function start(document: StrategyDocument | null, options?: Parameters<typeof serveStrategy>[1]) {
  serveSearches(() => [], options?.canReview ?? true);
  const api = serveStrategy(document && strategyRead(document), options);
  renderSearch(STRATEGY_PATH);
  return api;
}

/** MeSH as recorded in `backend/tests/fixtures/mesh`, through our two routes. */
function serveMesh(headings = [{descriptor: 'D006333', heading: 'Heart Failure'}], synonyms = ['Cardiac Failure', 'Myocardial Failure']) {
  const asked: unknown[] = [];
  server.use(
    http.post(MESH_SEARCH, async ({request}) => {
      asked.push(await request.json());
      return HttpResponse.json({ok: true, data: {headings}});
    }),
    http.post(MESH_HEADING, async ({request}) => {
      asked.push(await request.json());
      return HttpResponse.json({ok: true, data: {...headings[0], synonyms}});
    }),
  );
  return asked;
}

const concept = (name: string) => within(screen.getByRole('group', {name}));
const findConcept = async (name: string) => within(await screen.findByRole('group', {name}));
type Scope = ReturnType<typeof concept>;
const wordBox = (scope: Scope) => scope.getByRole('textbox', {name: 'Add a word or a phrase'});
const meshBox = (scope: Scope) => scope.getByRole('textbox', {name: 'Find a MeSH heading'});
const nameBox = (scope: Scope) => scope.getByRole('textbox', {name: 'Concept name'});
const press = (name: string, scope: Scope | typeof screen = screen) =>
  userEvent.click(scope.getByRole('button', {name}));

type Api = ReturnType<typeof serveStrategy>;
const sent = (api: Api) => (api.puts.at(-1)?.document as BlocksStrategy).concepts;
/** Waits for the save that leaves `concepts` as expected. */
const saved = (api: Api, concepts: object[]) =>
  waitFor(() => expect(sent(api)).toMatchObject(concepts), {timeout: 3000});
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

describe('ConceptList', () => {
  it('the suggested concepts are blocks, the others are one press away', async () => {
    const api = start(null, {concepts: PROPOSALS});
    await screen.findByText('Start a search strategy');
    await press('Build from your question');
    expect(concept('Population').getByText(/Adults with heart failure/)).toBeInTheDocument();
    expect(wordBox(concept('Population'))).toHaveValue('');
    expect(screen.queryByRole('group', {name: 'Outcomes'})).toBeNull();
    expect(screen.getByText('Not used in the query')).toBeInTheDocument();
    await press('Use Outcomes');
    expect(nameBox(concept('Outcomes'))).toHaveFocus();
    expect(screen.getByText('AND')).toBeInTheDocument();
    expect(screen.queryByText('Not used in the query')).toBeNull();
    await saved(api, [{element: 'population'}, {element: 'outcomes', terms: []}]);
  });

  it('an empty protocol lets the person name the concepts', async () => {
    const api = start(null);
    await screen.findByText('Start a search strategy');
    await press('Build a search');
    const box = nameBox(concept('Concept 1'));
    await userEvent.clear(box);
    expect(screen.getByText('Write a name. Until then the last one is kept.')).toBeInTheDocument();
    await userEvent.type(box, 'Adults');
    await press('Add a concept');
    expect(nameBox(concept('Concept 1'))).toHaveFocus();
    await saved(api, [{name: 'Adults'}, {name: 'Concept 1'}]);
    await press('Remove concept', concept('Adults'));
    expect(nameBox(concept('Concept 1'))).toHaveFocus();
    await saved(api, [{name: 'Concept 1'}]);
  });

  it('a keyword goes in only when it is pressed', async () => {
    const api = start(blocks(['People', []], ['Test', []]), {keywords: ['sepsis']});
    await findConcept('People');
    expect(screen.getByText('Keywords of the protocol')).toBeInTheDocument();
    expect(concept('Test').queryByRole('button', {name: 'Remove sepsis'})).toBeNull();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    await press('Add sepsis to a concept');
    await userEvent.click(screen.getByRole('menuitem', {name: 'Test'}));
    await saved(api, [{terms: []}, {terms: [{kind: 'word', text: 'sepsis'}]}]);
    await waitFor(() => expect(screen.getByRole('button', {name: 'Add sepsis to a concept'})).toHaveFocus());
  });

  it('a heading is added with its narrower headings, and can be used without them', async () => {
    const asked = serveMesh();
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    await saved(api, [{terms: [HEART]}]);
    expect(asked).toEqual([{text: 'heart failure'}, {heading: 'Heart Failure'}]);
    expect(meshBox(people)).toHaveFocus();
    expect(people.getByText('Subject heading (MeSH)')).toBeInTheDocument();
    await userEvent.click(people.getByRole('checkbox', {name: 'With narrower headings'}));
    await saved(api, [{terms: [{...HEART, narrower: false}]}]);
  });

  it('a made-up heading is refused and adds nothing', async () => {
    serveMesh([]);
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'Heart Failurez{Enter}');
    expect(await people.findByText('MeSH has no heading with this name.')).toBeInTheDocument();
    server.use(
      http.post(MESH_HEADING, () =>
        HttpResponse.json({ok: false, error: {code: 'MESH_HEADING_UNKNOWN', message: 'x'}}, {status: 422}),
      ),
    );
    // Too short for a search: the name is looked up as it is.
    await userEvent.clear(meshBox(people));
    await userEvent.type(meshBox(people), 'Zq{Enter}');
    expect(await people.findByText('MeSH has no heading with this name.')).toBeInTheDocument();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('synonyms are offered after a heading and added one by one', async () => {
    serveMesh();
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    expect(await people.findByText('Synonyms from MeSH')).toBeInTheDocument();
    await press('Add Cardiac Failure', people);
    await saved(api, [{terms: [HEART, word('Cardiac Failure')]}]);
    expect(people.queryByRole('button', {name: 'Add Cardiac Failure'})).toBeNull();
    expect(people.getByRole('button', {name: 'Add Myocardial Failure'})).toHaveFocus();
    await press('Dismiss', people);
    expect(people.queryByText('Synonyms from MeSH')).toBeNull();
    expect(meshBox(people)).toHaveFocus();
  });

  it('typing sends nothing to MeSH', async () => {
    const asked = serveMesh();
    start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure');
    await afterDelay();
    expect(asked).toEqual([]);
    await press('Find a MeSH heading', people);
    await waitFor(() => expect(asked).toEqual([{text: 'heart failure'}]));
  });

  it('with MeSH down a word can still be added', async () => {
    server.use(
      http.post(MESH_SEARCH, () =>
        HttpResponse.json({ok: false, error: {code: 'EXTERNAL_SERVICE_ERROR', message: 'x'}}, {status: 502}),
      ),
    );
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'sepsis{Enter}');
    expect(await people.findByText(/MeSH did not answer/)).toBeInTheDocument();
    await userEvent.type(wordBox(people), 'sepsis{Enter}');
    await saved(api, [{terms: [word('sepsis')]}]);
    expect(wordBox(people)).toHaveValue('');
  });

  it('a word with a quotation mark is refused with the reason', async () => {
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(wordBox(people), '"sepsis{Enter}');
    expect(people.getByRole('alert')).toHaveTextContent('Leave out quotation marks and square brackets.');
    expect(wordBox(people)).toHaveValue('"sepsis');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('removing a term moves the focus to the next one', async () => {
    const api = start(blocks(['People', [word('one'), word('two'), word('three')]]));
    const people = await findConcept('People');
    await press('Remove two', people);
    expect(people.getByRole('button', {name: 'Remove three'})).toHaveFocus();
    await press('Remove three', people);
    expect(people.getByRole('button', {name: 'Remove one'})).toHaveFocus();
    await press('Remove one', people);
    expect(wordBox(people)).toHaveFocus();
    await saved(api, [{terms: []}]);
  });

  it('a viewer sees names and terms with no control', async () => {
    start(blocks(['People', [word('heart failure'), HEART]]), {
      canReview: false,
      concepts: PROPOSALS,
      keywords: ['sepsis'],
    });
    const people = await findConcept('People');
    expect(people.getByText('heart failure')).toBeInTheDocument();
    expect(people.getByText('Title or abstract')).toBeInTheDocument();
    expect(people.getByText('With narrower headings')).toBeInTheDocument();
    for (const role of ['textbox', 'button', 'checkbox', 'radio'])
      expect(people.queryAllByRole(role)).toEqual([]);
    for (const name of ['Add a concept', 'Use Outcomes', 'Add sepsis to a concept'])
      expect(screen.queryByRole('button', {name})).toBeNull();
    expect(screen.queryByText(/goes to the U\.S\. National Library/)).toBeNull();
  });

  it('the MeSH credit is shown', async () => {
    start(blocks(['People', []]), {canReview: false});
    expect(await screen.findByText('Subject headings from MeSH, U.S. National Library of Medicine.')).toBeVisible();
  });

  it('it says that a heading goes to the National Library of Medicine and a word to PubMed', async () => {
    const asked = serveMesh();
    const api = start(blocks(['People', []]));
    expect(
      await screen.findByText(
        'A heading you look up goes to the U.S. National Library of Medicine (MeSH). A word you add goes to PubMed, to be checked and counted. Your name and e-mail are not sent.',
      ),
    ).toBeVisible();
    expect(asked).toEqual([]);
    expect(api.puts).toEqual([]);
  });

  it('a phrase is added as nearby words', async () => {
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.click(people.getByRole('radio', {name: 'Nearby words'}));
    expect(people.getByText('Finds the words next to each other, in any order.')).toBeInTheDocument();
    await userEvent.type(wordBox(people), 'heart   failure');
    await press('Add', people);
    await saved(api, [{terms: [{kind: 'nearby', text: 'heart failure'}]}]);
    expect(wordBox(people)).toHaveFocus();
  });

  it('a phrase already added is switched to nearby words and back', async () => {
    const api = start(blocks(['People', [word('heart failure')]]));
    const people = await findConcept('People');
    const row = () => within(people.getByRole('listitem'));
    await userEvent.click(row().getByRole('radio', {name: 'Nearby words'}));
    await saved(api, [{terms: [{kind: 'nearby', text: 'heart failure'}]}]);
    expect(row().getByRole('radio', {name: 'Nearby words'})).toBeChecked();
    await userEvent.click(row().getByRole('radio', {name: 'Exact phrase'}));
    await saved(api, [{terms: [word('heart failure')]}]);
  });

  it('one word or a wildcard cannot be added as nearby words, with the reason', async () => {
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.click(people.getByRole('radio', {name: 'Nearby words'}));
    for (const text of ['sepsis', 'heart fail*']) {
      await userEvent.clear(wordBox(people));
      await userEvent.type(wordBox(people), `${text}{Enter}`);
      expect(people.getByRole('alert')).toHaveTextContent(
        'Nearby words need a phrase of two words or more, without *.',
      );
    }
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    expect(people.queryByRole('listitem')).toBeNull();
  });

  it('the row of one word, of a wildcard and of a heading offers no nearby words', async () => {
    start(blocks(['People', [word('sepsis'), word('heart fail*'), HEART]]));
    const people = await findConcept('People');
    const rows = people.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(within(row).queryByRole('radio')).toBeNull();
  });

  it('a name cleared and a term half typed stay in their boxes while another term is saved', async () => {
    const api = start(blocks(['People', []], ['Test', []]));
    const people = await findConcept('People');
    await userEvent.type(wordBox(concept('Test')), 'half a te');
    await userEvent.type(wordBox(people), 'sepsis{Enter}');
    await userEvent.clear(nameBox(people));
    await saved(api, [
      {name: 'People', terms: [word('sepsis')]},
      {name: 'Test', terms: []},
    ]);
    expect(nameBox(people)).toHaveValue('');
    expect(wordBox(concept('Test'))).toHaveValue('half a te');
    await userEvent.tab();
    expect(nameBox(people)).toHaveValue('People');
    expect(api.puts).toHaveLength(1);
  });

  it('a space at the end of a name stays while it is typed', async () => {
    const api = start(blocks(['People', []]));
    const box = nameBox(await findConcept('People'));
    await userEvent.type(box, ' ');
    await afterDelay();
    expect(box).toHaveValue('People ');
    await userEvent.type(box, 'old');
    await saved(api, [{name: 'People old'}]);
  });

  it('a name too long stays in its box with the reason and is not saved', async () => {
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    const box = nameBox(people);
    await userEvent.clear(box);
    await userEvent.click(box);
    await userEvent.paste('a'.repeat(201));
    expect(people.getByRole('alert')).toHaveTextContent('Use 200 characters or fewer.');
    await userEvent.tab();
    expect(box).toHaveValue('a'.repeat(201));
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('a heading answered late goes into the strategy as it is by then', async () => {
    serveMesh();
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(MESH_HEADING, async () => {
        await gate;
        return HttpResponse.json({
          ok: true,
          data: {descriptor: 'D006333', heading: 'Heart Failure', synonyms: []},
        });
      }),
    );
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    await userEvent.type(wordBox(people), 'sepsis{Enter}');
    await userEvent.type(wordBox(people), 'half a wo');
    answer();
    await saved(api, [{terms: [word('sepsis'), HEART]}]);
    expect(wordBox(people)).toHaveFocus();
    expect(wordBox(people)).toHaveValue('half a wo');
  });

  it('a lookup started with the find button keeps the focus in the picker', async () => {
    const asked = serveMesh();
    start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure');
    await press('Find a MeSH heading', people);
    expect(await people.findByRole('button', {name: 'Heart Failure'})).toBeInTheDocument();
    expect(asked).toHaveLength(1);
    expect(meshBox(people)).toHaveFocus();
  });

  it('a heading lookup that fails leaves the focus in the picker', async () => {
    serveMesh();
    server.use(
      http.post(MESH_HEADING, () =>
        HttpResponse.json({ok: false, error: {code: 'EXTERNAL_SERVICE_ERROR', message: 'x'}}, {status: 502}),
      ),
    );
    start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    expect(await people.findByText(/MeSH did not answer/)).toBeInTheDocument();
    expect(meshBox(people)).toHaveFocus();
  });

  /** Holds the heading lookup until the returned function is called. */
  function holdHeading() {
    const asked: unknown[] = [];
    let answer = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(MESH_HEADING, async ({request}) => {
        asked.push(await request.json());
        await gate;
        return HttpResponse.json({ok: true, data: {descriptor: 'D006333', heading: 'Heart Failure', synonyms: []}});
      }),
    );
    return {asked, answer: () => answer()};
  }

  it('after Escape during a pick the controls wait, so no press is ignored', async () => {
    const searched = serveMesh();
    const {asked, answer} = holdHeading();
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    const find = () => people.getByRole('button', {name: 'Find a MeSH heading'});
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    await userEvent.keyboard('{Escape}');
    expect(people.queryByRole('button', {name: 'Heart Failure'})).toBeNull();
    expect(find()).toBeDisabled();
    expect(meshBox(people)).toHaveAttribute('readonly');
    answer();
    await waitFor(() => expect(find()).toBeEnabled());
    await userEvent.click(find());
    expect(await people.findByRole('button', {name: 'Heart Failure'})).toBeInTheDocument();
    expect(searched).toHaveLength(2);
    expect(asked).toHaveLength(1);
    // The abandoned answer added nothing.
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('a status line says that a lookup runs and what it found', async () => {
    serveMesh();
    const {answer} = holdHeading();
    start(blocks(['People', []]));
    const people = await findConcept('People');
    const status = people.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await waitFor(() => expect(status).toHaveTextContent('1 heading found.'));
    await userEvent.click(people.getByRole('button', {name: 'Heart Failure'}));
    expect(status).toHaveTextContent('Looking up in MeSH...');
    answer();
    await waitFor(() => expect(status).toHaveTextContent('Found Heart Failure.'));
    await userEvent.type(meshBox(people), 'x');
    expect(status).toBeEmptyDOMElement();
  });

  it('the MeSH box is described by its message, and invalid when the text is the reason', async () => {
    serveMesh([]);
    start(blocks(['People', []]));
    const people = await findConcept('People');
    const box = meshBox(people);
    expect(box).toHaveAttribute('aria-invalid', 'false');
    await userEvent.type(box, 'zzzz{Enter}');
    await people.findByRole('alert');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription('MeSH has no heading with this name.');
    await userEvent.type(box, 'z');
    expect(box).toHaveAttribute('aria-invalid', 'false');
    expect(box).not.toHaveAccessibleDescription();
    server.use(
      http.post(MESH_SEARCH, () =>
        HttpResponse.json({ok: false, error: {code: 'EXTERNAL_SERVICE_ERROR', message: 'x'}}, {status: 502}),
      ),
    );
    await userEvent.type(box, '{Enter}');
    await people.findByRole('alert');
    expect(box).toHaveAccessibleDescription(/MeSH did not answer/);
    // The text is not at fault.
    expect(box).toHaveAttribute('aria-invalid', 'false');
  });

  /** Two texts that begin alike: cut with an ellipsis, they would read the same. */
  const LONG = ['Ventricular Dysfunction, Left, with preserved ejection', 'Ventricular Dysfunction, Left, with reduced ejection'];
  /** The whole text stands beside a short button, and the button still says which it picks. */
  const beside = (text: string, name: string, short: string) => {
    const shown = screen.getByText(text);
    expect(shown.closest('button')).toBeNull();
    expect(shown).toHaveClass('wrap-anywhere');
    const button = screen.getByRole('button', {name});
    expect(button).toHaveTextContent(new RegExp(`^${short}$`));
    expect(shown.parentElement).toContainElement(button);
    return button;
  };

  it('long headings are read whole, each beside its button', async () => {
    serveMesh(LONG.map((heading, i) => ({descriptor: `D00000${i}`, heading})));
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'ventricular{Enter}');
    await people.findByRole('button', {name: `Add ${LONG[1]}`});
    beside(LONG[1], `Add ${LONG[1]}`, 'Add');
    await userEvent.click(beside(LONG[0], `Add ${LONG[0]}`, 'Add'));
    await saved(api, [{terms: [{kind: 'mesh', heading: LONG[0]}]}]);
  });

  it('long synonyms are read whole, and the focus moves on as one is added', async () => {
    serveMesh(undefined, LONG);
    const api = start(blocks(['People', []]));
    const people = await findConcept('People');
    await userEvent.type(meshBox(people), 'heart failure{Enter}');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    await people.findByText('Synonyms from MeSH');
    beside(LONG[1], `Add ${LONG[1]}`, 'Add');
    await userEvent.click(beside(LONG[0], `Add ${LONG[0]}`, 'Add'));
    await saved(api, [{terms: [HEART, word(LONG[0])]}]);
    expect(people.getByRole('button', {name: `Add ${LONG[1]}`})).toHaveFocus();
  });

  it('long keywords and unused concept names are read whole', async () => {
    const api = start(blocks(['People', []]), {
      concepts: [{element: 'outcomes', name: LONG[1], description: '', suggested: false}],
      keywords: [LONG[0]],
    });
    await findConcept('People');
    await userEvent.click(beside(LONG[0], `Add ${LONG[0]} to a concept`, 'Add'));
    await userEvent.click(screen.getByRole('menuitem', {name: 'People'}));
    await saved(api, [{terms: [word(LONG[0])]}]);
    await userEvent.click(beside(LONG[1], `Use ${LONG[1]}`, 'Use'));
    await saved(api, [{name: 'People'}, {element: 'outcomes'}]);
  });

  it('a short one stays a button with its own words', async () => {
    start(blocks(['People', []]), {concepts: PROPOSALS, keywords: ['sepsis']});
    await findConcept('People');
    expect(screen.getByRole('button', {name: 'Add sepsis to a concept'})).toHaveTextContent(/^sepsis$/);
    expect(screen.getByRole('button', {name: 'Use Outcomes'})).toHaveTextContent(/^Use Outcomes$/);
  });

  it('a long concept name wraps in the menu of a keyword, which is drawn outside the view', async () => {
    start(blocks([LONG[0], []]), {keywords: ['sepsis']});
    await findConcept(LONG[0]);
    await press('Add sepsis to a concept');
    expect(screen.getByRole('menu')).toHaveClass('wrap-anywhere');
  });

  const toasts = () => render(<Toaster />);
  afterEach(() => {
    toast.dismiss();
  });

  it('a removed concept with terms comes back to its place, on the draft as it is by then', async () => {
    toasts();
    const api = start(blocks(['People', [word('adults')]], ['Test', [word('troponin')]], ['Extra', []]));
    await findConcept('People');
    await press('Remove concept', concept('People'));
    expect(await screen.findByText('People removed')).toBeInTheDocument();
    await userEvent.type(wordBox(concept('Test')), 'sepsis{Enter}');
    await saved(api, [{name: 'Test'}, {name: 'Extra'}]);
    await press('Undo');
    await saved(api, [
      {id: 'c1', name: 'People', terms: [word('adults')]},
      {id: 'c2', terms: [word('troponin'), word('sepsis')]},
      {id: 'c3'},
    ]);
    expect(sent(api)).toHaveLength(3);
  });

  it('a concept without terms goes with no message', async () => {
    toasts();
    const api = start(blocks(['People', [word('adults')]], ['Extra', []]));
    await findConcept('People');
    await press('Remove concept', concept('Extra'));
    await saved(api, [{name: 'People'}]);
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  const ten = (terms: Term[] = []) =>
    blocks(...Array.from({length: 10}, (_, i): [string, Term[]] => [`C${i + 1}`, i === 0 ? terms : []]));

  it('at 10 concepts the add controls say why, and Undo waits for room', async () => {
    toasts();
    const api = start(ten([word('adults')]), {concepts: PROPOSALS});
    await findConcept('C1');
    const why = 'A strategy takes up to 10 concepts. Remove one to add another.';
    const addButton = screen.getByRole('button', {name: 'Add a concept'});
    expect(addButton).toBeDisabled();
    expect(addButton).toHaveAccessibleDescription(why);
    expect(screen.getByRole('button', {name: 'Use Population'})).toHaveAccessibleDescription(why);
    await press('Remove concept', concept('C1'));
    expect(screen.queryByText(why)).toBeNull();
    await press('Add a concept');
    await press('Undo');
    expect(screen.queryByRole('group', {name: 'C1'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Undo'})).toBeInTheDocument();
    await press('Remove concept', concept('C10'));
    await press('Undo');
    await waitFor(() => expect(sent(api)[0]).toMatchObject({name: 'C1'}), {timeout: 3000});
    expect(sent(api)).toHaveLength(10);
  });

  it('at 100 terms the add controls of the concept say why', async () => {
    const many = Array.from({length: 100}, (_, i) => word(`w${i}`));
    start(blocks(['People', many], ['Test', []]), {keywords: ['sepsis']});
    const people = await findConcept('People');
    const why = 'A concept takes up to 100 terms. Remove one to add another.';
    expect(people.getByText(why)).toBeInTheDocument();
    expect(wordBox(people)).toHaveAccessibleDescription(why);
    expect(meshBox(people)).toHaveAccessibleDescription(why);
    expect(concept('Test').queryByText(why)).toBeNull();
    await press('Add sepsis to a concept');
    const item = screen.getByRole('menuitem', {name: /People/});
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent(why);
  });
});
