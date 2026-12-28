/** The colour and the number of each concept in the Search view: which it has, and that it keeps it. */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Toaster, toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  conceptHeader,
  openConcept,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import type {BlocksStrategy, Concept, StrategyDocument} from '@/lib/search/strategyDocument';
import type {StrategyPageRead} from '@/services/strategyService';

const LATER = {timeout: 3000};

const concept = (id: string, name: string, element: Concept['element'] = null, ...terms: string[]): Concept => ({
  id,
  name,
  element,
  terms: terms.map(word),
});
const strategyOf = (...concepts: Concept[]): BlocksStrategy => ({...(blocksStrategy() as BlocksStrategy), concepts});

const POPULATION = concept('p', 'Population', 'population');
const FIVE = [
  POPULATION,
  concept('i', 'Index', 'index_models', 'troponin'),
  concept('c', 'Comparator', 'comparator_models'),
  concept('o', 'Outcomes', 'outcomes'),
  concept('x', 'Extra'),
];
const PROPOSALS: StrategyPageRead['concepts'] = [
  {element: 'population', name: 'Population', description: '', suggested: true},
];

async function start(document: StrategyDocument, concepts: StrategyPageRead['concepts'] = []) {
  serveSearches(() => []);
  const pubmed = servePubmed();
  const strategy = serveStrategy(strategyRead(document), {concepts});
  const view = renderSearch(STRATEGY_PATH);
  if (document.mode === 'blocks') await screen.findByRole('group', {name: document.concepts[0].name});
  return {strategy, pubmed, view};
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const removeConcept = async (name: string) => {
  await openConcept(name);
  await userEvent.click(within(screen.getByRole('group', {name})).getByRole('button', {name: 'Remove concept'}));
};
/** The fill of a header, by its class. */
const fillOf = (name: string) =>
  [...conceptHeader(name).classList].filter((one) => /^bg-/.test(one)).join(' ');
/** The number as drawn. */
const drawn = (name: string) => conceptHeader(name).querySelector('[aria-hidden="true"]')?.textContent;
const headers = () => [...document.querySelectorAll<HTMLElement>('[data-concept-header]')];

afterEach(() => {
  // Else the page saves what is left as it goes, and the next test's server gets it.
  act(() => clearAllStrategyDrafts());
  toast.dismiss();
  vi.restoreAllMocks();
});

describe('the colour of a concept', () => {
  it("a header is filled with its concept's hue and keeps its number", async () => {
    await start(strategyOf(POPULATION, concept('x', 'Extra'), concept('i', 'Index', 'index_models')));
    const names = ['Population', 'Extra', 'Index'];
    expect(names.map(fillOf)).toEqual(['bg-pico-population-soft', 'bg-pico-outcomes-soft', 'bg-pico-index-soft']);
    expect(names.map(drawn)).toEqual(['1', '2', '3']);
    // The number stands on the page's colour, in the ink of the concept.
    expect(conceptHeader('Extra').querySelector('[aria-hidden="true"]')).toHaveClass(
      'bg-background',
      'text-pico-outcomes',
      'text-[11px]',
    );
    expect(conceptHeader('Population')).toHaveAccessibleName(/^Concept 1 Population/);
    expect(conceptHeader('Extra')).toHaveAccessibleName(/^Concept 2 Extra/);
  });

  it('removing a concept keeps the hues, and Undo brings its own back', async () => {
    render(<Toaster />);
    await start(strategyOf(...FIVE));
    const names = FIVE.map(({name}) => name);
    const first = names.map(fillOf);
    expect(first).toEqual([
      'bg-pico-population-soft',
      'bg-pico-index-soft',
      'bg-pico-comparator-soft',
      'bg-pico-outcomes-soft',
      'bg-muted',
    ]);
    await removeConcept('Index');
    const left = names.filter((name) => name !== 'Index');
    expect(left.map(fillOf)).toEqual(first.filter((_, index) => index !== 1));
    expect(left.map(drawn)).toEqual(['1', '2', '3', '4']);
    await press('Undo');
    expect(names.map(fillOf)).toEqual(first);
    expect(names.map(drawn)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('Use Population after its removal gives its colour again', async () => {
    await start(strategyOf(POPULATION, concept('x', 'Extra')), PROPOSALS);
    await removeConcept('Population');
    await press('Use Population');
    expect(fillOf('Population')).toBe('bg-pico-population-soft');
    expect(fillOf('Extra')).toBe('bg-pico-outcomes-soft');
  });

  it('Use Population gives its colour again with a term in the removed one, and Undo moves nothing', async () => {
    render(<Toaster />);
    await start(strategyOf(concept('p', 'Adults', 'population', 'asthma'), concept('x', 'Extra')), PROPOSALS);
    await removeConcept('Adults');
    await press('Use Population');
    expect(fillOf('Population')).toBe('bg-pico-population-soft');
    await press('Undo');
    expect(['Population', 'Extra', 'Adults'].map(fillOf)).toEqual([
      'bg-pico-population-soft',
      'bg-pico-outcomes-soft',
      'bg-pico-comparator-soft',
    ]);
  });

  it('Start over starts the colours again', async () => {
    await start(strategyOf(concept('x', 'Extra')), PROPOSALS);
    expect(fillOf('Extra')).toBe('bg-pico-outcomes-soft');
    await press('Start over');
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: 'Start over'}));
    await press('Build from your question');
    await press('Add a concept');
    expect(fillOf('Population')).toBe('bg-pico-population-soft');
    expect(fillOf('Concept 2')).toBe('bg-pico-outcomes-soft');
  });

  it('a renamed concept keeps its hue', async () => {
    await start(strategyOf(POPULATION, concept('x', 'Extra')));
    await openConcept('Extra');
    const box = within(screen.getByRole('group', {name: 'Extra'})).getByRole('textbox', {name: 'Concept name'});
    await userEvent.type(box, ' two');
    expect(fillOf('Extra two')).toBe('bg-pico-outcomes-soft');
  });

  it("a colleague's change keeps hues", async () => {
    const [a, b] = [concept('a', 'First'), concept('b', 'Second')];
    const {strategy} = await start(strategyOf(a, b));
    expect(['First', 'Second'].map(fillOf)).toEqual(['bg-pico-outcomes-soft', 'bg-pico-comparator-soft']);
    strategy.stored = strategyRead(strategyOf(concept('n', 'New'), b, a), 2);
    await userEvent.type(
      within(screen.getByRole('group', {name: 'First'})).getByRole('textbox', {name: 'Add a term'}),
      'mine{Enter}',
    );
    const dialog = await screen.findByRole('dialog', {}, LATER);
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(['New', 'Second', 'First'].map(drawn)).toEqual(['1', '2', '3']);
    expect(['New', 'Second', 'First'].map(fillOf)).toEqual([
      'bg-pico-index-soft',
      'bg-pico-comparator-soft',
      'bg-pico-outcomes-soft',
    ]);
  });

  it('hues survive a hidden view and are stored nowhere', async () => {
    // The test localStorage lists none of its entries, so what is written to it is read here.
    const written = vi.spyOn(localStorage, 'setItem');
    // Removed first, so that what is kept is not what a first sight would give.
    const {strategy} = await start(strategyOf(concept('a', 'First'), concept('b', 'Second')));
    await removeConcept('First');
    expect(fillOf('Second')).toBe('bg-pico-comparator-soft');
    await waitFor(() => expect(strategy.puts).toHaveLength(1), LATER);
    await press('Document view');
    await waitFor(() => expect(screen.queryByRole('group', {name: 'Second'})).toBeNull());
    await press('Strategy view');
    await screen.findByRole('group', {name: 'Second'});
    expect(fillOf('Second')).toBe('bg-pico-comparator-soft');
    const kept = [window.location.href, strategy.puts, written.mock.calls, sessionStorage];
    expect(JSON.stringify(kept)).not.toMatch(/-soft|hue/i);
  });

  it('a text strategy has no colour', async () => {
    const {view} = await start(textStrategy('asthma'));
    await screen.findByRole('button', {name: 'Start over'});
    expect(view.container.querySelectorAll('[class*="pico-"]')).toHaveLength(0);
  });

  it('no muted grey stands on a fill', async () => {
    const counted = [concept('i', 'Index', 'index_models', 'troponin'), concept('x', 'Extra', null, 'stroke')];
    const {pubmed} = await start(strategyOf(POPULATION, ...counted));
    await waitFor(() => expect(conceptHeader('Index')).toHaveTextContent('500 records'), LATER);
    const quiet = () => headers().flatMap((one) => [...one.querySelectorAll('.text-muted-foreground, .text-destructive')]);
    expect(headers()).toHaveLength(3);
    expect(quiet()).toEqual([]);
    // Also with a figure of an earlier query, and with none.
    pubmed.conceptCount = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await openConcept('Index');
    await userEvent.type(
      within(screen.getByRole('group', {name: 'Index'})).getByRole('textbox', {name: 'Add a term'}),
      'copeptin{Enter}',
    );
    expect(conceptHeader('Index')).toHaveTextContent('earlier');
    expect(quiet()).toEqual([]);
  });
});
