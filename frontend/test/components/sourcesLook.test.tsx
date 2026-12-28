/** What a look at Sources in the browser found: a number with its subject, one place per message, and where the focus goes. */
import {render, screen, waitFor, within} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useNavigate} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {SearchSection} from '@/components/search/SearchSection';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {localToday} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';
import {inPubmed, protocolHolding, runReady, serveRuns} from '@/test/helpers/pubmedRow';
import {
  addSearch,
  checkRead,
  LIST_PATH,
  lostAnswer,
  renderSearch,
  rowAction,
  searchRow,
  servePubmed,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const PRIVACY = /^Checking or running sends this text to PubMed/;
const working = strategyRead(textStrategy('asthma[tiab]'), 7);
const typedByHand = () => protocolHolding({origin: 'typed', protocol_text: 'by hand', query_text: null, strategy_version: null});
const live = (over: Partial<SearchRow> = {}) =>
  searchRow({id: 'run', source: 'pubmed', query_text: 'old', query_origin: 'run_here', ...over});

interface Start {
  path?: string;
  protocol?: ReturnType<typeof protocolHolding>;
  strategy?: typeof working | null;
  rows?: SearchRow[];
  count?: number;
}
function start({path, protocol = protocolHolding(), strategy = null, rows = [], count = 812}: Start = {}) {
  const pubmed = servePubmed();
  pubmed.answer = () => checkRead({count});
  serveRuns();
  serveSearches(() => rows);
  serveStrategy(strategy);
  return renderSearch(path, {protocol});
}

describe('the count of what is on offer', () => {
  it('of the strategy in Search says whose it is, before a text typed by hand is named', async () => {
    start({protocol: typedByHand(), strategy: working});
    await runReady();
    const row = await inPubmed();
    const count = row.getByText('Strategy in Search: 812 records');
    expect(count).toBeVisible();
    const typed = row.getByText("The protocol's text was typed by hand");
    expect(count.compareDocumentPosition(typed)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The sentence and the button it is about are one line, apart from the run.
    expect(within(typed.parentElement!).getAllByRole('button').map((one) => one.textContent)).toEqual([
      'Check it as a PubMed query',
    ]);
  });

  it("of the protocol's query is seen once, on Run, and still read out", async () => {
    start();
    await runReady();
    expect((await inPubmed()).getByText('812 records')).toHaveClass('sr-only');
  });
});

describe('while the paste panel is open', () => {
  it('the row offers no second Run and says the privacy line no second time; closed, both are back', async () => {
    start();
    await runReady();
    await addSearch('Paste a PubMed query');
    const row = await inPubmed();
    expect(row.queryByRole('button', {name: /^Run/})).toBeNull();
    expect(row.getByText('812 records')).not.toHaveClass('sr-only');
    expect(screen.getAllByText(PRIVACY)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    await runReady();
    expect(screen.getAllByText(PRIVACY)).toHaveLength(1);
  });
});

describe('too many records', () => {
  it('Split is the filled button, and Run beside it is off and not filled', async () => {
    start({count: 12_000});
    const row = await inPubmed();
    const split = await row.findByRole('button', {name: 'Split and run in parts'});
    expect(split).toHaveClass('bg-primary');
    const run = row.getByRole('button', {name: /^Run/});
    expect(run).not.toHaveClass('bg-primary');
    expect(run).toHaveAttribute('aria-disabled', 'true');
  });

  it('the box is named by the split and gives its advice once, also after its check', async () => {
    start({count: 12_000});
    await userEvent.click(await (await inPubmed()).findByRole('button', {name: 'Split and run in parts'}));
    const panel = within(await screen.findByRole('region', {name: 'Split and run in parts'}));
    await userEvent.click(panel.getByRole('button', {name: 'Check on PubMed'}));
    expect(await panel.findByText(/^PubMed found 12,000 records/)).toBeInTheDocument();
    expect(panel.getAllByText(/Split it by publication date/)).toHaveLength(1);
  });

  it('after a reload, which drops its text, the box is not opened empty and the row offers Split again', async () => {
    const page = start({count: 12_000});
    const split = async () => userEvent.click(await (await inPubmed()).findByRole('button', {name: 'Split and run in parts'}));
    await split();
    const box = () => screen.findByRole('textbox', {name: 'PubMed query'});
    // Emptied by the person, it is still the open one.
    await userEvent.clear(await box());
    expect(await box()).toHaveValue('');
    const {pathname, search} = window.location;
    page.unmount();
    start({count: 12_000, path: pathname + search});
    await (await inPubmed()).findByRole('button', {name: 'Split and run in parts'});
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
    await waitFor(() => expect(window.location.search).not.toContain('searchPanel'));
    await split();
    expect(await box()).not.toHaveValue('');
    expect(screen.getByRole('region', {name: 'Split and run in parts'})).toBeInTheDocument();
  });
});

it.each([
  ['Update search', 'Update search'],
  ['Repeat the exact query', 'Repeat the exact query'],
])('%s names the box it opens', async (action, title) => {
  start({rows: [live()]});
  await waitFor(() => expect(document.querySelector('[data-search-id="run"]')).not.toBeNull());
  await rowAction(action, 'run');
  expect(await screen.findByRole('region', {name: title})).toBeInTheDocument();
  expect(screen.queryByRole('region', {name: 'Paste a PubMed query'})).toBeNull();
});

it('a search of this month says its date once', async () => {
  start({rows: [live({searched_on: localToday()})]});
  await waitFor(() => expect(document.querySelector('[data-search-id="run"]')).not.toBeNull());
  expect(screen.queryByText(/Last searched/)).toBeNull();
});

it('a long name can be read whole where it is cut', async () => {
  const name = 'Cumulative Index to Nursing and Allied Health Literature';
  start({rows: [searchRow({source: 'other', source_label: name})]});
  expect(await screen.findByText(name)).toHaveAttribute('title', name);
});

describe('what could not be read', () => {
  const PROTOCOL = 'Could not read the protocol. Nothing runs until it is read.';
  const failing = () => {
    const protocol = protocolHolding();
    servePubmed();
    protocol.query.fail = lostAnswer;
    serveSearches(() => []);
    serveStrategy(working);
    renderSearch(undefined, {protocol});
  };

  it('is named alone, and no source is said to be not searched before the protocol was read', async () => {
    failing();
    expect(await screen.findByText(PROTOCOL, {}, {timeout: 4000})).toBeInTheDocument();
    expect(screen.getByText('WHO ICTRP')).toBeInTheDocument();
    expect(screen.queryByText('Not searched')).toBeNull();
  });
});

describe('the focus, on arrival', () => {
  function Go() {
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => void navigate(LIST_PATH, {state: {focusSources: true}})}>
          asked
        </button>
        <button type="button" onClick={() => void navigate(LIST_PATH)}>
          not asked
        </button>
      </>
    );
  }
  function arrive(initial: string | {pathname: string; search: string; state: object}) {
    servePubmed();
    serveSearches(() => []);
    serveStrategy(null);
    server.use(...protocolHolding().handlers);
    return render(
      <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
        <MemoryRouter initialEntries={[initial]}>
          <HeaderActionsProvider>
            <Go />
            <div data-testid="sources">
              <SearchSection projectId="p1" />
            </div>
          </HeaderActionsProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  const section = () => screen.getByTestId('sources').firstElementChild;

  it('a link that leads to Sources gives it the focus', async () => {
    arrive('/projects/p1');
    await userEvent.click(screen.getByRole('button', {name: 'asked'}));
    await waitFor(() => expect(section()).toHaveFocus());
  });

  it('the tab, a reload and Back leave the focus where it is', async () => {
    arrive({pathname: '/projects/p1', search: '?tab=articles&articlesTab=sources', state: {focusSources: true}});
    await screen.findByRole('region', {name: 'Databases'});
    expect(document.body).toHaveFocus();
    const tab = screen.getByRole('button', {name: 'not asked'});
    await userEvent.click(tab);
    expect(tab).toHaveFocus();
  });
});
