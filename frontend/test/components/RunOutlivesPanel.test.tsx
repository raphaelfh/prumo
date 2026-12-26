/** A run goes on when its panel closes or the other view is on screen: how it ended is told, and nobody is moved. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  blocksStrategy,
  LIST_PATH,
  lostAnswer,
  refusal,
  REGISTER_PATH,
  renderSearch,
  RUN_URL,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const TITLE = 'Search ClinicalTrials.gov';
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const press = (name: string | RegExp) => userEvent.click(button(name));
const param = (name: string) => new URLSearchParams(window.location.search).get(name);
const noPanel = () => waitFor(() => expect(screen.queryByRole('heading', {name: TITLE})).toBeNull());
const newRow = () => document.querySelector('[data-search-id="new"]');

function setUp() {
  servePubmed();
  const register = serveRegister();
  serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  let rows = [searchRow()];
  serveSearches(() => rows);
  const saved = () => {
    rows = [searchRow({id: 'new', source: 'clinicaltrials', kind: 'register'}), searchRow()];
  };
  return {register, saved};
}

/** Checks the one concept and presses Run; its answer waits for what this returns. */
async function runHeld(register: ReturnType<typeof serveRegister>) {
  renderSearch(REGISTER_PATH);
  await userEvent.click(await screen.findByRole('checkbox', {name: 'Population'}));
  await press('Check');
  await screen.findByText('1,410 studies');
  const release = register.hold('run');
  await press('Run');
  await screen.findByRole('button', {name: 'Running'});
  await waitFor(() => expect(register.runs).toHaveLength(1));
  return release;
}

describe('a register run whose panel was closed', () => {
  it('is still running in the panel opened again, which sends no second one', async () => {
    const {register, saved} = setUp();
    const release = await runHeld(register);
    await press('Close');
    await noPanel();
    await press(TITLE);
    await userEvent.click(await screen.findByRole('checkbox', {name: 'Population'}));
    await userEvent.click(button('Check'));
    expect(button('Running')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button('Running'));
    saved();
    release();
    await waitFor(() => expect(newRow()).toHaveFocus());
    await noPanel();
    expect(register.runs).toHaveLength(1);
    expect(register.checks).toHaveLength(1);
  });

  it.each([
    ['refused', () => refusal(502, 'EXTERNAL_SERVICE_ERROR'), 'ClinicalTrials.gov did not answer. Nothing was saved.'],
    ['refused by the quota', () => refusal(429, 'RATE_LIMITED'), 'Your ClinicalTrials.gov search: Too many requests.'],
    ['lost', lostAnswer, 'The search may have been saved'],
  ])('is told in Sources when it is %s', async (_, answer, message) => {
    const {register} = setUp();
    register.started = answer;
    const release = await runHeld(register);
    await press('Close');
    await noPanel();
    expect(screen.queryByRole('alert')).toBeNull();
    release();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('leaves the panel opened since as it is, and says that the import did not start', async () => {
    const {register, saved} = setUp();
    register.started = () => searchStarted({sync_run_id: null, import_status: 'failed'});
    const release = await runHeld(register);
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: 'Log a search I already ran'}));
    const log = await screen.findByRole('region', {name: 'Log a search I already ran'});
    await userEvent.click(within(log).getByRole('combobox', {name: 'Where the records came from'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Embase'}));
    const focused = document.activeElement;
    saved();
    release();
    expect(await screen.findByText(/The search is saved/)).toBeInTheDocument();
    await waitFor(() => expect(newRow()).not.toBeNull());
    expect(log).toBeInTheDocument();
    expect(within(log).getByRole('combobox', {name: 'Where the records came from'})).toHaveTextContent('Embase');
    expect(param('searchPanel')).toBe('log');
    expect(document.activeElement).toBe(focused);
  });

  it('is not told again after the panel already said it', async () => {
    const {register} = setUp();
    register.started = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    const release = await runHeld(register);
    release();
    await screen.findByRole('alert');
    await waitFor(() => expect(button('Run')).toHaveAttribute('aria-disabled', 'false'));
    await press('Close');
    await noPanel();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a run that ends while the Strategy view is on screen', () => {
  /** Still in Strategy; the row waits for the person to come back. */
  async function staysInStrategy() {
    await waitFor(() => expect(newRow()).not.toBeNull());
    await waitFor(() => expect(param('searchPanel')).toBeNull());
    expect(param('searchTab')).toBe('strategy');
    await press('Sources view');
    await waitFor(() => expect(newRow()).toHaveFocus());
  }

  it('moves nobody: on ClinicalTrials.gov', async () => {
    const {register, saved} = setUp();
    const release = await runHeld(register);
    await press('Strategy view');
    saved();
    release();
    await staysInStrategy();
  });

  it('moves nobody: a pasted PubMed query', async () => {
    const {saved} = setUp();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(RUN_URL, async () => {
        await gate;
        return HttpResponse.json({ok: true, data: searchStarted()}, {status: 202});
      }),
    );
    renderSearch(`${LIST_PATH}&searchPanel=paste`);
    await userEvent.type(await screen.findByRole('textbox', {name: 'PubMed query'}), 'asthma');
    await press('Check on PubMed');
    await userEvent.click(await screen.findByRole('button', {name: /Run and import/}));
    await press('Strategy view');
    saved();
    release();
    await staysInStrategy();
  });
});
