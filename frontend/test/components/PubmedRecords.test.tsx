/** Ten records of the saved query, beside the strategy: when they are asked, what is shown, and of which query. */
import {onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, renderHook, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {usePubmedRecords} from '@/hooks/search/usePubmedRecords';
import type {BlocksStrategy, Concept, StrategyDocument} from '@/lib/search/strategyDocument';
import {
  blocksStrategy,
  checkRead,
  EARLIER_LOOK,
  recordsRead,
  refusal,
  renderSearch,
  sentence,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  termAction,
  word,
} from '@/test/helpers/searchHarness';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';

type Pubmed = ReturnType<typeof servePubmed>;

afterEach(() => onlineManager.setOnline(true));

const EARLIER = 'This result is about an earlier query.';
const NO_ANSWER = 'PubMed did not answer.';
const SLOW = {timeout: 3000};

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const best = () => screen.getByRole('button', {name: 'Best match'});
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
/** The section of the heading "Records". */
const list = () => within(screen.getByRole('region', {name: 'Records'}));
const said = () => list().getByRole('status');
const row = (title: string | RegExp) => list().getByRole('button', {name: title});
const wait = (ms = 100) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const down = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
const body = (query_text: string, order = 'best', page = 0) => ({query_text, order, page});
const random = () => screen.getByRole('button', {name: 'Random 10'});
const another = () => screen.getByRole('button', {name: 'Another 10'});

/** The strategy routes of the test. */
let strategyServer: ReturnType<typeof serveStrategy>;

function start(
  setUp?: (pubmed: Pubmed) => void,
  canReview = true,
  options?: Parameters<typeof renderSearch>[1],
  strategy?: StrategyDocument,
) {
  serveSearches(() => [], canReview);
  strategyServer = serveStrategy(strategyRead(strategy), {canReview});
  const pubmed = servePubmed();
  pubmed.answer = () => checkRead({count: 1234});
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH, options);
  return pubmed;
}

const pressBest = async () => userEvent.click(await screen.findByRole('button', {name: 'Best match'}));

/** Best match pressed, and the first ten on screen. */
async function shown(setUp?: (pubmed: Pubmed) => void, options?: Parameters<typeof renderSearch>[1]) {
  const pubmed = start(setUp, true, options);
  await pressBest();
  await list().findByText('Record 1');
  return pubmed;
}

describe('the records of a strategy', () => {
  it('nothing is asked for before Best match is pressed', async () => {
    const pubmed = start();
    await screen.findByText(sentence(/^1,234 records on/));
    await wait();
    expect(pubmed.records).toEqual([]);
    expect(best()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('group', {name: 'Which records'})).toContainElement(best());
    await press('Best match');
    expect(best()).toHaveAttribute('aria-pressed', 'true');
    expect(await list().findByText('Records 1 to 10 of 1,234')).toBeInTheDocument();
    expect(list().getAllByRole('listitem')).toHaveLength(10);
    expect(pubmed.records).toEqual([body('asthma')]);
  });

  it('an abstract opens on press, two at once, with its MeSH headings', async () => {
    await shown();
    const [first, second] = [row(/^Record 1\b/), row(/^Record 2\b/)];
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(list().queryByText('Abstract 1')).toBeNull();
    await userEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(list().getByText('Abstract 1')).toBeVisible();
    expect(list().getByText('Heading 1')).toHaveTextContent('MeSH Heading 1');
    expect(document.getElementById(first.getAttribute('aria-controls')!)).toContainElement(list().getByText('Abstract 1'));
    await userEvent.click(second);
    expect(list().getByText('Abstract 2')).toBeVisible();
    expect(first).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(list().queryByText('Abstract 1')).toBeNull();
  });

  it('a sign before the title says it opens, and is no part of its name', async () => {
    await shown((p) => {
      const read = recordsRead({n: 1});
      p.recordsAnswer = () => ({...read, records: [{...read.records[0], journal: 'A journal', year: 2024}]});
    });
    const title = row('Record 1 A journal · 2024');
    const sign = title.querySelector('svg')!;
    expect(sign).toHaveAttribute('aria-hidden', 'true');
    expect(sign.compareDocumentPosition(list().getByText('Record 1'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('only what changed in the line is read, never the range before it again', async () => {
    const pubmed = await shown();
    const heard: string[] = [];
    // What a reader hears of a status that is not atomic: each node put in, and each text rewritten.
    const reader = new MutationObserver((changes) => {
      for (const {type, target, addedNodes} of changes) {
        for (const node of type === 'characterData' ? [target] : addedNodes) heard.push(node.textContent ?? '');
      }
    });
    expect(said()).toHaveAttribute('aria-atomic', 'false');
    reader.observe(said(), {childList: true, characterData: true, subtree: true});
    const answer = pubmed.hold('records');
    await press('Another 10');
    await within(said()).findByText('Checking PubMed');
    expect(within(said()).getByText('Records 1 to 10 of 1,234')).toBeInTheDocument();
    expect(heard).toEqual(['Checking PubMed']);
    answer();
    await within(said()).findByText('Records 11 to 20 of 1,234');
    expect(heard).toEqual(['Checking PubMed', 'Records 11 to 20 of 1,234']);
    reader.disconnect();
  });

  it('a list of the same range but another query is read as new', async () => {
    await shown();
    const before = within(said()).getByText('Records 1 to 10 of 1,234');
    await userEvent.type(box(), ' more');
    await within(said()).findByText(EARLIER);
    expect(before).toBeInTheDocument();
    await waitFor(() => expect(within(said()).queryByText(EARLIER)).toBeNull(), SLOW);
    expect(within(said()).getByText('Records 1 to 10 of 1,234')).not.toBe(before);
  });

  it('what a record does not have is left out', async () => {
    const bare = {journal: null, abstract: null, mesh: [], doi: null};
    await shown((p) => {
      const read = recordsRead({n: 2});
      p.recordsAnswer = () => ({...read, records: [{...read.records[0], ...bare}, {...read.records[1], year: null}]});
    });
    expect(row(/^Record 1\b/)).toHaveTextContent(/^Record 1 2024$/);
    expect(row(/^Record 2\b/)).toHaveTextContent(/^Record 2 Heart$/);
    await userEvent.click(row(/^Record 1\b/));
    expect(list().getByText('No abstract available')).toBeInTheDocument();
    expect(list().queryByText('MeSH')).toBeNull();
    expect(list().getAllByRole('link')).toHaveLength(1);
  });

  it('links open PubMed and the DOI in a new tab', async () => {
    await shown();
    await userEvent.click(row(/^Record 1\b/));
    const links = [
      ['Open in PubMed', 'https://pubmed.ncbi.nlm.nih.gov/30000001/'],
      ['DOI 10.1000/r1', 'https://doi.org/10.1000/r1'],
    ];
    for (const [name, href] of links) {
      const link = list().getByRole('link', {name});
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('the labels of an abstract are headings under Records', async () => {
    const read = recordsRead({n: 1});
    const abstract = 'BACKGROUND: Why.\n\nMETHODS: How.';
    await shown((p) => (p.recordsAnswer = () => ({...read, records: [{...read.records[0], abstract}]})));
    await userEvent.click(row(/^Record 1\b/));
    expect(list().getByRole('heading', {name: 'Records', level: 3})).toBeInTheDocument();
    expect(list().getAllByRole('heading', {level: 4}).map((one) => one.textContent)).toEqual(['BACKGROUND', 'METHODS']);
  });

  it('says how many cannot be shown', async () => {
    await shown((p) => (p.recordsAnswer = () => recordsRead({n: 8, not_shown: 2})));
    expect(said()).toHaveTextContent('2 of these records cannot be shown here: a book, or a record without details.');
  });

  it('a query with no records says so and asks nothing', async () => {
    const pubmed = start((p) => (p.answer = () => checkRead({count: 0})));
    expect(await screen.findByText('No records.')).toBeInTheDocument();
    expect(said()).toHaveTextContent('No records.');
    expect(screen.queryByRole('button', {name: 'Best match'})).toBeNull();
    await wait();
    expect(pubmed.records).toEqual([]);
  });
});

describe('the words of the concepts', () => {
  const concept = (id: string, name: string, element: Concept['element'], ...terms: string[]): Concept => ({
    id,
    name,
    element,
    terms: terms.map(word),
  });
  const strategyOf = (...concepts: Concept[]): BlocksStrategy => ({...(blocksStrategy() as BlocksStrategy), concepts});
  const HEART = concept('p', 'Adults', 'population', 'heart failure', 'cardiac');
  const TROPONIN = concept('i', 'Marker', 'index_models', 'troponin');
  const TWO = strategyOf(HEART, TROPONIN);

  /** One record of that title and abstract, for that strategy. */
  async function open(title: string, abstract: string | null = null, strategy: StrategyDocument = TWO) {
    const read = recordsRead({n: 1});
    const recordsAnswer = () => ({...read, records: [{...read.records[0], title, abstract, mesh: ['Troponin']}]});
    const pubmed = start((p) => (p.recordsAnswer = recordsAnswer), true, undefined, strategy);
    await pressBest();
    await waitFor(() => expect(titleButton()).toBeInTheDocument());
    return pubmed;
  }
  const region = () => screen.getByRole('region', {name: 'Records'});
  const titleButton = () => region().querySelector<HTMLElement>('li > button[aria-expanded]')!;
  const abstractOf = () => document.getElementById(titleButton().getAttribute('aria-controls')!)!;
  const marksIn = (node: HTMLElement) => [...node.querySelectorAll<HTMLElement>('mark')];
  /** Each mark as `text`, or `text^n` with the number drawn after it. */
  const drawnIn = (node: HTMLElement) =>
    marksIn(node).map((mark) => {
      expect(mark.classList.contains('concept-number')).toBe(mark.hasAttribute('data-n'));
      return mark.textContent + (mark.dataset.n ? `^${mark.dataset.n}` : '');
    });
  const key = () => list().queryByRole('list', {name: 'Concepts'});

  // Else the page saves what is left as it goes, and the next test's server gets it.
  afterEach(() => act(() => clearAllStrategyDrafts()));

  it('the words of a concept are marked in the title and the abstract', async () => {
    await open('Troponin in heart failure', 'TROPONIN: Of cardiac cells.\n\nMETHODS: By troponin.');
    const [first, second] = marksIn(titleButton());
    expect(first).toHaveTextContent('Troponin');
    expect(first).toHaveClass('bg-pico-index-soft', 'border-b-2', 'border-pico-index');
    expect(second).toHaveTextContent('heart failure');
    expect(second).toHaveClass('bg-pico-population-soft', 'border-b-2', 'border-pico-population');
    await userEvent.click(titleButton());
    expect(drawnIn(abstractOf())).toEqual(['cardiac^1', 'troponin^2']);
    expect(marksIn(abstractOf())[0]).toHaveClass('bg-pico-population-soft', 'border-b-2', 'border-pico-population');
    expect(list().getByRole('heading', {name: 'TROPONIN'}).querySelector('mark')).toBeNull();
  });

  it('the number stands at the first mark only', async () => {
    const others = ['index_models', 'comparator_models', 'outcomes'] as const;
    const strategy = strategyOf(
      HEART,
      ...others.map((element) => concept(element, element, element, element === 'index_models' ? 'troponin' : 'none')),
      concept('x', 'Extra', null, 'trial'),
    );
    await open(
      'Cardiac troponin and heart failure: a trial of a trial',
      'BACKGROUND: Heart failure, a trial.\n\nMETHODS: Cardiac troponin in a trial.',
      strategy,
    );
    expect(drawnIn(titleButton())).toEqual(['Cardiac^1', 'troponin^2', 'heart failure', 'trial^5', 'trial']);
    for (const mark of marksIn(titleButton())) expect(mark).toHaveClass('border-b-2');
    const [cardiac, , failure, trial, again] = marksIn(titleButton());
    expect([cardiac, failure].map((mark) => mark.classList.contains('bg-pico-population-soft'))).toEqual([true, true]);
    for (const mark of [trial, again]) expect(mark).toHaveClass('bg-muted', 'border-muted-foreground');
    // The abstract starts again, all its sections together.
    await userEvent.click(titleButton());
    expect(drawnIn(abstractOf())).toEqual(['Heart failure^1', 'trial^5', 'Cardiac', 'troponin^2', 'trial']);
  });

  it('the title button is named by the title', async () => {
    await open('Troponin in heart failure');
    expect(titleButton()).toHaveAccessibleName('Troponin in heart failure Heart · 2024');
    expect(titleButton()).toHaveTextContent(/^Troponin in heart failure Heart · 2024$/);
    expect(marksIn(titleButton())).toHaveLength(2);
    expect(screen.queryByRole('mark')).toBeNull();
  });

  it('a title with no word of the search is plain and says nothing', async () => {
    await open('Asthma in children', 'Of asthma.');
    await userEvent.click(titleButton());
    expect(marksIn(region())).toEqual([]);
    expect(titleButton()).toHaveAccessibleName('Asthma in children Heart · 2024');
    expect(titleButton()).not.toHaveAccessibleDescription();
  });

  it('a pasted query marks nothing and has no key', async () => {
    await open('Asthma in children', 'Of asthma.', strategyRead().document);
    await userEvent.click(titleButton());
    expect(marksIn(region())).toEqual([]);
    expect(key()).toBeNull();
  });

  it('the key names the concepts that have terms', async () => {
    const strategy = strategyOf(HEART, concept('c', 'Empty', 'comparator_models'), TROPONIN);
    const pubmed = await open('Troponin', null, strategy);
    const items = within(key()!).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['1Adults', '3Marker']);
    expect(items[1].querySelector('[aria-hidden="true"]')).toHaveClass('bg-pico-index-soft', 'text-pico-index');
    // Not in the list that dims.
    const answer = pubmed.hold('records');
    await press('Another 10');
    expect(titleButton().closest(EARLIER_LOOK)).not.toBeNull();
    expect(key()!.closest(EARLIER_LOOK)).toBeNull();
    answer();
  });

  it('a mark in a list that dims keeps the text colour, its fill and its underline', async () => {
    const pubmed = await open('Troponin');
    const answer = pubmed.hold('records');
    await press('Another 10');
    const [mark] = marksIn(titleButton());
    expect(mark.closest(EARLIER_LOOK)).not.toBeNull();
    // Important, or the muted colour that the list gives to all in it wins.
    expect(mark).toHaveClass('text-foreground!', 'bg-pico-index-soft', 'border-b-2', 'border-pico-index');
    answer();
  });

  it('no records, no key', async () => {
    start((p) => (p.recordsAnswer = () => recordsRead({count: 0, n: 0})), true, undefined, TWO);
    await screen.findByRole('button', {name: 'Best match'});
    expect(key()).toBeNull();
    await pressBest();
    expect(await list().findByText('No records.')).toBeInTheDocument();
    expect(key()).toBeNull();
  });

  it('an edit that is not saved leaves the marks and the key of the saved strategy', async () => {
    await open('Troponin in heart failure');
    const save = strategyServer.hold();
    await userEvent.click(screen.getByRole('button', {name: /^Concept 2 Marker/}));
    await termAction('troponin', 'Remove');
    expect(drawnIn(titleButton())).toEqual(['Troponin^2', 'heart failure^1']);
    expect(key()).toHaveTextContent('1Adults2Marker');
    save();
    await waitFor(() => expect(key()).toHaveTextContent(/^1Adults$/), SLOW);
    expect(drawnIn(titleButton())).toEqual(['heart failure^1']);
  });

  it('a title with markup is shown as text', async () => {
    await open('A <img src=x> troponin title');
    expect(titleButton()).toHaveTextContent('A <img src=x> troponin title');
    expect(drawnIn(titleButton())).toEqual(['troponin^2']);
    expect(region().querySelector('img')).toBeNull();
  });
});

describe('of which query', () => {
  /** The records of any query but the first are titled by it: "asthma more 1" and so on. */
  const byQuery = (p: Pubmed) =>
    (p.recordsAnswer = ({query_text, page}) => {
      const read = recordsRead({page});
      if (query_text === 'asthma') return read;
      return {...read, records: read.records.map((one, n) => ({...one, title: `${query_text} ${n + 1}`}))};
    });
  const edit = () => userEvent.type(box(), ' more');
  const isDimmed = (title: string) => expect(list().getByText(title).closest(EARLIER_LOOK)).not.toBeNull();

  /** The old ten, dimmed under the sentence, and Best match off with it as the reason. */
  async function isEarlier(pubmed: Pubmed) {
    isDimmed('Record 1');
    expect(said()).toHaveTextContent(EARLIER);
    expect(best()).toHaveAttribute('aria-disabled', 'true');
    expect(best()).toHaveAccessibleDescription(EARLIER);
    const asked = pubmed.records.length;
    await press('Best match');
    await wait();
    expect(pubmed.records).toHaveLength(asked);
  }

  async function isPresent(title: string) {
    expect((await list().findByText(title, {}, SLOW)).closest(EARLIER_LOOK)).toBeNull();
    expect(list().queryByText('Record 1')).toBeNull();
    expect(screen.queryByText(EARLIER)).toBeNull();
    expect(best()).not.toHaveAttribute('aria-disabled', 'true');
  }

  it('after an edit the list is dimmed and said to be of an earlier query', async () => {
    const pubmed = await shown(byQuery);
    const check = pubmed.hold('check');
    await edit();
    await isEarlier(pubmed);
    check();
    await isPresent('asthma more 1');
    expect(pubmed.records).toEqual([body('asthma'), body('asthma more')]);
  });

  it('the check of a new query fails', async () => {
    const pubmed = await shown(byQuery);
    pubmed.answer = down;
    await edit();
    await screen.findByText('Not checked: PubMed did not answer', {}, SLOW);
    await isEarlier(pubmed);
    expect(screen.getAllByRole('button', {name: 'Check again'})).toHaveLength(1);
    expect(pubmed.records).toHaveLength(1);
    pubmed.answer = () => checkRead({count: 1234});
    await press('Check again');
    await isPresent('asthma more 1');
  });

  it('a new query with no records shows no old list', async () => {
    const pubmed = await shown(byQuery);
    pubmed.answer = () => checkRead({count: 0});
    await edit();
    expect(await screen.findByText('No records.', {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByText('Record 1')).toBeNull();
    expect(screen.queryByText(EARLIER)).toBeNull();
    await wait();
    expect(pubmed.records).toHaveLength(1);
  });

  it('the records of a new query are on their way', async () => {
    const pubmed = await shown(byQuery);
    const records = pubmed.hold('records');
    await edit();
    await waitFor(() => expect(pubmed.records).toHaveLength(2), SLOW);
    expect(said()).toHaveTextContent('Checking PubMed');
    await isEarlier(pubmed);
    records();
    await isPresent('asthma more 1');
  });

  it('the records of a new query fail', async () => {
    const pubmed = await shown(byQuery);
    pubmed.recordsAnswer = down;
    await edit();
    await list().findByText(NO_ANSWER, {}, SLOW);
    await isEarlier(pubmed);
    byQuery(pubmed);
    await press('Check again');
    await isPresent('asthma more 1');
    expect(pubmed.records.slice(1)).toEqual([body('asthma more'), body('asthma more')]);
  });

  it('a new list takes the place of the one that holds the focus: the section takes it', async () => {
    const pubmed = await shown(byQuery);
    const records = pubmed.hold('records');
    await edit();
    await waitFor(() => expect(pubmed.records).toHaveLength(2), SLOW);
    act(() => row(/^Record 2\b/).focus());
    records();
    await isPresent('asthma more 1');
    expect(screen.getByRole('region', {name: 'Records'})).toHaveFocus();
  });

  it('a new query with no records takes the buttons away: the section takes the focus', async () => {
    const pubmed = await shown(byQuery);
    pubmed.answer = () => checkRead({count: 0});
    const check = pubmed.hold('check');
    await edit();
    act(() => best().focus());
    check();
    await screen.findByText('No records.', {}, SLOW);
    expect(screen.getByRole('region', {name: 'Records'})).toHaveFocus();
  });

  it.each([
    ['the person left the list: the focus stays in no place', () => act(() => row(/^Record 2\b/).blur()), false],
    // The window lost the focus: the row is still the active element.
    ['another window is in front: the section has the focus on return', () => fireEvent.blur(row(/^Record 2\b/)), true],
  ])('a new list arrives and %s', async (_, leave, taken) => {
    const pubmed = await shown();
    const records = pubmed.hold('records');
    await press('Another 10');
    act(() => row(/^Record 2\b/).focus());
    leave();
    records();
    await list().findByText('Record 11');
    expect(taken ? screen.getByRole('region', {name: 'Records'}) : document.body).toHaveFocus();
  });

  it('a late page of an earlier query never shows', async () => {
    const pubmed = start(byQuery);
    const late = pubmed.hold('records');
    await pressBest();
    await waitFor(() => expect(pubmed.records).toHaveLength(1));
    // Only the first answer stays held.
    pubmed.hold('records')();
    await edit();
    await isPresent('asthma more 1');
    late();
    await wait();
    await isPresent('asthma more 1');
  });
});

describe('records that do not come', () => {
  it('PubMed that does not answer says so, with Check again', async () => {
    const pubmed = start((p) => (p.recordsAnswer = down));
    await screen.findByRole('button', {name: 'Best match'});
    const status = said();
    expect(status).toBeEmptyDOMElement();
    await press('Best match');
    expect(await within(status).findByText(NO_ANSWER)).toBeInTheDocument();
    expect(said()).toBe(status);
    pubmed.recordsAnswer = () => recordsRead();
    await press('Check again');
    expect(screen.getByRole('complementary')).toContainElement(document.activeElement as HTMLElement);
    expect(await list().findByText('Record 1')).toBeInTheDocument();
    expect(pubmed.records).toEqual([body('asthma'), body('asthma')]);
  });

  it.each([
    ['a change of order', 'Random 10', body('asthma', 'random')],
    ['Another 10', 'Another 10', body('asthma', 'best', 1)],
  ])('offline, %s is tried once and says that PubMed did not answer', async (_, name, asked) => {
    const pubmed = await shown();
    act(() => onlineManager.setOnline(false));
    pubmed.recordsAnswer = () => HttpResponse.error();
    await press(name);
    expect(await within(said()).findByText(NO_ANSWER)).toBeInTheDocument();
    expect(list().getByText('Record 1').closest(EARLIER_LOOK)).not.toBeNull();
    // Off, so no page is passed over.
    await press('Another 10');
    await press('Check again');
    await waitFor(() => expect(pubmed.records).toHaveLength(3));
    expect(await within(said()).findByText(NO_ANSWER)).toBeInTheDocument();
    expect(pubmed.records.slice(1)).toEqual([asked, asked]);
  });

  it('hidden, the view asks for no records, and asks once on return', async () => {
    const pubmed = await shown();
    await userEvent.type(box(), ' more');
    await press('Document view');
    await screen.findByLabelText('Title');
    await waitFor(() => expect(pubmed.checks).toEqual(['asthma', 'asthma more']), SLOW);
    // The check has been answered once the sentence stands over the list alone, and no longer beside the total.
    await waitFor(() => expect(screen.getAllByText(EARLIER)).toHaveLength(1));
    await wait(200);
    expect(pubmed.records).toHaveLength(1);
    await press('Strategy view');
    await waitFor(() => expect(pubmed.records).toHaveLength(2));
    await wait(200);
    expect(pubmed.records.slice(1)).toEqual([body('asthma more')]);
  });

  it.each([
    ['404 without the envelope', () => HttpResponse.json({detail: 'Not Found'}, {status: 404})],
    ['405', () => HttpResponse.json({detail: 'Method Not Allowed'}, {status: 405})],
    ['503 without a contact address', () => refusal(503, 'NCBI_EMAIL_NOT_CONFIGURED')],
  ])('an older server says it is not available: %s', async (_, answer) => {
    start((p) => (p.recordsAnswer = answer));
    await pressBest();
    expect(await list().findByText('Searching is not available now. Nothing was saved.')).toBeInTheDocument();
    expect(screen.getByText(sentence(/^1,234 records on/))).toBeInTheDocument();
  });

  it('too many lists in a minute', async () => {
    start((p) => (p.recordsAnswer = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    await pressBest();
    expect(await list().findByText('Too many requests. Try again in a minute.')).toBeInTheDocument();
  });

  it('a viewer has no records and asks for none', async () => {
    const pubmed = start(undefined, false);
    await screen.findByText(/You can read the strategy/);
    await wait();
    expect(screen.queryByRole('button', {name: 'Best match'})).toBeNull();
    expect(screen.queryByRole('heading', {name: 'Records'})).toBeNull();
    expect(pubmed.records).toEqual([]);
  });

  it('the list has no checkbox and no import', async () => {
    await shown();
    await userEvent.click(row(/^Record 1\b/));
    expect(list().queryByRole('checkbox')).toBeNull();
    expect(list().queryByRole('button', {name: /import/i})).toBeNull();
  });
});

describe('random, and the next ten', () => {
  const EXPECTED = 'Most records in a broad search are not relevant. That is expected.';
  const END = 'Those are all the records.';
  const TOO_LARGE =
    'PubMed lists only the first 9,999 records of a search, so ten cannot be drawn at random from 10,400. Use Best match, or narrow the search.';
  const dimmed = (title: string) => list().getByText(title).closest(EARLIER_LOOK) !== null;
  /** A list titled by its order: "best 1", "random 11" and so on. */
  const byOrder = (p: Pubmed) =>
    (p.recordsAnswer = ({order, page}) => {
      const read = recordsRead({page});
      return {...read, records: read.records.map((one, n) => ({...one, title: `${order} ${page * 10 + n + 1}`}))};
    });

  it('Random 10 asks for a random page and says most are not relevant', async () => {
    const pubmed = start();
    await screen.findByRole('button', {name: 'Random 10'});
    expect(screen.queryByText(EXPECTED)).toBeNull();
    await press('Random 10');
    expect(await list().findByText('Random records 1 to 10 of 1,234')).toBeInTheDocument();
    expect(pubmed.records).toEqual([body('asthma', 'random')]);
    expect(random()).toHaveAttribute('aria-pressed', 'true');
    expect(best()).toHaveAttribute('aria-pressed', 'false');
    expect(list().getByText(EXPECTED)).toBeInTheDocument();
    expect(said()).not.toHaveTextContent(EXPECTED);
    await press('Best match');
    expect(await list().findByText('Records 1 to 10 of 1,234')).toBeInTheDocument();
    expect(list().queryByText(EXPECTED)).toBeNull();
  });

  it('Best match is a button that is pressed, and an arrow key asks nothing', async () => {
    const pubmed = start();
    await screen.findByRole('button', {name: 'Random 10'});
    act(() => best().focus());
    await userEvent.keyboard('{ArrowRight}{ArrowLeft}');
    await wait();
    expect(best()).toHaveFocus();
    expect(pubmed.records).toEqual([]);
    await userEvent.tab();
    expect(random()).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(pubmed.records).toEqual([body('asthma', 'random')]));
  });

  it('Another 10 asks for the next page of the same order', async () => {
    const pubmed = start();
    await screen.findByRole('button', {name: 'Random 10'});
    expect(screen.queryByRole('button', {name: 'Another 10'})).toBeNull();
    await press('Random 10');
    await userEvent.click(await list().findByRole('button', {name: /^Record 1\b/}));
    expect(list().getByText('Abstract 1')).toBeVisible();
    await press('Another 10');
    expect(await list().findByText('Random records 11 to 20 of 1,234')).toBeInTheDocument();
    expect(pubmed.records).toEqual([body('asthma', 'random'), body('asthma', 'random', 1)]);
    expect(list().queryByText('Record 1')).toBeNull();
    expect(another()).toHaveFocus();
    expect(another()).not.toHaveAttribute('aria-disabled', 'true');
    for (const one of list().getAllByRole('button', {name: /^Record/})) {
      expect(one).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it('Another 10 on its way dims the ten before it', async () => {
    const pubmed = await shown();
    const answer = pubmed.hold('records');
    await press('Another 10');
    expect(said()).toHaveTextContent('Checking PubMed');
    expect(dimmed('Record 1')).toBe(true);
    expect(another()).toHaveAttribute('aria-disabled', 'true');
    expect(another()).toHaveAccessibleDescription('Checking PubMed');
    expect(another()).toHaveFocus();
    expect(screen.queryByText(EARLIER)).toBeNull();
    await press('Another 10');
    await wait();
    expect(pubmed.records).toHaveLength(2);
    answer();
    expect(await list().findByText('Records 11 to 20 of 1,234')).toBeInTheDocument();
    expect(dimmed('Record 11')).toBe(false);
  });

  it('a change of order on its way dims the last list', async () => {
    const pubmed = start(byOrder);
    await pressBest();
    await list().findByText('best 1');
    const answer = pubmed.hold('records');
    await press('Random 10');
    expect(said()).toHaveTextContent('Checking PubMed');
    expect(dimmed('best 1')).toBe(true);
    expect(another()).toHaveAttribute('aria-disabled', 'true');
    await press('Another 10');
    await wait();
    expect(pubmed.records).toHaveLength(2);
    expect(screen.queryByText(EARLIER)).toBeNull();
    // The list is still the one of Best match.
    expect(list().queryByText(EXPECTED)).toBeNull();
    answer();
    expect(await list().findByText('random 1')).toBeInTheDocument();
    expect(dimmed('random 1')).toBe(false);
  });

  it.each([
    ['Best match', 'Random 10', 'Records 1 to 10 of 1,234'],
    ['Random 10', 'Best match', 'Random records 1 to 10 of 1,234'],
  ])('the list of %s still says which it is while %s is asked, and when that fails', async (first, second, range) => {
    const pubmed = start(byOrder);
    await screen.findByRole('button', {name: first});
    await press(first);
    await within(said()).findByText(range);
    const answer = pubmed.hold('records');
    pubmed.recordsAnswer = down;
    await press(second);
    expect(within(said()).getByText('Checking PubMed')).toBeInTheDocument();
    expect(within(said()).getByText(range)).toBeInTheDocument();
    answer();
    expect(await within(said()).findByText(NO_ANSWER)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: second})).toHaveAttribute('aria-pressed', 'true');
    expect(within(said()).getByText(range)).toBeInTheDocument();
    expect(another()).toHaveAccessibleDescription(NO_ANSWER);
  });

  it.each([
    ['a change of order', () => press('Random 10'), body('asthma', 'random')],
    ['a press on the same order', () => press('Best match'), body('asthma')],
    ['a new query', () => userEvent.type(box(), ' more'), body('asthma more')],
  ])('%s starts at page 0', async (_, act_, asked) => {
    const pubmed = await shown();
    await press('Another 10');
    await list().findByText('Record 11');
    await act_();
    expect(await list().findByText('Record 1', {}, SLOW)).toBeInTheDocument();
    expect(pubmed.records.slice(2)).toEqual([asked]);
  });

  it('a page seen before is not asked for again', async () => {
    const pubmed = await shown(undefined, {queries: {gcTime: Infinity}});
    await press('Another 10');
    await list().findByText('Record 11');
    await press('Best match');
    expect(await list().findByText('Record 1')).toBeInTheDocument();
    await wait();
    expect(pubmed.records).toEqual([body('asthma'), body('asthma', 'best', 1)]);
  });

  it('after the last record Another 10 is off and says so', async () => {
    const pubmed = await shown((p) => {
      p.answer = () => checkRead({count: 25});
      p.recordsAnswer = ({page}) => recordsRead({count: 25, page, n: page === 2 ? 5 : 10});
    });
    await press('Another 10');
    await list().findByText('Record 11');
    expect(screen.queryByText(END)).toBeNull();
    await press('Another 10');
    expect(await list().findByText('Records 21 to 25 of 25')).toBeInTheDocument();
    expect(another()).toHaveAttribute('aria-disabled', 'true');
    expect(another()).toHaveAccessibleDescription(END);
    expect(said()).toHaveTextContent(END);
    await press('Another 10');
    await wait();
    expect(pubmed.records).toHaveLength(3);
  });

  it('a page past the end, when PubMed has fewer records than before, names no range', async () => {
    await shown((p) => {
      p.recordsAnswer = ({page}) => (page === 0 ? recordsRead({count: 12}) : recordsRead({count: 8, page, n: 0}));
    });
    await press('Another 10');
    expect(await within(said()).findByText(END)).toBeInTheDocument();
    expect(said()).toHaveTextContent(new RegExp(`^${END}$`));
    expect(another()).toHaveAttribute('aria-disabled', 'true');
  });

  it('page 99 is the last the hook asks for', async () => {
    const pubmed = servePubmed();
    const client = new QueryClient();
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    // Hidden until page 99, so that the pages before it are not asked for.
    const {result, rerender} = renderHook(({visible}) => usePubmedRecords('p1', 'asthma', visible, false), {
      wrapper,
      initialProps: {visible: false},
    });
    act(() => result.current.show('best'));
    for (let page = 1; page <= 99; page += 1) act(() => result.current.another());
    rerender({visible: true});
    await waitFor(() => expect(result.current.shown?.page).toBe(99));
    act(() => result.current.another());
    await wait();
    expect(result.current.page).toBe(99);
    expect(pubmed.records).toEqual([body('asthma', 'best', 99)]);
  });

  it.each([
    [9999, 1],
    [10000, 0],
  ])('of %i records Random 10 asks %i times', async (count, times) => {
    const pubmed = start((p) => (p.answer = () => checkRead({count})));
    await userEvent.click(await screen.findByRole('button', {name: 'Random 10'}));
    await wait();
    expect(pubmed.records).toHaveLength(times);
  });

  it('Random above 9,999 says why and asks nothing', async () => {
    const pubmed = start((p) => (p.answer = () => checkRead({count: 10400})));
    await screen.findByRole('button', {name: 'Random 10'});
    await press('Random 10');
    expect(said()).toHaveTextContent(TOO_LARGE);
    await wait();
    expect(pubmed.records).toEqual([]);
    expect(list().queryByRole('list')).toBeNull();
    expect(list().queryByRole('button', {name: 'Check again'})).toBeNull();
    await press('Best match');
    expect(await list().findByText('Record 1')).toBeInTheDocument();
    expect(screen.queryByText(TOO_LARGE)).toBeNull();
    // The list of Best match does not stay under a random order that has none.
    await press('Random 10');
    expect(said()).toHaveTextContent(TOO_LARGE);
    expect(list().queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Another 10'})).toBeNull();
    expect(pubmed.records).toEqual([body('asthma')]);
  });

  it('a refusal of the server says the same', async () => {
    const error = {code: 'RANDOM_TOO_LARGE', message: 'The server sentence', details: {count: 10400, limit: 9999}};
    const pubmed = await shown((p) => {
      p.recordsAnswer = ({order}) =>
        order === 'random' ? HttpResponse.json({ok: false, error}, {status: 422}) : recordsRead();
    });
    await press('Random 10');
    expect(await within(said()).findByText(TOO_LARGE)).toBeInTheDocument();
    expect(list().queryByRole('list')).toBeNull();
    expect(list().queryByRole('button', {name: 'Check again'})).toBeNull();
    expect(best()).not.toHaveAttribute('aria-disabled', 'true');
    await press('Best match');
    expect(await list().findByText('Record 1')).toBeInTheDocument();
    expect(pubmed.records).toEqual([body('asthma'), body('asthma', 'random'), body('asthma')]);
  });

  it('Another 10 that the server refuses gives the focus to Best match', async () => {
    const error = {code: 'RANDOM_TOO_LARGE', message: 'The server sentence', details: {count: 10400, limit: 9999}};
    const pubmed = start();
    await userEvent.click(await screen.findByRole('button', {name: 'Random 10'}));
    await list().findByText('Record 1');
    pubmed.recordsAnswer = () => HttpResponse.json({ok: false, error}, {status: 422});
    await press('Another 10');
    expect(await within(said()).findByText(TOO_LARGE)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Another 10'})).toBeNull();
    expect(best()).toHaveFocus();
  });

  it('a failed Another 10 leaves the ten before it', async () => {
    const pubmed = await shown();
    pubmed.recordsAnswer = down;
    await press('Another 10');
    expect(await within(said()).findByText(NO_ANSWER)).toBeInTheDocument();
    expect(dimmed('Record 1')).toBe(true);
    expect(another()).toHaveAttribute('aria-disabled', 'true');
    expect(another()).toHaveAccessibleDescription(NO_ANSWER);
    await press('Another 10');
    await wait();
    expect(pubmed.records).toHaveLength(2);
    pubmed.recordsAnswer = ({page}) => recordsRead({page});
    await press('Check again');
    expect(await list().findByText('Records 11 to 20 of 1,234')).toBeInTheDocument();
    expect(dimmed('Record 11')).toBe(false);
    expect(pubmed.records.slice(1)).toEqual([body('asthma', 'best', 1), body('asthma', 'best', 1)]);
  });

  it('after an edit all three buttons are off, for the same reason', async () => {
    const pubmed = await shown();
    const check = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    for (const button of [best(), random(), another()]) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(EARLIER);
      await userEvent.click(button);
    }
    await wait();
    expect(pubmed.records).toHaveLength(1);
    check();
  });
});
