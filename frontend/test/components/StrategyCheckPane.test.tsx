/** The pane beside the strategy: what PubMed says of it, and its terms' counts. It imports nothing. */
import {focusManager} from '@tanstack/react-query';
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  checkRead,
  EARLIER_LOOK,
  lostAnswer,
  refusal,
  renderSearch,
  sentence,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  termCount,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {formatLocalDate} from '@/lib/format-date';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';

const box = () => screen.getByRole('textbox', {name: 'PubMed query'});
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const row = (text: string) => screen.getByText(text, {selector: 'li > span'}).closest('li')!;

type Setup = (pubmed: ReturnType<typeof servePubmed>) => void;
function start(document: StrategyDocument = textStrategy(), setUp?: Setup, protocol?: Parameters<typeof renderSearch>[1]) {
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(document));
  const pubmed = servePubmed();
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH, protocol);
  return {api, pubmed};
}

describe('StrategyCheckPane', () => {
  it('the count with its date', async () => {
    start();
    const said = await screen.findByText(sentence(/^812 records on/));
    expect(said).toHaveTextContent(`812 records on ${formatLocalDate(new Date().toISOString())}`);
    expect(said).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Your PubMed query'})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'PubMed finds'})).toBeInTheDocument();
    expect(screen.queryByText('read by PubMed')).toBeNull();
    await press('See how PubMed read it');
    expect(screen.getByText('read by PubMed')).toBeInTheDocument();
    await press('Show the query');
    expect(screen.getByText('asthma', {selector: 'p'})).toBeInTheDocument();
  });

  describe('the query by concept', () => {
    const TWO: StrategyDocument = {
      ...(blocksStrategy() as BlocksStrategy),
      concepts: [
        {id: 'p', name: 'Adults', element: 'population', terms: [word('heart failure'), word('cardiac')]},
        {id: 'e', name: 'Empty', element: null, terms: []},
        {id: 'i', name: 'Marker', element: 'index_models', terms: [word('troponin')]},
      ],
    };
    const query = () => {
      const opened = screen.getByRole('button', {name: 'Show the query'}).getAttribute('aria-controls')!;
      return document.getElementById(opened)!.querySelector<HTMLElement>('p.whitespace-pre-wrap')!;
    };

    it('the query is cut by concept and its text is the server\'s', async () => {
      const {api} = start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().textContent).toBe(api.stored?.query_text);
      const parts = [...query().querySelectorAll('span')];
      expect(parts.map((part) => [part.textContent, part.dataset.n])).toEqual([
        ['("heart failure"[tiab] OR "cardiac"[tiab])', '1'],
        ['("troponin"[tiab])', '3'],
      ]);
      const drawn = ['border-b-2', 'box-decoration-clone', 'concept-number'];
      expect(parts[0]).toHaveClass('bg-pico-population-soft', 'border-pico-population', ...drawn);
      expect(parts[1]).toHaveClass('bg-pico-index-soft', 'border-pico-index', ...drawn);
    });

    it('the open button of the query is in the text colour: muted grey is too weak on its fill', async () => {
      start(TWO);
      const button = await screen.findByRole('button', {name: 'Show the query'});
      await userEvent.click(button);
      expect(button).toHaveAttribute('data-state', 'open');
      expect(button).toHaveClass('data-[state=open]:text-foreground');
    });

    it('the pane has one key', async () => {
      start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().querySelectorAll('span')).toHaveLength(2);
      expect(screen.queryByRole('list', {name: 'Concepts'})).toBeNull();
      const best = await screen.findByRole('button', {name: 'Best match'});
      await waitFor(() => expect(best).not.toHaveAttribute('aria-disabled', 'true'));
      await userEvent.click(best);
      expect(await screen.findAllByRole('list', {name: 'Concepts'})).toHaveLength(1);
      expect(query()).toBeInTheDocument();
    });

    it('an ordinary edit puts no line above the open query: the page does not move', async () => {
      const {api} = start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      const above = () => query().previousElementSibling;
      const answer = api.hold();
      await userEvent.click(within(screen.getByRole('group', {name: 'Adults'})).getByRole('button', {name: 'Remove concept'}));
      expect(above()).toBeNull();
      await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
      expect(above()).toBeNull();
      answer();
      await waitFor(() => expect([...query().querySelectorAll('span')].map((part) => part.dataset.n)).toEqual(['2']));
      expect(above()).toBeNull();
    });

    const SAVED = 'This is the saved query, without your last changes.';
    const LAST_READ = 'This is the query as you last read it. The strategy was changed elsewhere.';

    it('when a save failed, the open query says that it is the saved one', async () => {
      const {api} = start(TWO);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(screen.queryByText(SAVED)).toBeNull();
      api.next = {response: lostAnswer};
      await userEvent.click(within(screen.getByRole('group', {name: 'Adults'})).getByRole('button', {name: 'Remove concept'}));
      await screen.findByText('Not saved', {}, {timeout: 3000});
      expect(screen.getByText(SAVED)).toBeInTheDocument();
      expect(screen.queryByText(LAST_READ)).toBeNull();
      expect([...query().querySelectorAll('span')].map((part) => part.dataset.n)).toEqual(['1', '3']);
      await press('Try again');
      await waitFor(() => expect(screen.queryByText(SAVED)).toBeNull());
      expect([...query().querySelectorAll('span')].map((part) => part.dataset.n)).toEqual(['2']);
    });

    it('over a text that the server refuses, the open query says that it is the saved one', async () => {
      start();
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      await userEvent.clear(box());
      expect(query().textContent).toBe('asthma');
      expect(screen.getByText(SAVED)).toBeInTheDocument();
      expect(screen.queryByText(LAST_READ)).toBeNull();
    });

    it.each([
      ['a save that failed', false],
      ['a text that the server refuses', true],
    ])('over %s, once a newer version was read the open query is no longer called the saved one', async (_, refused) => {
      const {api} = start();
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      if (refused) await userEvent.clear(box());
      else {
        api.next = {response: () => refusal(429, 'RATE_LIMIT_EXCEEDED')};
        await userEvent.type(box(), ' mine');
      }
      await screen.findByText(SAVED, {}, {timeout: 3000});
      api.stored = strategyRead(textStrategy('theirs'), 2);
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      onTestFinished(() => focusManager.setFocused(undefined));
      expect(await screen.findByText(LAST_READ)).toBeInTheDocument();
      expect(screen.queryByText(SAVED)).toBeNull();
      expect(query().textContent).toBe('asthma');
      // Unmounting would send the unsaved draft, into the next test's server.
      act(() => clearAllStrategyDrafts());
    });

    it.each([
      ['alone', false],
      ['after a save that failed', true],
    ])('in a conflict, %s, the open query is the one last read, never the saved one', async (_, failedFirst) => {
      const {api} = start();
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      if (failedFirst) {
        api.next = {response: () => refusal(429, 'RATE_LIMIT_EXCEEDED')};
        await userEvent.type(box(), ' first');
        await screen.findByText(SAVED, {}, {timeout: 3000});
      }
      api.stored = strategyRead(textStrategy('theirs'), 2);
      await userEvent.type(box(), ' mine');
      const dialog = await screen.findByRole('dialog', {}, {timeout: 3000});
      await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(query().textContent).toBe('asthma');
      expect(query().previousElementSibling).toHaveTextContent(LAST_READ);
      // Nor does anything else on the page call it that.
      expect(document.body).not.toHaveTextContent(/saved query|last one saved/i);

      await press('See the other version');
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Use the other version'}));
      await waitFor(() => expect(query().textContent).toBe('theirs'));
      expect(query().previousElementSibling).toBeNull();
    });

    it('a query that cannot be cut is shown plain', async () => {
      const text = '("heart failure"[tiab]) AND ("troponin"[tiab])';
      serveSearches(() => []);
      serveStrategy({...strategyRead(TWO), query_text: text});
      servePubmed();
      renderSearch(STRATEGY_PATH);
      await userEvent.click(await screen.findByRole('button', {name: 'Show the query'}));
      expect(query().textContent).toBe(text);
      expect(query().childNodes).toHaveLength(1);
      expect(query().querySelector('span')).toBeNull();
    });
  });

  it('nothing to check', async () => {
    const {pubmed} = start(blocksStrategy());
    expect(await screen.findByText('Add a term to see records.')).toBeInTheDocument();
    expect(pubmed.checks).toHaveLength(0);
  });

  it('a first term whose save failed is not "nothing to check", and reads as neither counting nor to count', async () => {
    const {api} = start(blocksStrategy());
    await screen.findByText('Add a term to see records.');
    api.next = {response: lostAnswer};
    const answer = api.hold();
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'asthma{Enter}');
    expect(within(row('asthma')).getByText('Counting...')).toBeInTheDocument();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    answer();
    await screen.findByText('Not saved');
    expect(screen.queryByText('Add a term to see records.')).toBeNull();
    expect(screen.queryByText('Counting...')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
    await press('Try again');
    expect(await within(row('asthma')).findByText('40')).toBeInTheDocument();
  });

  it('Count again waits until a count can start', async () => {
    const {api, pubmed} = start(blocksStrategy(word('asthma')), (p) => (p.countsFail = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await screen.findByRole('button', {name: 'Count again'})).toBeInTheDocument();
    api.next = {response: lostAnswer};
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'sepsis{Enter}');
    await screen.findByText('Not saved', {}, {timeout: 3000});
    expect(within(row('asthma')).getByText('Not counted')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
    pubmed.countsFail = null;
    await press('Try again');
    expect(await within(row('sepsis')).findByText('40')).toBeInTheDocument();
  });

  const seven = () => blocksStrategy(...Array.from({length: 7}, (_, n) => word(`term ${n + 1}`)));

  it.each([
    ['a failed term stops the counts, and the rest is not counted', 'failed', 1],
    ['a term over the quota does not: a later one may be known to the server already', 'not_counted', 2],
  ] as const)('%s', async (_, status, calls) => {
    const {pubmed} = start(seven(), (p) => {
      p.countOf = (term) => (term === 'term 5' ? termCount({status, count: null}) : termCount());
    });
    await waitFor(() => expect(row('term 7')).toHaveTextContent(status === 'failed' ? 'Not counted' : '40'));
    expect(row('term 5')).toHaveTextContent('Not counted');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(pubmed.counted).toHaveLength(calls);
  });

  it.each([
    ['Check again', textStrategy(), (p: ReturnType<typeof servePubmed>) => (p.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR'))],
    ['Count again', blocksStrategy(word('asthma')), (p: ReturnType<typeof servePubmed>) => (p.countsFail = () => refusal(429, 'X'))],
  ])('%s keeps the focus in the pane', async (name, document_, setUp) => {
    start(document_, setUp);
    const button = await screen.findByRole('button', {name});
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('complementary')).toHaveFocus();
  });

  it('after an edit the result is marked outdated until the new one', async () => {
    const {pubmed} = start();
    await screen.findByText(sentence(/^812 records on/));
    pubmed.answer = () => checkRead({count: 5});
    const answer = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    expect(screen.getByText('This result is about an earlier query.')).toBeInTheDocument();
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(screen.getByText('This result is about an earlier query.')).toBeInTheDocument();
    expect(screen.getByText(sentence(/^812 records on/))).toBeInTheDocument();
    answer();
    expect(await screen.findByText(sentence(/^5 records on/))).toBeInTheDocument();
    expect(screen.queryByText('This result is about an earlier query.')).toBeNull();
  });

  it('a check that fails keeps the last total', async () => {
    const {pubmed} = start();
    const pane = within(await screen.findByRole('complementary'));
    await pane.findByText(sentence(/^812 records on/));
    pubmed.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(await pane.findByText('Not checked: PubMed did not answer')).toBeInTheDocument();
    expect(pane.getByText(sentence(/^812 records on/)).closest(EARLIER_LOOK)).not.toBeNull();
    expect(pane.getByText('This result is about an earlier query.')).toBeInTheDocument();
    pubmed.answer = () => checkRead({count: 5});
    await press('Check again');
    expect(await pane.findByText(sentence(/^5 records on/))).toBeInTheDocument();
    expect(pane.queryByText('This result is about an earlier query.')).toBeNull();
  });

  it('while the total is asked it says Checking PubMed', async () => {
    const {pubmed} = start();
    const pane = within(await screen.findByRole('complementary'));
    await pane.findByText(sentence(/^812 records on/));
    const answer = pubmed.hold('check');
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(pubmed.checks).toHaveLength(2), {timeout: 3000});
    expect(pane.getByText('Checking PubMed')).toHaveRole('status');
    expect(pane.getByText(sentence(/^812 records on/)).closest(EARLIER_LOOK)).not.toBeNull();
    answer();
    await waitFor(() => expect(pane.queryByText('Checking PubMed')).toBeNull());
    expect(pane.getByText(sentence(/^812 records on/)).closest(EARLIER_LOOK)).toBeNull();
  });

  it('PubMed is down: it says so, and editing goes on', async () => {
    const {api, pubmed} = start(textStrategy(), (p) => (p.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR')));
    expect(await within(await screen.findByRole('complementary')).findByText('Not checked: PubMed did not answer')).toBeInTheDocument();
    await userEvent.type(box(), ' more');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    await waitFor(() => expect(pubmed.checks).toHaveLength(2));
    pubmed.answer = () => checkRead();
    await userEvent.click(await screen.findByRole('button', {name: 'Check again'}));
    expect(await screen.findByText(sentence(/^812 records on/))).toBeInTheDocument();
  });

  it('too many checks: try again in a minute', async () => {
    start(textStrategy(), (p) => (p.answer = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await within(await screen.findByRole('complementary')).findByText('Too many requests. Try again in a minute.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Check again'})).toBeInTheDocument();
  });

  const outside = (text: string) => (p: ReturnType<typeof servePubmed>) =>
    (p.countOf = (term) => (term === text ? termCount({count: 0, skipped: true}) : termCount()));

  it('a phrase outside the index is labelled, and Match nearby words replaces it', async () => {
    const {api} = start(blocksStrategy(word('old heart'), word('sepsis')), outside('old heart'));
    expect(await screen.findByText("Not in PubMed's phrase index")).toBeInTheDocument();
    const phrase = within(row('old heart'));
    expect(phrase.getByText('PubMed leaves this phrase out of the query without a word.')).toBeInTheDocument();
    expect(within(row('sepsis')).getByText('40')).toBeInTheDocument();
    await userEvent.click(phrase.getByRole('button', {name: 'Match nearby words'}));
    expect(phrase.getByRole('button', {name: 'Options for old heart'})).toHaveFocus();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({concepts: [{terms: [{kind: 'nearby', text: 'old heart'}, {}]}]});
  });

  it('Remove takes the phrase out', async () => {
    const {api} = start(blocksStrategy(word('old heart'), word('sepsis')), outside('old heart'));
    await screen.findByText("Not in PubMed's phrase index");
    await userEvent.click(within(row('old heart')).getByRole('button', {name: 'Remove'}));
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({concepts: [{terms: [{text: 'sepsis'}]}]});
  });

  it.each([
    ['a one-word term', 'sepsis'],
    ['a phrase with a wildcard', 'heart fail*'],
  ])('%s outside the index offers only Remove', async (_, text) => {
    start(blocksStrategy(word(text)), outside(text));
    await screen.findByText("Not in PubMed's phrase index");
    expect(screen.getByRole('button', {name: 'Remove'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Match nearby words'})).toBeNull();
  });

  it('a heading PubMed does not know says so', async () => {
    const heading = {kind: 'mesh', heading: 'Heart Failurez', descriptor: 'D000001', narrower: true} as const;
    start(blocksStrategy(heading), outside('Heart Failurez'));
    expect(await screen.findByText('PubMed does not know this heading')).toBeInTheDocument();
    expect(screen.queryByText("Not in PubMed's phrase index")).toBeNull();
  });

  it('a term not counted is marked, never zero', async () => {
    const {pubmed} = start(blocksStrategy(word('asthma'), word('sepsis')), (p) => {
      p.countOf = (term) => (term === 'sepsis' ? termCount({status: 'not_counted', count: null}) : termCount());
    });
    expect(await within(await waitFor(() => row('sepsis'))).findByText('Not counted')).toBeInTheDocument();
    expect(within(row('sepsis')).queryByText('0')).toBeNull();
    pubmed.countOf = () => termCount({count: 7});
    await press('Count again');
    expect(await within(row('sepsis')).findByText('7')).toBeInTheDocument();
    expect(pubmed.counted).toEqual([['asthma', 'sepsis'], ['sepsis']]);
    expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  });

  it('a counts call that fails marks its terms', async () => {
    start(blocksStrategy(word('asthma')), (p) => (p.countsFail = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
    expect(await screen.findByText('Not counted')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Count again'})).toBeInTheDocument();
  });

  it.each([
    ['manager', true],
    ['reviewer', false],
  ])('the pane checks and shows records, and offers no run: %s', async (_, can_edit) => {
    const sent: string[] = [];
    const hear = ({request}: {request: Request}) => void (request.url.endsWith('/searches/pubmed') && sent.push(request.url));
    server.events.on('request:start', hear);
    onTestFinished(() => server.events.removeListener('request:start', hear));
    const {pubmed} = start(textStrategy(), undefined, {read: (stored) => ({...stored, can_edit})});
    const pane = within(await screen.findByRole('complementary'));
    await pane.findByText(sentence(/^812 records on/));
    expect(pubmed.checks).toEqual(['asthma']);
    await userEvent.click(pane.getByRole('button', {name: 'Best match'}));
    expect((await within(pane.getByRole('region', {name: 'Look at some records'})).findAllByRole('listitem')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', {name: /^(Run|Log it as zero)/})).toBeNull();
    // Save to protocol is the one filled button, for who can press it.
    const filled = screen.getAllByRole('button').filter((one) => one.classList.contains('bg-primary'));
    expect(filled.map((one) => one.textContent)).toEqual(can_edit ? ['Save to protocol'] : []);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a pasted query', textStrategy()],
    ['a strategy in blocks', blocksStrategy(word('asthma'))],
  ])('above 9,999 it says where to run it in parts, and says nothing of dates: %s', async (_, document) => {
    start(document, (p) => (p.answer = () => checkRead({count: 23_713})));
    const pane = within(await screen.findByRole('complementary'));
    expect(await pane.findByText(sentence(/^23,713 records on/))).toBeInTheDocument();
    expect(
      pane.getByText('PubMed gives at most 9,999 records of one search. Sources, in Articles, can run it in parts.'),
    ).toBeInTheDocument();
    expect(pane.queryByText(/\[dp\]|publication date|One search can bring in/)).toBeNull();
  });

  it('the PubMed notice names showing records', async () => {
    start();
    expect(screen.queryByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toBeNull();
    expect(await screen.findByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toBeInTheDocument();
    expect(screen.getByText(/^Checking or showing records sends this text to PubMed, at the U\.S\. National Library of Medicine\./)).toBeInTheDocument();
    expect(screen.getByText(/Data from PubMed/)).toBeInTheDocument();
  });

  it('a strategy in concepts is titled by them', async () => {
    start(blocksStrategy(word('asthma')));
    expect(await screen.findByRole('heading', {name: 'Your concepts'})).toBeInTheDocument();
  });

  it('in two columns the pane is never taller than the view, and scrolls by itself', async () => {
    start();
    expect(await screen.findByRole('complementary')).toHaveClass(
      '@[56rem]/strategy:max-h-[calc(100cqh-1rem)]',
      '@[56rem]/strategy:overflow-y-auto',
    );
  });
});
