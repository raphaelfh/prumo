/** The words of the strategy's concepts in its records: the marks, their numbers and the key. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {BlocksStrategy, Concept, StrategyDocument} from '@/lib/search/strategyDocument';
import {
  blocksStrategy,
  checkRead,
  EARLIER_LOOK,
  recordsRead,
  renderSearch,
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

const SLOW = {timeout: 3000};

const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const pressBest = async () => userEvent.click(await screen.findByRole('button', {name: 'Best match'}));
/** The section of the heading "Records". */
const list = () => within(screen.getByRole('region', {name: 'Look at some records'}));

/** The strategy routes of the test. */
let strategyServer: ReturnType<typeof serveStrategy>;

function start(strategy: StrategyDocument, setUp: (pubmed: Pubmed) => void) {
  serveSearches(() => []);
  strategyServer = serveStrategy(strategyRead(strategy));
  const pubmed = servePubmed();
  pubmed.answer = () => checkRead({count: 1234});
  setUp(pubmed);
  renderSearch(STRATEGY_PATH);
  return pubmed;
}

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
    const pubmed = start(strategy, (p) => (p.recordsAnswer = recordsAnswer));
    await pressBest();
    await waitFor(() => expect(titleButton()).toBeInTheDocument());
    return pubmed;
  }
  const region = () => screen.getByRole('region', {name: 'Look at some records'});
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

  it('an opened record says to a reader which concepts are marked in it, and nothing of it is copied', async () => {
    await open('Troponin in children', 'HEART FAILURE: Of cells.\n\nMETHODS: By troponin.');
    expect(screen.queryByText(/^Concepts marked/)).toBeNull();
    await userEvent.click(titleButton());
    const said = within(abstractOf()).getByText('Concepts marked in this record: 2 Marker');
    expect(said).toHaveClass('sr-only', 'select-none');
  });

  it('a title with no word of the search is plain and says nothing', async () => {
    await open('Asthma in children', 'Of asthma.');
    await userEvent.click(titleButton());
    expect(marksIn(region())).toEqual([]);
    expect(titleButton()).toHaveAccessibleName('Asthma in children Heart · 2024');
    expect(titleButton()).not.toHaveAccessibleDescription();
    expect(screen.queryByText(/^Concepts marked/)).toBeNull();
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
    expect(items.map((item) => item.textContent)).toEqual(['Concept 11 Adults', 'Concept 33 Marker']);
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
    start(TWO, (p) => (p.recordsAnswer = () => recordsRead({count: 0, n: 0})));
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
    expect(key()).toHaveTextContent(/1 Adults.*2 Marker/);
    save();
    await waitFor(() => expect(key()).toHaveTextContent(/^Concept 11 Adults$/), SLOW);
    expect(drawnIn(titleButton())).toEqual(['heart failure^1']);
  });

  it('while a removed concept is not saved, the marks and the query keep the numbers of the saved strategy', async () => {
    await open('Troponin in heart failure');
    await press('Show the query');
    const panel = document.getElementById(screen.getByRole('button', {name: 'Show the query'}).getAttribute('aria-controls')!)!;
    const parts = () => [...panel.querySelectorAll<HTMLElement>('[data-n]')].map((part) => part.dataset.n);
    const save = strategyServer.hold();
    await userEvent.click(within(screen.getByRole('group', {name: 'Adults'})).getByRole('button', {name: 'Remove concept'}));
    expect(screen.getByRole('button', {name: /^Concept 1 Marker/})).toBeInTheDocument();
    expect(drawnIn(titleButton())).toEqual(['Troponin^2', 'heart failure^1']);
    expect(parts()).toEqual(['1', '2']);
    save();
    await waitFor(() => expect(parts()).toEqual(['1']), SLOW);
    expect(drawnIn(titleButton())).toEqual(['Troponin^1']);
  });

  it('a title with markup is shown as text', async () => {
    await open('A <img src=x> troponin title');
    expect(titleButton()).toHaveTextContent('A <img src=x> troponin title');
    expect(drawnIn(titleButton())).toEqual(['troponin^2']);
    expect(region().querySelector('img')).toBeNull();
  });
});
