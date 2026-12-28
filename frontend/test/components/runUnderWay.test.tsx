/** A run under way belongs to the project, not to the page that sent it: who leaves and comes back finds it, and sends no second one. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import type {SearchRow, SearchStarted} from '@/services/searchService';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {inPubmed, protocolHolding, runReady, serveRuns, settle} from '@/test/helpers/pubmedRow';
import {
  addSearch,
  blocksStrategy,
  lostAnswer,
  refusal,
  renderSearch,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  word,
} from '@/test/helpers/searchHarness';

type Kind = 'row' | 'paste' | 'register';
const KINDS: Kind[] = ['row', 'paste', 'register'];

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const PASTE = 'Paste a PubMed query';
const REGISTER = 'Search ClinicalTrials.gov';
const paste = async () => within(await screen.findByRole('region', {name: PASTE}));
const register = async () => within(await screen.findByRole('region', {name: REGISTER}));

function start() {
  const protocol = protocolHolding({document: blocksStrategy(word('asthma'))});
  servePubmed();
  const served = {rows: [] as SearchRow[]};
  const list = serveSearches(() => served.rows);
  serveStrategy(null);
  const pubmed = serveRuns();
  const trials = serveRegister();
  renderSearch(undefined, {protocol});
  return {protocol, served, list, pubmed, trials};
}
type Served = ReturnType<typeof start>;

/** Up to a Run that can be pressed. */
const toRun: Record<Kind, () => Promise<HTMLElement>> = {
  row: () => runReady(),
  paste: async () => {
    await addSearch(PASTE);
    const panel = await paste();
    await userEvent.type(panel.getByRole('textbox', {name: 'PubMed query'}), 'wheeze');
    await userEvent.click(panel.getByRole('button', {name: 'Check on PubMed'}));
    return panel.findByRole('button', {name: /^Run and import/});
  },
  register: async () => {
    await addSearch(REGISTER);
    const panel = await register();
    await userEvent.click(await panel.findByRole('checkbox', {name: 'Population'}));
    await waitFor(() => expect(panel.getByRole('button', {name: 'Check'})).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.click(panel.getByRole('button', {name: 'Check'}));
    await panel.findByText('1,410 studies');
    return panel.getByRole('button', {name: 'Run'});
  },
};
/** Where the run is said to be under way, on return. */
const running: Record<Kind, () => Promise<HTMLElement>> = {
  row: async () => (await inPubmed()).findByRole('button', {name: 'Running...'}),
  paste: async () => {
    await addSearch(PASTE);
    return (await paste()).findByRole('button', {name: 'Running...'});
  },
  register: async () => {
    await addSearch(REGISTER);
    return (await register()).findByRole('button', {name: 'Running'});
  },
};
const sent = (kind: Kind, {pubmed, trials}: Served) => (kind === 'register' ? trials.runs : pubmed.bodies);

/** Sends it, its answer held, and leaves for PRISMA: Sources is gone. */
async function sendAndLeave(kind: Kind, answer: () => SearchStarted | Response) {
  const served = start();
  const run = await toRun[kind]();
  served.pubmed.answer = answer;
  served.trials.started = answer;
  const release = kind === 'register' ? served.trials.hold('run') : served.pubmed.hold();
  await userEvent.click(run);
  await waitFor(() => expect(sent(kind, served)).toHaveLength(1));
  await press('Go to PRISMA');
  await waitFor(() => expect(screen.queryByRole('heading', {name: 'Registers'})).toBeNull());
  return {...served, release};
}
const refused = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
const saved = () => searchStarted({count: 812});
const newRow = () => document.querySelector('[data-search-id="new"]');

let said: MockInstance<typeof toast.error>;
beforeEach(() => {
  said = vi.spyOn(toast, 'error');
  act(() => usePubmedImportRuns.getState().adoptOwner('ana'));
});
afterEach(() => {
  act(() => usePubmedImportRuns.getState().adoptOwner(null));
  vi.restoreAllMocks();
});

describe.each(KINDS)('a %s run, left and come back to before its answer', (kind) => {
  it('is said to be under way, is sent once, and ends as a saved search', async () => {
    const served = await sendAndLeave(kind, saved);
    await press('Sources view');
    const busy = await running[kind]();
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    await settle();
    await userEvent.click(busy);
    await settle();
    expect(sent(kind, served)).toHaveLength(1);
    served.served.rows = [searchRow({id: 'new', source: kind === 'register' ? 'clinicaltrials' : 'pubmed'})];
    served.release();
    await waitFor(() => expect(newRow()).not.toBeNull());
    await waitFor(() => expect(screen.queryByRole('button', {name: /^Running/})).toBeNull());
    expect(sent(kind, served)).toHaveLength(1);
    expect(said).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', refused, 'did not answer. Nothing was saved.'],
    ['lost', lostAnswer, 'The search may have been saved'],
  ])('%s: told once, both are read again, and it may be run again', async (_, answer, message) => {
    const served = await sendAndLeave(kind, answer);
    await press('Sources view');
    await running[kind]();
    await settle();
    const [reads, lists] = [served.protocol.query.gets, served.list.count];
    served.release();
    await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
    expect(said.mock.calls[0][0]).toContain(message);
    await waitFor(() => expect(screen.queryByRole('button', {name: /^Running/})).toBeNull());
    await waitFor(() => expect(served.protocol.query.gets).toBeGreaterThan(reads));
    expect(served.list.count).toBeGreaterThan(lists);
    expect(screen.queryByRole('alert')).toBeNull();
    if (kind === 'row') await userEvent.click(await runReady());
    if (kind === 'row') await waitFor(() => expect(sent(kind, served)).toHaveLength(2));
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('after a sign-out the next person is not told of it, and may run', async () => {
    const served = await sendAndLeave(kind, saved);
    act(() => usePubmedImportRuns.getState().adoptOwner('bia'));
    await press('Sources view');
    await runReady();
    // The answer to the earlier person ends nothing of this one's.
    const second = served.pubmed.hold();
    await userEvent.click(await runReady());
    await (await inPubmed()).findByRole('button', {name: 'Running...'});
    if (kind === 'register') served.release();
    await settle();
    expect((await inPubmed()).getByRole('button', {name: 'Running...'})).toBeInTheDocument();
    second();
    await waitFor(async () => expect((await inPubmed()).queryByRole('button', {name: 'Running...'})).toBeNull());
  });
});

it("while the row's run is under way the paste box sends none, and says why", async () => {
  const served = start();
  const run = await runReady();
  const release = served.pubmed.hold();
  await userEvent.click(run);
  await waitFor(() => expect(served.pubmed.bodies).toHaveLength(1));
  const pasted = await toRun.paste();
  expect(pasted).toHaveAttribute('aria-disabled', 'true');
  expect(pasted).toHaveAccessibleDescription('Running...');
  await userEvent.click(pasted);
  await settle();
  expect(served.pubmed.bodies).toHaveLength(1);
  release();
  await waitFor(() => expect(pasted).toHaveAttribute('aria-disabled', 'false'));
});

it('a pasted run left and come back to holds the row too', async () => {
  const served = await sendAndLeave('paste', saved);
  await press('Sources view');
  const run = await (await inPubmed()).findByRole('button', {name: /^Run and import/});
  await settle();
  expect(run).toHaveAttribute('aria-disabled', 'true');
  expect(run).toHaveAccessibleDescription(/Running/);
  await userEvent.click(run);
  await settle();
  expect(served.pubmed.bodies).toHaveLength(1);
  served.release();
  await runReady();
});

it('the store takes one run of a source at a time, and only the same sign-in ends it', () => {
  const {takeRun, endRun, signIn} = usePubmedImportRuns.getState();
  expect(takeRun('p1', 'pubmed', 'plan')).toBe(true);
  expect(takeRun('p1', 'pubmed', 'paste')).toBe(false);
  expect(takeRun('p1', 'clinicaltrials', 'register')).toBe(true);
  expect(takeRun('p2', 'pubmed', 'plan')).toBe(true);
  usePubmedImportRuns.getState().adoptOwner('bia');
  expect(usePubmedImportRuns.getState().underWay).toEqual({});
  expect(takeRun('p1', 'pubmed', 'plan')).toBe(true);
  endRun('p1', 'pubmed', signIn);
  expect(takeRun('p1', 'pubmed', 'plan')).toBe(false);
  endRun('p1', 'pubmed', usePubmedImportRuns.getState().signIn);
  expect(takeRun('p1', 'pubmed', 'plan')).toBe(true);
});
