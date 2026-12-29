/** The articles a person already knows, and which of them the saved query finds. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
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
import {server} from '@/test/mocks/server';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {components} from '@/types/api/schema';

type ArticleRead = components['schemas']['KnownArticleRead'];

const KNOWN_URL = '*/api/v1/projects/:projectId/search-strategy/known-articles';

const pmid = (value: string) => ({kind: 'pmid', value}) as const;
const withKnown = (...values: string[]) =>
  ({...blocksStrategy(word('asthma')), known_articles: values.map(pmid)}) as StrategyDocument;

const [POPULATION] = (blocksStrategy(word('asthma')) as BlocksStrategy).concepts;
const withKnownOf = (concepts: BlocksStrategy['concepts'], ...values: string[]) =>
  ({...withKnown(...values), concepts}) as StrategyDocument;

const read = (value: string, over: Partial<ArticleRead> = {}): ArticleRead => ({
  kind: 'pmid',
  value,
  pmid: value,
  status: 'found',
  missed_by: [],
  missed_by_limits: false,
  ...over,
});

/** `answer`: the articles to report, or a `Response` sent as it is. */
function serveKnown(answer: () => ArticleRead[] | Response) {
  const api = {sent: [] as unknown[], answer};
  server.use(
    http.post(KNOWN_URL, async ({request}) => {
      api.sent.push(await request.json());
      const said = api.answer();
      return said instanceof Response
        ? said
        : HttpResponse.json({ok: true, data: {articles: said, checked_at: '2026-12-25T10:00:00Z'}});
    }),
  );
  return api;
}

function start(document: StrategyDocument, answer: () => ArticleRead[] | Response = () => []) {
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(document));
  const known = serveKnown(answer);
  servePubmed();
  renderSearch(STRATEGY_PATH);
  return {api, known};
}

const box = () => screen.findByRole('textbox', {name: 'Add a PMID or DOI'});
const check = () => screen.getByRole('button', {name: 'Check these articles'});
const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const row = (value: string) => within(screen.getByText(value, {selector: 'li span'}).closest('li')!);
/** What the row says of its article. */
const statusOf = (value: string) => screen.getByText(value, {selector: 'li span'}).nextElementSibling;
const pastTheSave = () => new Promise((resolve) => setTimeout(resolve, 1100));

describe('KnownArticles', () => {
  it('a known article is added once', async () => {
    const {api} = start(blocksStrategy(word('asthma')));
    await userEvent.type(await box(), 'https://doi.org/10.1056/ABC{Enter}');
    expect(await box()).toHaveValue('');
    await userEvent.type(await box(), '10.1056/abc{Enter}');
    expect(screen.getAllByText('10.1056/abc')).toHaveLength(1);
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({known_articles: [{kind: 'doi', value: '10.1056/abc'}]});
  });

  it('the status of an article goes under its identifier when the two do not fit', async () => {
    start(withKnown('31452104'));
    const value = await screen.findByText('31452104', {selector: 'li span'});
    expect(value).toHaveClass('min-w-0', 'grow');
    expect(value.parentElement).toHaveClass('flex-wrap', 'min-w-0');
  });

  it('words stay in the box and are not sent', async () => {
    const {api} = start(blocksStrategy(word('asthma')));
    await userEvent.type(await box(), 'a trial{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Write a PMID or a DOI.');
    expect(await box()).toHaveValue('a trial');
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it('removing an article takes it off', async () => {
    const {api} = start(withKnown('111'));
    await press('Remove 111');
    expect(await box()).toHaveFocus();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({known_articles: []});
  });

  it('found, missed by one concept, missed by the limits, not in PubMed', async () => {
    const {known} = start(withKnownOf([{...POPULATION, element: 'population'}], '111', '222', '333', '444'), () => [
      read('111'),
      read('222', {status: 'missed', missed_by: ['c1']}),
      read('333', {status: 'missed', missed_by_limits: true}),
      read('444', {status: 'not_in_pubmed'}),
    ]);
    await press('Check these articles');
    expect(await screen.findByText('1 of 4 found')).toBeInTheDocument();
    expect(row('111').getByText('Found')).toBeInTheDocument();
    expect(statusOf('222')).toHaveTextContent(/^Missed by 1Population$/);
    const number = row('222').getByText('1');
    expect(number).toHaveAttribute('aria-hidden', 'true');
    expect(number).toHaveClass('bg-pico-population-soft');
    expect(row('333').getByText('Missed because of the limits')).toBeInTheDocument();
    expect(row('444').getByText('Not found in PubMed')).toBeInTheDocument();
    expect(known.sent).toEqual([{strategy_version: 1}]);
  });

  it('missed by two concepts names both, each with its number', async () => {
    const concepts = [POPULATION, {...POPULATION, id: 'c2', name: 'Index'}, {...POPULATION, id: 'c3', name: 'Outcomes'}];
    // The order is that of the document, whatever the answer has.
    start(withKnownOf(concepts, '222'), () => [read('222', {status: 'missed', missed_by: ['c3', 'c1']})]);
    await press('Check these articles');
    expect(await screen.findByText('0 of 1 found')).toBeInTheDocument();
    expect(statusOf('222')).toHaveTextContent(/^Missed by 1Population, 3Outcomes$/);
  });

  it('a query with nothing to search is not tested, never none found', async () => {
    start(withKnown('111'), () => [read('111', {status: 'not_tested'})]);
    await press('Check these articles');
    await waitFor(() => expect(row('111').getByText('Not tested')).toBeInTheDocument());
    expect(screen.queryByText(/of 1 found/)).toBeNull();
  });

  it('without known articles it says not tested', async () => {
    start(blocksStrategy(word('asthma')));
    expect(await screen.findByText('Not tested')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'About Does it find your key articles?'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Check these articles'})).toBeNull();
  });

  it('after an edit the result is marked outdated', async () => {
    start(withKnown('111'), () => [read('111')]);
    await press('Check these articles');
    expect(await screen.findByText('1 of 1 found')).toBeInTheDocument();
    expect(screen.queryByText('The strategy changed after this check.')).toBeNull();
    await userEvent.type(await box(), '222{Enter}');
    expect(screen.getByText('The strategy changed after this check.')).toBeInTheDocument();
    await waitFor(() => expect(check()).toBeEnabled(), {timeout: 3000});
    expect(screen.getByText('The strategy changed after this check.')).toBeInTheDocument();
    expect(row('222').queryByText('Found')).toBeNull();
  });

  it('the check waits for the save', async () => {
    const {api, known} = start(withKnown('111'), () => [read('111'), read('222')]);
    await userEvent.type(await box(), '222{Enter}');
    expect(check()).toBeDisabled();
    expect(check()).toHaveAccessibleDescription('Save your changes first.');
    await waitFor(() => expect(check()).toBeEnabled(), {timeout: 3000});
    expect(api.puts).toHaveLength(1);
    await userEvent.click(check());
    expect(await screen.findByText('2 of 2 found')).toBeInTheDocument();
    expect(known.sent).toEqual([{strategy_version: 2}]);
  });

  it('PubMed is down: the articles stay and it can be tried again', async () => {
    const {known} = start(withKnown('111'), () => refusal(502, 'EXTERNAL_SERVICE_ERROR'));
    await press('Check these articles');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not checked: PubMed did not answer');
    expect(screen.getByText('111')).toBeInTheDocument();
    known.answer = () => [read('111')];
    await userEvent.click(check());
    expect(await screen.findByText('1 of 1 found')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a query PubMed would misread is refused in the words of the server', async () => {
    const message = 'The query has a quotation mark or a bracket that is not closed.';
    start(textStrategy('"asthma', {known_articles: [pmid('111')]}), () =>
      HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message}}, {status: 422}),
    );
    await press('Check these articles');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('a strategy changed meanwhile, by whoever it was, is told, and the new version is loaded', async () => {
    const {api} = start(withKnown('111'), () => {
      api.stored = strategyRead(withKnown('999'), 2);
      return refusal(409, 'STRATEGY_CHANGED');
    });
    await press('Check these articles');
    expect(await screen.findByText('999')).toBeInTheDocument();
    expect(screen.queryByText('111')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The strategy changed before this check. Nothing was checked.');
  });

  it('in text mode a missed article names no concept', async () => {
    start(textStrategy('asthma', {known_articles: [pmid('111')]}), () => [read('111', {status: 'missed'})]);
    await press('Check these articles');
    expect(await screen.findByText('0 of 1 found')).toBeInTheDocument();
    expect(row('111').getByText('Missed')).toBeInTheDocument();
    expect(screen.queryByText(/^Missed by/)).toBeNull();
  });
});
