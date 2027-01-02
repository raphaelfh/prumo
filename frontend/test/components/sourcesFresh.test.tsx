/** A run from PubMed's row stands on what the protocol and the searches say now, not on what was read before. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {focusManager, QueryClient} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {readAgain} from '@/hooks/search/useFreshSources';
import {searchesQueryOptions} from '@/hooks/search/useSearches';
import type {SearchRow} from '@/services/searchService';
import {inPubmed, protocolHolding, pubmedRow, QUERY, RUN, runReady, serveRuns, settle} from '@/test/helpers/pubmedRow';
import {
  checkRead,
  clickTwice,
  lostAnswer,
  refusal,
  renderSearch,
  SEARCHES_URL,
  searchRow,
  servePubmed,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const UNREAD = {
  protocol: 'Could not read the protocol. Nothing runs until it is read.',
  searches: 'Could not read the searches. Nothing runs until they are read.',
  both: 'Could not read the protocol and the searches. Nothing runs until both are read.',
};
const theirs = searchRow({id: 'theirs', source: 'pubmed', query_origin: 'run_here', query_text: QUERY});

function start(rows: SearchRow[] = []) {
  const protocol = protocolHolding();
  const pubmed = servePubmed();
  const runs = serveRuns();
  const served = {rows};
  const list = serveSearches(() => served.rows);
  serveStrategy(null);
  renderSearch(undefined, {protocol});
  return {protocol, pubmed, runs, served, list};
}
type Served = ReturnType<typeof start>;

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const lookAway = async () => act(() => focusManager.setFocused(false));
const lookAgain = async () => act(() => focusManager.setFocused(true));
/** Keeps the next answers of the protocol's query back. */
function holdProtocol({protocol}: Served): () => void {
  let open = () => {};
  protocol.query.hold = new Promise<void>((resolve) => (open = resolve));
  return () => {
    protocol.query.hold = null;
    open();
  };
}
const HOLDS = {protocol: holdProtocol, searches: ({list}: Served) => list.hold()};
const FAILS = {
  protocol: ({protocol}: Served, fail: (() => Response) | null) => void (protocol.query.fail = fail),
  searches: ({list}: Served, fail: (() => Response) | null) => void (list.fail = fail),
  both: ({protocol, list}: Served, fail: (() => Response) | null) => void (protocol.query.fail = list.fail = fail),
};
const UNREADABLE = ['protocol', 'searches', 'both'] as const;
const newVersion = ({protocol, pubmed}: Served) => {
  protocol.query.read = {...protocol.query.read, query_text: 'new[tiab]', strategy_version: 5, saved_at: '2026-12-26T12:00:00Z'};
  pubmed.answer = (query) => checkRead({count: query === 'new[tiab]' ? 40 : 812});
};

afterEach(() => focusManager.setFocused(undefined));

describe('when both are read again', () => {
  /** `before` starts it; what is read once `happens` begins is read because of it. */
  const OCCASIONS: Record<string, {before: (served: Served) => Promise<unknown>; happens: (served: Served) => Promise<unknown>; sent: number}> = {
    'the return from Articles': {before: () => press('Articles view'), happens: () => press('Sources view'), sent: 0},
    'a window focus': {before: lookAway, happens: lookAgain, sent: 0},
    'a refused run': {
      before: async ({runs}) => {
        runs.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
        letGo = runs.hold();
        await userEvent.click(await runReady());
        await waitFor(() => expect(runs.bodies).toHaveLength(1));
      },
      happens: async () => letGo(),
      sent: 1,
    },
  };
  let letGo = () => {};
  const cases = Object.keys(OCCASIONS).flatMap((name) => (['protocol', 'searches'] as const).map((held) => [name, held] as const));

  it.each(cases)('on %s both are asked again, and Run is off until both have answered (%s last)', async (name, held) => {
    const {before, happens, sent} = OCCASIONS[name];
    const served = start();
    await runReady();
    await before(served);
    const [reads, lists] = [served.protocol.query.gets, served.list.count];
    const release = HOLDS[held](served);
    await happens(served);
    // Off in the first frame already, and for as long as one of the two is out.
    const staysOff = async () => {
      for (const run of (await inPubmed()).getAllByRole('button', {name: /^Run/})) {
        expect(run).toHaveAttribute('aria-disabled', 'true');
        await userEvent.click(run);
      }
    };
    await staysOff();
    await waitFor(() => expect(served.list.count).toBeGreaterThan(lists));
    await settle();
    await staysOff();
    release();
    await runReady();
    expect(served.protocol.query.gets).toBeGreaterThan(reads);
    expect(served.runs.bodies).toHaveLength(sent);
  });

  it('asked twice, what the first asking was still waiting for does not turn Run on', async () => {
    const served = start();
    await runReady();
    await lookAway();
    const releaseList = served.list.hold();
    const reads = served.protocol.query.gets;
    await lookAgain();
    await waitFor(() => expect(served.protocol.query.gets).toBeGreaterThan(reads));
    await settle();
    const releaseProtocol = holdProtocol(served);
    await lookAway();
    await lookAgain();
    await settle();
    releaseList();
    await settle();
    expect((await inPubmed()).getByRole('button', {name: RUN})).toHaveAttribute('aria-disabled', 'true');
    releaseProtocol();
    await runReady();
  });

  it('a colleague ran PubMed while Articles was shown: on return no run is offered', async () => {
    const {served, runs} = start();
    await runReady();
    await press('Articles view');
    served.rows = [theirs];
    await press('Sources view');
    await waitFor(() => expect(document.querySelector('[data-search-id="theirs"]')).not.toBeNull());
    await settle();
    expect((await inPubmed()).queryByRole('button', {name: /^Run and|^Run the/})).toBeNull();
    expect(runs.bodies).toHaveLength(0);
  });

  it.each([
    ['the run was saved', undefined],
    ['the answer was lost', lostAnswer],
  ])('%s but the list could not be read again: Run stays off until it is read', async (_, answer) => {
    const served = start();
    const run = await runReady();
    if (answer) served.runs.answer = answer;
    const release = served.runs.hold();
    await userEvent.click(run);
    await waitFor(() => expect(served.runs.bodies).toHaveLength(1));
    served.list.fail = lostAnswer;
    release();
    const row = await inPubmed();
    expect(await row.findByText(UNREAD.searches)).toBeInTheDocument();
    await settle();
    for (const button of row.queryAllByRole('button', {name: /^Run/})) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(button);
    }
    served.list.fail = null;
    served.served.rows = [theirs];
    await userEvent.click(row.getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(document.querySelector('[data-search-id="theirs"]')).not.toBeNull());
    expect((await inPubmed()).queryByRole('button', {name: /^Run and/})).toBeNull();
    expect(served.runs.bodies).toHaveLength(1);
  });

  it('polling another import turns nothing off', async () => {
    const importing = searchRow({
      id: 'embase',
      import_run: {sync_run_id: 'r9', status: 'running', error_code: null, done: 1, total: 9, can_retry: false},
    });
    const {list} = start([importing]);
    const run = await runReady();
    const release = list.hold();
    const before = list.count;
    await waitFor(() => expect(list.count).toBeGreaterThan(before), {timeout: 4500});
    await settle();
    expect(run).toHaveAttribute('aria-disabled', 'false');
    release();
  }, 10_000);
});

describe('the press', () => {
  it('a colleague ran it between the read and the press: nothing is sent, the row shows that run and says why', async () => {
    const {served, runs} = start();
    const run = await runReady();
    served.rows = [theirs];
    await userEvent.click(run);
    const row = await inPubmed();
    expect(await row.findByText('PubMed was searched meanwhile. Nothing was run.')).toBeInTheDocument();
    expect(row.getByRole('status')).toHaveTextContent('PubMed was searched meanwhile. Nothing was run.');
    const newest = document.querySelector('[data-search-id="theirs"]');
    expect(await pubmedRow()).toContainElement(newest as HTMLElement);
    await waitFor(() => expect(newest).toHaveFocus());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(runs.bodies).toHaveLength(0);
  });

  it('the protocol was saved meanwhile: nothing is sent, and the row says why', async () => {
    const served = start();
    const run = await runReady();
    newVersion(served);
    await userEvent.click(run);
    const row = await inPubmed();
    expect(await row.findByText(/^The query changed before this run\. Nothing was run\./)).toBeInTheDocument();
    expect(served.runs.bodies).toHaveLength(0);
    await userEvent.click(await runReady('Run and import 40 records'));
    await waitFor(() => expect(served.runs.bodies).toMatchObject([{query_text: 'new[tiab]', strategy_version: 5}]));
  });

  it('nothing was sent, and Articles is shown by then: one toast, and nothing on return', async () => {
    const said = vi.spyOn(toast, 'error');
    const served = start();
    const run = await runReady();
    newVersion(served);
    const release = holdProtocol(served);
    await userEvent.click(run);
    await press('Articles view');
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await press('Sources view');
    await runReady('Run and import 40 records');
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0][0]).toContain('The query changed before this run. Nothing was run.');
    expect(screen.queryByText(/^The query changed before this run/)).toBeNull();
    expect(served.runs.bodies).toHaveLength(0);
    said.mockRestore();
  });

  it('the same text under a newer version runs, with the newer version', async () => {
    const {protocol, runs} = start();
    const run = await runReady();
    protocol.query.read = {...protocol.query.read, strategy_version: 9};
    await userEvent.click(run);
    await waitFor(() => expect(runs.bodies).toMatchObject([{query_text: QUERY, strategy_version: 9}]));
  });

  it.each(UNREADABLE)(
    'not read at the press (%s): nothing is sent, Try again reads both and runs nothing',
    async (which) => {
      const served = start();
      const run = await runReady();
      FAILS[which](served, lostAnswer);
      await userEvent.click(run);
      const row = await inPubmed();
      expect(await row.findByText(UNREAD[which], {}, {timeout: 4000})).toBeInTheDocument();
      expect(row.getByRole('status')).toHaveTextContent(UNREAD[which]);
      expect(row.getByRole('button', {name: RUN})).toHaveAttribute('aria-disabled', 'true');
      expect(row.getByRole('button', {name: RUN})).toHaveAccessibleDescription(new RegExp(UNREAD[which].slice(0, 30)));
      FAILS[which](served, null);
      const [reads, lists] = [served.protocol.query.gets, served.list.count];
      await userEvent.click(row.getByRole('button', {name: 'Try again'}));
      await runReady();
      expect(row.queryByText(UNREAD[which])).toBeNull();
      expect(served.protocol.query.gets).toBeGreaterThan(reads);
      expect(served.list.count).toBeGreaterThan(lists);
      expect(document.activeElement).not.toBe(document.body);
      expect(served.runs.bodies).toHaveLength(0);
    },
    10_000,
  );

  it.each(UNREADABLE)(
    'not read at the press (%s), and Articles is shown by then: one toast that names it alone',
    async (which) => {
      const said = vi.spyOn(toast, 'error');
      const served = start();
      const run = await runReady();
      const release = holdProtocol(served);
      FAILS[which](served, lostAnswer);
      await userEvent.click(run);
      await press('Articles view');
      release();
      await waitFor(() => expect(said).toHaveBeenCalled());
      expect(said.mock.calls.map(([message]) => message)).toEqual([`Your PubMed search: ${UNREAD[which]}`]);
      FAILS[which](served, null);
      await press('Sources view');
      await runReady();
      expect(screen.queryByText(/^Could not read/)).toBeNull();
      expect(said).toHaveBeenCalledTimes(1);
      expect(served.runs.bodies).toHaveLength(0);
      said.mockRestore();
    },
    10_000,
  );

  it('two presses in one tick make one run', async () => {
    const {protocol, list, runs} = start();
    const run = await runReady();
    const release = runs.hold();
    const [reads, lists] = [protocol.query.gets, list.count];
    await clickTwice(run);
    await waitFor(() => expect(runs.bodies).toHaveLength(1));
    expect([protocol.query.gets - reads, list.count - lists]).toEqual([1, 1]);
    release();
    await settle();
    expect(runs.bodies).toHaveLength(1);
  });

  it('an answer older than the press is not used', async () => {
    const protocol = protocolHolding();
    let asked = 0;
    let letOld = () => {};
    const old = new Promise<void>((resolve) => (letOld = resolve));
    server.use(
      ...protocol.handlers,
      http.get(SEARCHES_URL, async () => {
        asked += 1;
        const searches = asked === 1 ? [] : [theirs];
        if (asked === 1) await old;
        return HttpResponse.json({ok: true, data: {searches, can_review: true, compared_with: null, unnamed_files: [], unnamed_records: 0}});
      }),
    );
    const client = new QueryClient();
    // A poll is on its way with the list of before.
    void client.prefetchQuery(searchesQueryOptions('p1'));
    await waitFor(() => expect(asked).toBe(1));
    const now = readAgain(client, 'p1');
    await settle();
    letOld();
    expect(await now).toMatchObject({searches: [{id: 'theirs'}], read: {query_text: QUERY}});
  });
});

it('the protocol cannot be read at all: the rows stay, nothing runs, no line on a difference', async () => {
  const protocol = protocolHolding();
  protocol.query.fail = lostAnswer;
  servePubmed();
  const runs = serveRuns();
  serveSearches(() => [searchRow()]);
  const stored = serveStrategy(strategyRead(textStrategy('asthma[tiab]')));
  renderSearch(undefined, {protocol});
  const alert = await screen.findByText(UNREAD.protocol, {}, {timeout: 4000});
  expect(within(await screen.findByRole('region', {name: 'Databases'})).getByText('Embase')).toBeInTheDocument();
  expect(stored.gets).toBeGreaterThan(0);
  // The strategy was read: it gives PubMed its row.
  expect(await pubmedRow()).toBeInTheDocument();
  expect(screen.queryByText(/^The strategy in Search is different/)).toBeNull();
  expect(alert).toBeInTheDocument();
  expect(runs.bodies).toHaveLength(0);
}, 10_000);
