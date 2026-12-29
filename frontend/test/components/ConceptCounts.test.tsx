/** What each concept finds alone, and what the query finds without it, beside the concepts of the Search view. */
import type {ReactNode} from 'react';
import {act, cleanup, renderHook, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  conceptHeader,
  lostAnswer,
  openConcept,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  STRATEGY_URL,
  strategyRead,
  termCount,
  word,
  openNote,
  REVIEW_NOTE,
} from '@/test/helpers/searchHarness';
import {useConceptCounts} from '@/hooks/search/useConceptCounts';
import {queryDefaultOptions} from '@/lib/query-client';
import type {BlocksStrategy} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {server} from '@/test/mocks/server';

type Concept = BlocksStrategy['concepts'][number];
type Pubmed = ReturnType<typeof servePubmed>;

const LATER = {timeout: 3000};
const QUOTA = 'Too many counts. Wait a minute, then press Count again.';

const concept = (id: string, name: string, ...terms: string[]): Concept => ({
  id,
  name,
  element: null,
  terms: terms.map(word),
});
const PEOPLE = concept('c1', 'People', 'asthma');
const DRUG = concept('c2', 'Drug', 'steroid');
const OUTCOME = concept('c3', 'Outcome', 'death');
const THREE = [PEOPLE, DRUG, OUTCOME];
const strategyOf = (...concepts: Concept[]): BlocksStrategy => ({...(blocksStrategy() as BlocksStrategy), concepts});

interface Start {
  concepts?: Concept[];
  options?: Parameters<typeof serveStrategy>[1];
  setUp?: (pubmed: Pubmed) => void;
  queries?: NonNullable<Parameters<typeof renderSearch>[1]>['queries'];
}

async function start({concepts = [PEOPLE, DRUG], options, setUp, queries}: Start = {}) {
  serveSearches(() => [], options?.canReview ?? true);
  const pubmed = servePubmed();
  const strategy = serveStrategy(strategyRead(strategyOf(...concepts)), options);
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH, {queries});
  await screen.findByRole('group', {name: concepts[0].name});
  return {strategy, pubmed};
}

const header = (name: string) => within(conceptHeader(name));
const group = (name: string) => within(screen.getByRole('group', {name}));
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const settle = (ms = 80) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const addTo = (name: string, term: string) =>
  userEvent.type(group(name).getByRole('textbox', {name: 'Add a term'}), `${term}{Enter}`);
const ids = (pubmed: Pubmed) => pubmed.concepts.map((asked) => asked.concept_id);
const versions = (pubmed: Pubmed) => pubmed.concepts.map((asked) => asked.strategy_version);
const quota = () => refusal(429, 'RATE_LIMIT_EXCEEDED');

afterEach(async () => {
  act(() => clearAllStrategyDrafts());
  // A call the page was about to send is sent now, not to the server of the next test.
  cleanup();
  await settle(20);
  toast.dismiss();
  vi.restoreAllMocks();
});

describe('what a concept finds alone', () => {
  it('the header says the records alone', async () => {
    await start({setUp: (p) => (p.conceptCount = (id) => ({count: id === 'c1' ? 812 : 12_345, without: null}))});
    expect(await header('People').findByText('812 records')).toBeVisible();
    expect(await header('Drug').findByText('12,345 records')).toBeVisible();
    expect(conceptHeader('Drug')).toHaveAccessibleName(
      'Concept 2 Drug 1 term 12,345 records alone, without the limits',
    );
  });

  it('1 record', async () => {
    await start({setUp: (p) => (p.conceptCount = () => ({count: 1, without: null}))});
    expect(await header('People').findByText('1 record')).toBeVisible();
  });

  it('zero is a figure, null is Not counted', async () => {
    await start({setUp: (p) => (p.conceptCount = (id) => ({count: id === 'c1' ? 0 : null, without: null}))});
    expect(await header('People').findByText('0 records')).toBeVisible();
    expect(await header('Drug').findByText('Not counted')).toBeVisible();
    expect(conceptHeader('Drug')).toHaveAccessibleName('Concept 2 Drug 1 term Not counted');
  });

  it('a concept without terms shows none, and is not asked', async () => {
    const {pubmed} = await start({concepts: [PEOPLE, concept('c2', 'Drug')]});
    await header('People').findByText('500 records');
    await settle();
    expect(conceptHeader('Drug')).toHaveAccessibleName('Concept 2 Drug 0 terms');
    expect(ids(pubmed)).toEqual(['c1']);
  });
});

describe('what the query finds without it', () => {
  it.each([
    ['two', [PEOPLE, DRUG], false],
    ['three', THREE, true],
    ['three of which one is empty', [PEOPLE, DRUG, concept('c3', 'Outcome')], false],
  ])('Without this concept shows from three concepts with a term: %s', async (_, concepts, shown) => {
    await start({concepts, setUp: (p) => (p.conceptCount = () => ({count: 500, without: 5000}))});
    await header('People').findByText('500 records');
    const line = group('People').queryByText('Without this concept: 5,000 records');
    if (shown) expect(line).toBeVisible();
    else expect(line).toBeNull();
    expect(group('People').queryByText(/^Without this concept/)).toBe(line);
  });

  it('an empty concept beside three with a term says nothing of itself', async () => {
    await start({concepts: [...THREE, concept('c4', 'Place')]});
    await header('Outcome').findByText('500 records');
    await openConcept('Place');
    expect(group('Place').queryByText(/^Without this concept/)).toBeNull();
  });

  it('a third concept just added is not said to be "not counted" while its counts are on their way', async () => {
    const {pubmed} = await start({
      concepts: [PEOPLE, DRUG, concept('c3', 'Outcome')],
      setUp: (p) => (p.conceptCount = () => ({count: 500, without: null})),
    });
    await header('Drug').findByText('500 records');
    pubmed.conceptCount = () => ({count: 400, without: 300});
    const answer = pubmed.hold('concepts');
    await openConcept('Outcome');
    await addTo('Outcome', 'death');
    await openConcept('People');
    expect(group('People').queryByText(/^Without this concept/)).toBeNull();
    expect(await header('People').findByText('500 records · earlier', {}, LATER)).toBeVisible();
    expect(group('People').queryByText(/^Without this concept/)).toBeNull();
    answer();
    expect(await group('People').findByText('Without this concept: 300 records')).toBeVisible();
  });
});

describe('when PubMed is asked', () => {
  it('nothing is asked before the save and the total', async () => {
    let answer = () => {};
    const {pubmed} = await start({setUp: (p) => (answer = p.hold('check'))});
    await waitFor(() => expect(pubmed.checks).toHaveLength(1));
    await settle();
    expect(pubmed.concepts).toEqual([]);
    expect(header('People').getByText('Counting...')).toBeVisible();
    answer();
    await header('Drug').findByText('500 records');
    expect(pubmed.concepts).toEqual([
      {strategy_version: 1, concept_id: 'c1'},
      {strategy_version: 1, concept_id: 'c2'},
    ]);
    // The edit is on its way: nothing is asked about it yet.
    const checked = pubmed.hold('check');
    await addTo('People', 'wheeze');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), LATER);
    await settle();
    expect(pubmed.concepts).toHaveLength(2);
    checked();
    await waitFor(() => expect(versions(pubmed)).toEqual([1, 1, 2, 2]));
  });

  it('one request at a time', async () => {
    let answer = () => {};
    const {pubmed} = await start({setUp: (p) => (answer = p.hold('concepts'))});
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    await settle();
    expect(pubmed.concepts).toHaveLength(1);
    answer();
    await waitFor(() => expect(ids(pubmed)).toEqual(['c1', 'c2']));
  });

  it('none after a refusal', async () => {
    const {pubmed} = await start({concepts: THREE, setUp: (p) => (p.conceptCount = quota)});
    for (const {name} of THREE) expect(await header(name).findByText('Not counted')).toBeVisible();
    await settle();
    expect(ids(pubmed)).toEqual(['c1']);
    pubmed.conceptCount = () => ({count: 500, without: 300});
    const answer = pubmed.hold('concepts');
    await press('Count again');
    for (const {name} of THREE) expect(header(name).getByText('Counting...')).toBeVisible();
    answer();
    await header('Outcome').findByText('500 records');
    expect(ids(pubmed)).toEqual(['c1', 'c1', 'c2', 'c3']);
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  });

  it.each([
    ['count', {count: null, without: 300}],
    ['without', {count: 500, without: null}],
  ])('a missing figure is asked again: %s', async (missing, first) => {
    // The app's own defaults: a cache that forgets by itself would hide an answer kept for good.
    const {pubmed} = await start({
      concepts: THREE,
      queries: queryDefaultOptions.queries,
      setUp: (p) => (p.conceptCount = () => first),
    });
    if (missing === 'count') {
      expect(await header('People').findByText('Not counted')).toBeVisible();
      expect(group('People').getByText('Without this concept: 300 records')).toBeVisible();
    } else {
      expect(await header('People').findByText('500 records')).toBeVisible();
      expect(group('People').getByText('Without this concept: not counted')).toBeVisible();
    }
    expect(header('Drug').getByText('Not counted')).toBeVisible();
    expect(ids(pubmed)).toEqual(['c1']);
    pubmed.conceptCount = () => ({count: 700, without: 90});
    await press('Count again');
    expect(await header('People').findByText('700 records')).toBeVisible();
    expect(group('People').getByText('Without this concept: 90 records')).toBeVisible();
    await header('Outcome').findByText('700 records');
    expect(ids(pubmed)).toEqual(['c1', 'c1', 'c2', 'c3']);
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  });

  it('two concepts and no without is a whole answer', async () => {
    await start({setUp: (p) => (p.conceptCount = () => ({count: 500, without: null}))});
    await header('Drug').findByText('500 records');
    await settle();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  });

  it('a spent quota is said once, and stops nothing else', async () => {
    const said = vi.spyOn(toast, 'error');
    const {pubmed} = await start({concepts: THREE, setUp: (p) => (p.conceptCount = quota)});
    const line = await screen.findByText(QUOTA);
    expect(screen.getAllByText(QUOTA)).toHaveLength(1);
    expect(line).toHaveRole('status');
    expect(said).not.toHaveBeenCalled();

    pubmed.countOf = (term) => (term === 'wheeze' ? termCount({status: 'not_counted', count: null}) : termCount());
    await addTo('People', 'wheeze');
    await waitFor(() => expect(ids(pubmed)).toEqual(['c1', 'c1']), LATER);
    expect(pubmed.checks).toHaveLength(2);
    await waitFor(() => expect(pubmed.counted).toContainEqual(['wheeze']));
    await screen.findByText(QUOTA);

    pubmed.countOf = () => termCount();
    pubmed.conceptCount = () => ({count: 500, without: 300});
    const terms = pubmed.counted.length;
    await press('Count again');
    await header('Outcome').findByText('500 records');
    expect(pubmed.counted.slice(terms)).toEqual([['wheeze']]);
    expect(ids(pubmed)).toEqual(['c1', 'c1', 'c1', 'c2', 'c3']);
    expect(screen.queryByText(QUOTA)).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });

  it('a route limit without a code is a spent quota too', async () => {
    await start({setUp: (p) => (p.conceptCount = () => HttpResponse.json({error: 'Rate limit exceeded'}, {status: 429}))});
    expect(await screen.findByText(QUOTA)).toBeVisible();
  });

  it('the pane says the quota of the total, and the concepts do not say it again', async () => {
    await start({
      setUp: (p) => {
        p.answer = quota;
        p.conceptCount = quota;
      },
    });
    await header('People').findByText('Not counted');
    expect(within(screen.getByRole('complementary')).getByText('Too many requests. Try again in a minute.')).toBeVisible();
    expect(screen.queryByText(QUOTA)).toBeNull();
  });

  it('PubMed down is no quota', async () => {
    await start({setUp: (p) => (p.conceptCount = () => refusal(502, 'EXTERNAL_SERVICE_ERROR'))});
    await header('People').findByText('Not counted');
    expect(screen.queryByText(QUOTA)).toBeNull();
    expect(screen.getByRole('button', {name: 'Count again'})).toBeVisible();
  });
});

describe('whose figures', () => {
  it('a late answer of an earlier query never shows', async () => {
    let answer = () => {};
    const {pubmed} = await start({
      setUp: (p) => {
        p.conceptCount = () => ({count: 111, without: 111});
        answer = p.hold('concepts');
      },
    });
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    pubmed.conceptCount = () => ({count: 222, without: 222});
    await addTo('People', 'wheeze');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), LATER);
    await settle();
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
    watch.observe(document.body, {childList: true, subtree: true, characterData: true});
    answer();
    await header('Drug').findByText('222 records');
    watch.disconnect();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((text) => text.includes('111 records'))).toBe(false);
    expect(versions(pubmed)).toEqual([1, 2, 2]);
  });

  it('after an edit the figure says earlier, until the new one', async () => {
    const {pubmed} = await start({concepts: THREE});
    await header('Outcome').findByText('500 records');
    pubmed.conceptCount = () => ({count: 7, without: 6});
    const answer = pubmed.hold('concepts');
    await addTo('People', 'wheeze');
    expect(await header('People').findByText('500 records · earlier', {}, LATER)).toBeVisible();
    // The query without it is another once the save has landed.
    expect(await group('People').findByText('Without this concept: 300 records · earlier', {}, LATER)).toBeVisible();
    // Muted is as light as a text may be: an opacity on it, or around it, would take it under the contrast it needs.
    const blocks = screen.getAllByRole('group').filter((one) => one.querySelector('[data-concept-header]'));
    const muted = blocks.flatMap((block) => [...block.querySelectorAll('.text-muted-foreground')]);
    expect(muted.map((one) => one.textContent)).toContain('Without this concept: 300 records · earlier');
    expect(muted.filter((one) => one.closest('[class^="opacity-"], [class*=" opacity-"]'))).toEqual([]);
    answer();
    expect(await header('People').findByText('7 records')).toBeVisible();
    expect(group('People').getByText('Without this concept: 6 records')).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/earlier$/)).toBeNull());
  });

  it('an edit that is not saved leaves no figure beside terms it is not about', async () => {
    const {strategy} = await start({concepts: THREE});
    await header('Outcome').findByText('500 records');
    strategy.next = {response: lostAnswer};
    await addTo('People', 'wheeze');
    // At once, before the save is even sent.
    expect(header('People').getByText('500 records · earlier')).toBeVisible();
    await screen.findByText('Not saved', {}, LATER);
    expect(header('People').getByText('2 terms')).toBeVisible();
    expect(header('People').getByText('500 records · earlier')).toBeVisible();
    // The other two are as they were, and so is the query without People.
    expect(group('People').getByText('Without this concept: 300 records')).toBeVisible();
    expect(header('Drug').getByText('500 records')).toBeVisible();
    await openConcept('Drug');
    expect(group('Drug').getByText('Without this concept: 300 records · earlier')).toBeVisible();
  });

  it('a rename that is not saved dims nothing', async () => {
    const {strategy} = await start({concepts: THREE});
    await header('Outcome').findByText('500 records');
    strategy.next = {response: lostAnswer};
    await userEvent.type(group('People').getByRole('textbox', {name: 'Concept name'}), ' all');
    await screen.findByText('Not saved', {}, LATER);
    // The total says it of itself, in the bar.
    expect(screen.queryByText(/^(500 records|Without this concept).*earlier$/)).toBeNull();
    expect(header('People all').getByText('500 records')).toBeVisible();
  });

  it('a rename or a review asks nothing again', async () => {
    const {strategy, pubmed} = await start();
    await header('Drug').findByText('500 records');
    await userEvent.type(group('People').getByRole('textbox', {name: 'Concept name'}), ' all');
    await waitFor(() => expect(strategy.stored?.row_version).toBe(2), LATER);
    await screen.findByText('Saved');
    await settle();
    expect(pubmed.concepts).toHaveLength(2);
    expect(header('People all').getByText('500 records')).toBeVisible();
    await openNote(REVIEW_NOTE);
    await press('Record a review');
    await userEvent.type(screen.getByRole('textbox', {name: 'Reviewer'}), 'Ana');
    await press('Save');
    await waitFor(() => expect(strategy.stored?.row_version).toBe(3), LATER);
    await screen.findByText('Saved');
    await settle();
    expect(strategy.stored?.document.peer_review).toMatchObject({name: 'Ana'});
    expect(pubmed.concepts).toHaveLength(2);
    expect(header('People all').getByText('500 records')).toBeVisible();
  });

  it('hidden, nothing is asked, and coming back asks once', async () => {
    const {strategy, pubmed} = await start();
    await header('Drug').findByText('500 records');
    await addTo('People', 'wheeze');
    await press('Document view');
    await waitFor(() => expect(strategy.stored?.row_version).toBe(2), LATER);
    await waitFor(() => expect(pubmed.checks).toHaveLength(2));
    await settle();
    expect(pubmed.concepts).toHaveLength(2);
    await press('Strategy view');
    await waitFor(() => expect(versions(pubmed)).toEqual([1, 1, 2, 2]));
    await press('Document view');
    await press('Strategy view');
    await settle();
    expect(pubmed.concepts).toHaveLength(4);
  });

  it('a call on its way when the view hides ends and is kept, and none follows it', async () => {
    let answer = () => {};
    const {pubmed} = await start({setUp: (p) => (answer = p.hold('concepts'))});
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    await press('Document view');
    answer();
    await settle();
    expect(ids(pubmed)).toEqual(['c1']);
    await press('Strategy view');
    await header('Drug').findByText('500 records');
    expect(ids(pubmed)).toEqual(['c1', 'c2']);
  });

  it('a strategy changed meanwhile is read again', async () => {
    const {strategy, pubmed} = await start({setUp: (p) => (p.conceptCount = () => refusal(409, 'STRATEGY_CHANGED'))});
    const reads = strategy.gets;
    strategy.stored = strategyRead(strategyOf(concept('c1', 'People', 'theirs'), DRUG), 2);
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    pubmed.conceptCount = () => ({count: 500, without: 300});
    await header('Drug').findByText('500 records');
    expect(strategy.gets).toBe(reads + 1);
    expect(versions(pubmed)).toEqual([1, 2, 2]);
    expect(group('People').getByText('theirs')).toBeVisible();
  });
});

describe('Count again after a refusal for another version', () => {
  const READING = 'The strategy was changed elsewhere and is being read again.';
  const again = () => screen.findByRole('button', {name: 'Count again'});

  /** Refused for another version, which is on its way until `read` is called. */
  async function refusedWhileReading() {
    let answer = () => {};
    const {strategy, pubmed} = await start({
      setUp: (p) => {
        p.conceptCount = () => refusal(409, 'STRATEGY_CHANGED');
        answer = p.hold('concepts');
      },
    });
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    strategy.stored = strategyRead(strategyOf(concept('c1', 'People', 'theirs'), DRUG), 2);
    const held = strategy.hold();
    answer();
    await again();
    const read = () => {
      pubmed.conceptCount = () => ({count: 500, without: 300});
      held();
    };
    return {pubmed, read};
  }
  const arrived = async () => {
    await header('Drug').findByText('500 records');
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  };

  it('it is off with its reason while that version is read', async () => {
    const {pubmed, read} = await refusedWhileReading();
    expect(await again()).toHaveAttribute('aria-disabled', 'true');
    expect(await again()).toHaveAccessibleDescription(READING);
    await press('Count again');
    await settle();
    expect(pubmed.concepts).toHaveLength(1);
    expect(await again()).toHaveFocus();
    read();
    await arrived();
    // The button went with the focus on it.
    expect(screen.getByRole('complementary')).toHaveFocus();
    expect(versions(pubmed)).toEqual([1, 2, 2]);
    expect(screen.queryByText(READING)).toBeNull();
  });

  it('held but not pressed, it hands the focus to the pane as it goes', async () => {
    const {read} = await refusedWhileReading();
    const button = await again();
    act(() => button.focus());
    read();
    await arrived();
    expect(screen.getByRole('complementary')).toHaveFocus();
  });

  it('it goes without taking the focus from elsewhere', async () => {
    const {read} = await refusedWhileReading();
    const elsewhere = screen.getByRole('button', {name: 'Document view'});
    act(() => elsewhere.focus());
    read();
    await arrived();
    expect(elsewhere).toHaveFocus();
  });

  it('it is on again when that version cannot be read', async () => {
    let fail = () => {};
    const gate = new Promise<void>((resolve) => (fail = resolve));
    let answer = () => {};
    const {pubmed} = await start({
      setUp: (p) => {
        p.conceptCount = () => refusal(409, 'STRATEGY_CHANGED');
        answer = p.hold('concepts');
      },
    });
    await waitFor(() => expect(pubmed.concepts).toHaveLength(1));
    server.use(
      http.get(STRATEGY_URL, async () => {
        await gate;
        return lostAnswer();
      }),
    );
    answer();
    expect(await again()).toHaveAttribute('aria-disabled', 'true');
    fail();
    await waitFor(async () => expect(await again()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByText(READING)).toBeNull();
    pubmed.conceptCount = () => ({count: 500, without: 300});
    await press('Count again');
    await header('Drug').findByText('500 records');
  });
});

describe('who is asked nothing', () => {
  it('a viewer is asked nothing and reads no figure', async () => {
    const {pubmed} = await start({concepts: THREE, options: {canReview: false}});
    await settle();
    expect(pubmed.concepts).toEqual([]);
    expect(conceptHeader('People')).toHaveAccessibleName('Concept 1 People 1 term');
    expect(screen.queryByText(/^Without this concept/)).toBeNull();
  });

  it('a strategy whose save failed is not counting', async () => {
    const {strategy, pubmed} = await start({concepts: [concept('c1', 'People')]});
    strategy.next = {response: lostAnswer};
    await addTo('People', 'asthma');
    expect(header('People').getByText('Counting...')).toBeVisible();
    await screen.findByText('Not saved', {}, LATER);
    expect(conceptHeader('People')).toHaveAccessibleName('Concept 1 People 1 term');
    expect(pubmed.concepts).toEqual([]);
  });

  it('a server without the route shows no figure and no Count again', async () => {
    const {pubmed} = await start({
      concepts: THREE,
      setUp: (p) => (p.conceptCount = () => HttpResponse.json({detail: 'Not Found'}, {status: 404})),
    });
    await waitFor(() => expect(conceptHeader('People')).toHaveAccessibleName('Concept 1 People 1 term'));
    expect(screen.queryByText(/^Without this concept/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
    await addTo('People', 'wheeze');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), LATER);
    await settle();
    expect(conceptHeader('People')).toHaveAccessibleName('Concept 1 People 2 terms');
    expect(ids(pubmed)).toEqual(['c1']);
  });
});

describe('useConceptCounts under the defaults of the app', () => {
  function counting(pubmedSetUp?: (pubmed: Pubmed) => void) {
    const pubmed = servePubmed();
    pubmedSetUp?.(pubmed);
    const client = new QueryClient({defaultOptions: queryDefaultOptions});
    const saved = strategyRead(strategyOf(...THREE));
    const wrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const mount = () =>
      renderHook(
        () =>
          useConceptCounts('p1', {
            saved,
            unsaved: null,
            conceptIds: ['c1', 'c2', 'c3'],
            asking: 'now',
            visible: true,
            onChanged: async () => {},
          }),
        {wrapper},
      );
    return {pubmed, client, mount};
  }

  it.each([
    ['count', {count: null, without: 300}],
    ['without', {count: 500, without: null}],
  ])('an answer without its figure is not kept: %s', async (_, first) => {
    const {pubmed, mount} = counting((p) => (p.conceptCount = () => first));
    const {result} = mount();
    await waitFor(() => expect(result.current.canCountAgain).toBe(true));
    expect(result.current.figureOf('c1')).toEqual({...first, countEarlier: false, withoutEarlier: false});
    pubmed.conceptCount = () => ({count: 700, without: 90});
    act(() => result.current.countAgain());
    const whole = {count: 700, without: 90, countEarlier: false, withoutEarlier: false};
    await waitFor(() => expect(result.current.figureOf('c3')).toEqual(whole));
    expect(result.current.figureOf('c1')).toEqual(whole);
    expect(ids(pubmed)).toEqual(['c1', 'c1', 'c2', 'c3']);
    expect(result.current.canCountAgain).toBe(false);
  });

  it('a request that fails is not sent again by itself', async () => {
    const {pubmed, mount} = counting((p) => (p.conceptCount = () => refusal(502, 'EXTERNAL_SERVICE_ERROR')));
    const {result} = mount();
    await waitFor(() => expect(result.current.canCountAgain).toBe(true));
    // TanStack would wait a second before its retry.
    await settle(1200);
    expect(pubmed.concepts).toHaveLength(1);
  });

  it('coming back to the page asks nothing twice', async () => {
    const {pubmed, mount} = counting();
    const first = mount();
    await waitFor(() => expect(pubmed.concepts).toHaveLength(3));
    await waitFor(() => expect(first.result.current.figureOf('c3')).toMatchObject({count: 500}));
    first.unmount();
    const again = mount();
    await waitFor(() => expect(again.result.current.figureOf('c3')).toMatchObject({count: 500}));
    expect(pubmed.concepts).toHaveLength(3);
  });

  it('a query is in no key', async () => {
    const {client, mount} = counting();
    const {result} = mount();
    await waitFor(() => expect(result.current.figureOf('c3')).toMatchObject({count: 500}));
    const keys = client.getQueryCache().getAll().map((query) => query.queryKey);
    expect(keys.filter((key) => key.includes('concept-counts'))).toHaveLength(3);
    for (const term of ['asthma', 'steroid', 'death', 'People']) expect(JSON.stringify(keys)).not.toContain(term);
  });
});
