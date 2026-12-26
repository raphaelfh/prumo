import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import type {BlocksStrategy, Term} from '@/lib/search/strategyDocument';
import {
  clickTwice,
  lostAnswer,
  refusal,
  registerCheck,
  REGISTER_PATH,
  renderSearch,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
  word,
  STRATEGY_URL,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const concept = (id: string, name: string, ...terms: Term[]) => ({id, name, element: null, terms});

const blocks = (...concepts: BlocksStrategy['concepts']) =>
  ({
    version: 1,
    mode: 'blocks',
    concepts,
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  }) as BlocksStrategy;

const DOCUMENT = blocks(
  concept('c1', 'Heart failure', word('heart failure')),
  concept('c2', 'Readmission', word('readmission')),
);

function setUp({document = DOCUMENT, canReview = true, rows = () => [searchRow()]} = {}) {
  const register = serveRegister();
  const strategy = serveStrategy(strategyRead(document), {canReview});
  const reads = serveSearches(rows, canReview);
  return {register, strategy, reads};
}

const heading = () => screen.findByRole('heading', {name: 'Search ClinicalTrials.gov'});
const panel = async () => (await heading()).closest('section') as HTMLElement;
const box = (name: string) => screen.findByRole('checkbox', {name});
const button = (name: string) => screen.getByRole('button', {name});
const press = (name: string) => userEvent.click(button(name));

async function pickBoth() {
  await userEvent.click(await box('Heart failure'));
  await userEvent.click(await box('Readmission'));
}

async function checkBoth() {
  await pickBoth();
  await press('Check');
  await screen.findByText('1,410 studies');
}

const refused = (status: number, code: string, details: object) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

const status = () => screen.getByText(/studies$|^1 study$/, {selector: 'p'}).closest('[role="status"]');

describe('RegisterPanel', () => {
  it('opening sends nothing to the register', async () => {
    const {register, strategy} = setUp();
    renderSearch(REGISTER_PATH);
    await box('Heart failure');
    expect(strategy.gets).toBeGreaterThan(0);
    expect([register.checks, register.asked, register.runs]).toEqual([[], [], []]);
  });

  it('names the receiver, the synonyms and the limits not used', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    await box('Heart failure');
    const inside = within(await panel());
    expect(
      inside.getByText(
        'Check and Run send the words of the concepts you pick to ClinicalTrials.gov, a service of the US National Library of Medicine.',
      ),
    ).toBeInTheDocument();
    expect(inside.getByText('ClinicalTrials.gov adds synonyms by itself, so its numbers differ from PubMed.')).toBeInTheDocument();
    expect(inside.getByText('The limits of your strategy are not used here.')).toBeInTheDocument();
    expect(inside.getByText('Concepts to search')).toBeInTheDocument();
    expect(inside.getByText('Fewer concepts find more studies.')).toBeInTheDocument();
    expect(inside.getByText('Data from ClinicalTrials.gov.')).toBeInTheDocument();
  });

  it('no concept is picked at first, and Check waits for one', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    expect(await box('Heart failure')).not.toBeChecked();
    expect(await box('Readmission')).not.toBeChecked();
    expect(button('Check')).toBeDisabled();
    expect(button('Run')).toBeDisabled();
    await userEvent.click(await box('Readmission'));
    expect(button('Check')).toBeEnabled();
    expect(button('Run')).toBeDisabled();
  });

  it('the count, then five words a call', async () => {
    const texts = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
    const {register} = setUp({document: blocks(concept('c1', 'Heart failure', ...texts.map(word)))});
    register.answer = () => registerCheck({words: texts.map((text) => ({concept_id: 'c1', text}))});
    const release = register.hold('words');
    renderSearch(REGISTER_PATH);
    await userEvent.click(await box('Heart failure'));
    await press('Check');
    await screen.findByText('1,410 studies');
    expect(register.checks).toEqual([{strategy_version: 1, concept_ids: ['c1']}]);
    await waitFor(() => expect(register.asked).toEqual([texts.slice(0, 5)]));
    // Run does not wait for the words.
    expect(button('Run')).toBeEnabled();
    release();
    await waitFor(() => expect(register.asked).toEqual([texts.slice(0, 5), texts.slice(5)]));
    await waitFor(() => expect(screen.getAllByText('40 studies')).toHaveLength(7));
    expect(button('Show the expression')).toBeInTheDocument();
    await press('Show the expression');
    expect(screen.getByText('("heart failure") AND ("readmission")')).toBeInTheDocument();
  });

  it('an unknown word is marked', async () => {
    const {register} = setUp();
    register.countOf = (text) => ({status: 'counted', count: text === 'readmission' ? 0 : 1});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(await screen.findByText('Not known there')).toBeInTheDocument();
    expect(screen.getByText('1 study')).toBeInTheDocument();
    expect(button('Run')).toBeEnabled();
  });

  it('a word with * is listed as not sent, with the way to write the full words', async () => {
    const {register} = setUp();
    register.answer = () => registerCheck({left_out: [{concept_id: 'c2', text: 'readmi*'}]});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(screen.getByText('Not sent: ClinicalTrials.gov reads whole words only and ignores *.')).toBeInTheDocument();
    expect(screen.getByText('readmi*')).toBeInTheDocument();
    await press('Write the full words in Strategy');
    expect(new URLSearchParams(window.location.search).get('searchTab')).toBe('strategy');
  });

  it('nearby words are told as a phrase', async () => {
    const {register} = setUp();
    register.answer = () => registerCheck({as_phrase: [{concept_id: 'c1', text: 'cardiac decompensation'}]});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(screen.getByText('Searched as a phrase, not as nearby words:')).toBeInTheDocument();
    expect(screen.getByText('cardiac decompensation')).toBeInTheDocument();
  });

  it('another pick makes the result outdated and stops the words still to ask', async () => {
    const texts = ['one', 'two', 'three', 'four', 'five', 'six'];
    const {register} = setUp();
    register.answer = () => registerCheck({words: texts.map((text) => ({concept_id: 'c1', text}))});
    const release = register.hold('words');
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await waitFor(() => expect(register.asked).toHaveLength(1));
    await userEvent.click(await box('Readmission'));
    expect(screen.getByText('Outdated. Check again.')).toBeInTheDocument();
    expect(button('Run')).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getAllByText('40 studies')).toHaveLength(5));
    expect(register.asked).toHaveLength(1);
    expect(screen.queryByRole('button', {name: 'Check the other words'})).toBeNull();
    // Back to the picks that were checked: the result stands again.
    await userEvent.click(await box('Readmission'));
    expect(screen.queryByText('Outdated. Check again.')).toBeNull();
    expect(button('Run')).toBeEnabled();
    await press('Check the other words');
    await waitFor(() => expect(register.asked[1]).toEqual(['six']));
  });

  it('closing the panel stops the words still to ask', async () => {
    const texts = ['one', 'two', 'three', 'four', 'five', 'six'];
    const {register} = setUp();
    register.answer = () => registerCheck({words: texts.map((text) => ({concept_id: 'c1', text}))});
    const release = register.hold('words');
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await waitFor(() => expect(register.asked).toHaveLength(1));
    await userEvent.click(within(await panel()).getByRole('button', {name: 'Close'}));
    expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull();
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(register.asked).toHaveLength(1);
  });

  it('a spent quota leaves words not checked and offers the rest', async () => {
    const texts = ['one', 'two', 'three', 'four', 'five', 'six'];
    const {register} = setUp();
    register.answer = () => registerCheck({words: texts.map((text) => ({concept_id: 'c1', text}))});
    register.countOf = (text) =>
      text === 'five' ? {status: 'not_counted', count: null} : {status: 'counted', count: 40};
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await screen.findByRole('button', {name: 'Check the other words'});
    expect(register.asked).toHaveLength(1);
    expect(screen.getAllByText('Not checked')).toHaveLength(2);
    expect(button('Run')).toBeEnabled();
    register.countOf = () => ({status: 'counted', count: 40});
    await press('Check the other words');
    await waitFor(() => expect(register.asked[1]).toEqual(['five', 'six']));
    await waitFor(() => expect(screen.queryByText('Not checked')).toBeNull());
    expect(screen.queryByRole('button', {name: 'Check the other words'})).toBeNull();
  });

  it.each([
    ['not_counted', 'Some words were not checked. Try again in a minute.'],
    ['failed', 'Some words were not checked: ClinicalTrials.gov did not answer. Try again.'],
  ] as const)('says why words were left when one is %s, until they are counted', async (stopped, line) => {
    const {register} = setUp();
    register.countOf = (text) =>
      text === 'readmission' ? {status: stopped, count: null} : {status: 'counted', count: 40};
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(await screen.findByText(line)).toHaveAttribute('role', 'status');
    expect(button('Check the other words')).toHaveAccessibleDescription(line);
    register.countOf = () => ({status: 'counted', count: 40});
    await press('Check the other words');
    await waitFor(() => expect(screen.queryByText(line)).toBeNull());
  });

  it('Check the other words keeps the focus while it asks, then gives it to the result', async () => {
    const {register} = setUp();
    register.countOf = () => ({status: 'not_counted', count: null});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    const rest = await screen.findByRole('button', {name: 'Check the other words'});
    register.countOf = () => ({status: 'counted', count: 40});
    const release = register.hold('words');
    rest.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(rest).toHaveAttribute('aria-disabled', 'true'));
    expect(rest).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    release();
    await waitFor(() => expect(rest).not.toBeInTheDocument());
    expect(status()).toHaveFocus();
    expect(register.asked).toHaveLength(2);
  });

  it('a check refused after the picks changed says nothing of the new picks', async () => {
    const {register} = setUp();
    register.answer = () =>
      refused(422, 'REGISTER_EXPRESSION_REFUSED', {reason: 'empty_concept', concept_id: 'c2'});
    const release = register.hold('check');
    renderSearch(REGISTER_PATH);
    await pickBoth();
    await press('Check');
    await userEvent.click(await box('Readmission'));
    release();
    await waitFor(() => expect(button('Check')).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('above 9,999 shows the count, closes Run and says how to narrow', async () => {
    const {register} = setUp();
    register.answer = () => registerCheck({count: 12000});
    renderSearch(REGISTER_PATH);
    await pickBoth();
    await press('Check');
    expect(await screen.findByText('12,000 studies')).toBeInTheDocument();
    expect(screen.getByText('ClinicalTrials.gov found 12,000 studies. One search can bring in 9,999.')).toBeInTheDocument();
    expect(screen.getByText('Pick one more concept, or use narrower words.')).toBeInTheDocument();
    expect(button('Run')).toBeDisabled();
  });

  it('a Run refused as too large names ClinicalTrials.gov, the count and the limit', async () => {
    const {register} = setUp();
    register.started = () => refused(422, 'SEARCH_TOO_LARGE', {count: 10400, limit: 9999});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await press('Run');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'ClinicalTrials.gov found 10,400 studies. One search can bring in 9,999. Pick one more concept, or use narrower words.',
    );
    expect(alert).not.toHaveTextContent('PubMed');
  });

  it('a Run refused as too large is over once other concepts are picked, also during the run', async () => {
    const {register} = setUp();
    register.started = () => refused(422, 'SEARCH_TOO_LARGE', {count: 10400, limit: 9999});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    const release = register.hold('run');
    await press('Run');
    await userEvent.click(await box('Readmission'));
    release();
    await waitFor(() => expect(button('Run')).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a Run refused as too large is over once the strategy is edited', async () => {
    servePubmed();
    const {register, strategy} = setUp();
    register.started = () => refused(422, 'SEARCH_TOO_LARGE', {count: 10400, limit: 9999});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await press('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('10,400 studies');
    await press('Strategy view');
    await userEvent.click(await screen.findByRole('button', {name: 'Remove readmission'}));
    await press('Sources view');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(strategy.stored?.row_version).toBe(2));
    await waitFor(() => expect(button('Check')).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Run pressed twice sends one request', async () => {
    const {register} = setUp();
    const release = register.hold('run');
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await clickTwice(button('Run'));
    expect(await screen.findByRole('button', {name: 'Running'})).toHaveAttribute('aria-disabled', 'true');
    release();
    await waitFor(() => expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull());
    expect(register.runs).toHaveLength(1);
    expect(register.runs[0]).toMatchObject({strategy_version: 1, concept_ids: ['c1', 'c2']});
    expect(register.runs[0].searched_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('after a run the panel closes and the new row has the focus', async () => {
    let rows = [searchRow()];
    const {register} = setUp({rows: () => rows});
    register.started = () => {
      rows = [searchRow({id: 'new', source: 'clinicaltrials', kind: 'register'}), ...rows];
      return searchStarted();
    };
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await press('Run');
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-search-id', 'new'));
    // The router takes the panel away in a render of its own, which may follow the focus.
    await waitFor(() => expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull());
    expect(new URLSearchParams(window.location.search).has('searchPanel')).toBe(false);
  });

  it('a run whose import did not start says that the search is saved', async () => {
    const {register} = setUp();
    register.started = () => searchStarted({sync_run_id: null, import_status: 'failed'});
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await press('Run');
    expect(await screen.findByText(/The search is saved/)).toBeInTheDocument();
  });

  it('a lost answer to Run says it may have been saved, and reads the list again', async () => {
    const {register, reads} = setUp();
    register.started = lostAnswer;
    renderSearch(REGISTER_PATH);
    await checkBoth();
    const before = reads.count;
    await press('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('The search may have been saved');
    await waitFor(() => expect(reads.count).toBeGreaterThan(before));
  });

  it('a lost answer to Check says not checked, and never that something was saved', async () => {
    const {register} = setUp();
    register.answer = lostAnswer;
    renderSearch(REGISTER_PATH);
    await pickBoth();
    await press('Check');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Not checked: no answer came back. Try again.');
    expect(alert).not.toHaveTextContent('saved');
    expect(button('Run')).toBeDisabled();
  });

  it('a lost answer to a word count says not checked and offers the words again', async () => {
    const {register} = setUp();
    register.wordsFail = lostAnswer;
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(await screen.findByRole('alert')).toHaveTextContent('Not checked: no answer came back. Try again.');
    expect(screen.getByRole('button', {name: 'Check the other words'})).toBeInTheDocument();
    expect(button('Run')).toBeEnabled();
  });

  it('while the strategy is read it shows a skeleton, not "Build a search first"', async () => {
    const {strategy} = setUp();
    const release = strategy.hold();
    renderSearch(REGISTER_PATH);
    await heading();
    expect(screen.getByTestId('strategy-skeleton')).toBeInTheDocument();
    expect(screen.queryByText(/Build a search first/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Check'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Run'})).toBeNull();
    expect(await heading()).toHaveFocus();
    release();
    expect(await box('Heart failure')).toBeInTheDocument();
    expect(screen.queryByTestId('strategy-skeleton')).toBeNull();
  });

  it('the result is a status and an error is an alert', async () => {
    const {register} = setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    expect(status()).not.toBeNull();
    register.started = () => refusal(409, 'CONFLICT');
    await press('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('CONFLICT');
  });

  it('opening puts the focus on the heading', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    const title = await heading();
    await box('Heart failure');
    expect(title).toHaveFocus();
    expect(title).toHaveAttribute('tabindex', '-1');
    expect(title.className).toContain('focus-visible:outline');
  });

  it('the register is down: nothing was saved', async () => {
    const {register} = setUp();
    register.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    renderSearch(REGISTER_PATH);
    await pickBoth();
    await press('Check');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'ClinicalTrials.gov did not answer. Nothing was saved. Try again.',
    );
  });

  it('a route the server does not have says not available', async () => {
    const {register} = setUp();
    // As the framework answers an unknown path: outside the envelope.
    register.answer = () => HttpResponse.json({detail: 'Not Found'}, {status: 404});
    renderSearch(REGISTER_PATH);
    await pickBoth();
    await press('Check');
    expect(await screen.findByRole('alert')).toHaveTextContent('Searching is not available now. Nothing was saved.');
  });

  it('a strategy not yet built leads to Build a search', async () => {
    const register = serveRegister();
    serveStrategy(null);
    serveSearches(() => []);
    renderSearch(REGISTER_PATH);
    expect(await screen.findByText('Build a search first. Its concepts are used here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Check'})).toBeNull();
    await userEvent.click(within(await panel()).getByRole('button', {name: 'Build a search'}));
    expect(new URLSearchParams(window.location.search).get('searchTab')).toBe('strategy');
    expect(register.checks).toEqual([]);
  });

  it('a text strategy needs concepts', async () => {
    serveRegister();
    serveStrategy(strategyRead(textStrategy()));
    serveSearches(() => []);
    renderSearch(REGISTER_PATH);
    expect(await screen.findByText(/Your strategy is a pasted query/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Run'})).toBeNull();
  });

  it('an unreadable strategy says what the Strategy view says', async () => {
    setUp();
    server.use(
      http.get(STRATEGY_URL, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'SERVICE_UNAVAILABLE', message: 'Saved by a newer prumo. Reload.'}},
          {status: 503},
        ),
      ),
    );
    renderSearch(REGISTER_PATH);
    expect(await screen.findByText('Saved by a newer prumo. Reload.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Check'})).toBeNull();
    expect(screen.queryByText(/Build a search first/)).toBeNull();
  });

  it('with unsaved changes both buttons are closed', async () => {
    const {register, strategy} = setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    // Written in the Strategy view, and its save is held back.
    const release = strategy.hold();
    await userEvent.click(button('Strategy view'));
    await userEvent.click((await screen.findAllByRole('button', {name: /Remove concept/}))[0]);
    await userEvent.click(button('Sources view'));
    expect(screen.getByText('Save your changes first.')).toBeInTheDocument();
    expect(button('Check')).toBeDisabled();
    expect(button('Run')).toBeDisabled();
    expect(register.runs).toEqual([]);
    release();
  });

  it('with a conflict of the strategy both buttons are closed', async () => {
    servePubmed();
    const {strategy} = setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    await press('Strategy view');
    const remove = await screen.findByRole('button', {name: 'Remove readmission'});
    strategy.stored = strategyRead(blocks(concept('c1', 'Heart failure', word('other'))), 2);
    await userEvent.click(remove);
    const dialog = await screen.findByRole('dialog', {}, {timeout: 3000});
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await press('Sources view');
    expect(within(await panel()).getByText('Save your changes first.')).toBeInTheDocument();
    expect(button('Check')).toBeDisabled();
    expect(button('Run')).toBeDisabled();
  });

  it.each(['is not answered yet', 'fails'])(
    'a run refused for a changed strategy outdates the result at once, while the new read %s',
    async (read) => {
      const {register, strategy} = setUp();
      register.started = () => refusal(409, 'STRATEGY_CHANGED');
      renderSearch(REGISTER_PATH);
      await checkBoth();
      let release = () => {};
      if (read === 'fails') server.use(http.get(STRATEGY_URL, lostAnswer));
      else release = strategy.hold();
      await press('Run');
      expect(await screen.findByText('Outdated. Check again.')).toBeInTheDocument();
      if (read === 'fails') {
        expect(await screen.findByRole('alert')).toHaveTextContent('The strategy was changed.');
      }
      expect(screen.getByRole('button', {name: /^Run/})).toBeDisabled();
      // Other picks and back: the version checked is still the old one.
      await userEvent.click(await box('Readmission'));
      await userEvent.click(await box('Readmission'));
      expect(screen.getByText('Outdated. Check again.')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /^Run/})).toBeDisabled();
      release();
    },
  );

  it('a check refused for a changed strategy leaves no result to run, and says so', async () => {
    const {register, strategy} = setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    register.answer = () => {
      strategy.stored = strategyRead(DOCUMENT, 2);
      return refusal(409, 'STRATEGY_CHANGED');
    };
    const gets = strategy.gets;
    await press('Check');
    expect(await screen.findByRole('alert')).toHaveTextContent('The strategy was changed.');
    expect(button('Run')).toBeDisabled();
    await waitFor(() => expect(strategy.gets).toBeGreaterThan(gets));
    expect(screen.queryByText('1,410 studies')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The strategy was changed.');
  });

  it('a strategy changed meanwhile is read again, outdates the result and keeps the ticks', async () => {
    const {register, strategy} = setUp();
    register.started = () => {
      strategy.stored = strategyRead(blocks(concept('c1', 'Heart failure', word('heart failure'))), 2);
      return refusal(409, 'STRATEGY_CHANGED');
    };
    renderSearch(REGISTER_PATH);
    await checkBoth();
    const gets = strategy.gets;
    await press('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The strategy was changed. Look at the concepts and check again.',
    );
    await waitFor(() => expect(screen.queryByRole('checkbox', {name: 'Readmission'})).toBeNull());
    expect(strategy.gets).toBeGreaterThan(gets);
    expect(await box('Heart failure')).toBeChecked();
    expect(screen.getByText('Outdated. Check again.')).toBeInTheDocument();
    expect(button('Run')).toBeDisabled();
    register.answer = () => registerCheck({words: []});
    await press('Check');
    await waitFor(() => expect(register.checks.at(-1)).toEqual({strategy_version: 2, concept_ids: ['c1']}));
  });

  it('a refused word is named from the draft', async () => {
    const {register} = setUp({document: blocks(concept('c1', 'Heart failure', word('a'), word('bad“word')))});
    register.answer = () =>
      refused(422, 'REGISTER_EXPRESSION_REFUSED', {reason: 'double_quote', concept_id: 'c1', term_index: 1});
    renderSearch(REGISTER_PATH);
    await userEvent.click(await box('Heart failure'));
    await press('Check');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '"bad“word" has a character that cannot be sent. Change it in Strategy.',
    );
  });

  it('a refused word is not named once the strategy has another version', async () => {
    servePubmed();
    const {register, strategy} = setUp({
      document: blocks(concept('c1', 'Heart failure', word('a'), word('bad“word'), word('good'))),
    });
    register.answer = () =>
      refused(422, 'REGISTER_EXPRESSION_REFUSED', {reason: 'double_quote', concept_id: 'c1', term_index: 1});
    renderSearch(REGISTER_PATH);
    await userEvent.click(await box('Heart failure'));
    await press('Check');
    expect(await screen.findByRole('alert')).toHaveTextContent('"bad“word" has a character');
    await press('Strategy view');
    await userEvent.click(await screen.findByRole('button', {name: 'Remove bad“word'}));
    await press('Sources view');
    await waitFor(() => expect(strategy.stored?.row_version).toBe(2));
    // `good` has taken the place of the refused word.
    await waitFor(() => expect(button('Check')).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refused Run says nothing of a strategy being edited', async () => {
    servePubmed();
    const {register, strategy} = setUp({
      document: blocks(concept('c1', 'Heart failure', word('heart failure'), word('cardiac failure'))),
    });
    register.started = () =>
      refused(422, 'REGISTER_EXPRESSION_REFUSED', {reason: 'empty_concept', concept_id: 'c1'});
    renderSearch(REGISTER_PATH);
    await userEvent.click(await box('Heart failure'));
    await press('Check');
    await screen.findByText('1,410 studies');
    await press('Run');
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing can be sent for "Heart failure"');
    const release = strategy.hold();
    await press('Strategy view');
    await userEvent.click(await screen.findByRole('button', {name: 'Remove cardiac failure'}));
    await press('Sources view');
    const inside = within(await panel());
    expect(inside.getByText('Save your changes first.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    release();
    await waitFor(() => expect(inside.queryByText('Save your changes first.')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a viewer who opens the address gets no panel', async () => {
    const {register} = setUp({canReview: false});
    renderSearch(REGISTER_PATH);
    expect(await screen.findByText(/You can read the searches/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull();
    expect(register.checks).toEqual([]);
  });

  it('says that one register is not enough and opens the ICTRP log', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    await box('Heart failure');
    expect(
      screen.getByText('One register is not enough. Search WHO ICTRP on its own site too, then log it here.'),
    ).toBeInTheDocument();
    await press('Log a WHO ICTRP search');
    expect(await screen.findByRole('heading', {name: 'Log a search I already ran'})).toBeInTheDocument();
    expect(screen.getByRole('combobox', {name: 'Where the records came from'})).toHaveTextContent('ICTRP');
    expect(screen.getByRole('link', {name: /ICTRP database/})).toBeInTheDocument();
    expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull();
  });

  it('at 390 px it is one column', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    // jsdom lays nothing out: no class of the panel may make a second column, and its prose is bounded.
    const section = await panel();
    const classes = [section, ...section.querySelectorAll('*')].map((element) => element.getAttribute('class') ?? '');
    expect(classes.join(' ')).not.toMatch(/grid-cols-|columns-|min-w-\[/);
    expect(section.querySelector('p')?.closest('[class*="max-w-[36em]"]')).not.toBeNull();
    // A long word without spaces breaks instead of widening the page.
    expect(section).toHaveClass('wrap-anywhere');
  });

  it('nothing typed or picked goes to the URL or to storage', async () => {
    setUp();
    renderSearch(REGISTER_PATH);
    await checkBoth();
    const kept = JSON.stringify([
      window.location.href,
      window.history.state,
      {...window.localStorage},
      {...window.sessionStorage},
    ]);
    expect(kept).not.toMatch(/heart|readmission|c1|c2/i);
  });
});
