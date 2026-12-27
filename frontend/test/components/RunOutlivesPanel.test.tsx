/** A run goes on when its panel closes or another view is on screen: how it ended is told, and nobody is moved. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  LIST_PATH,
  lostAnswer,
  refusal,
  REGISTER_PATH,
  renderSearch,
  RUN_URL,
  SEARCHES_URL,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {runReady, serveRuns} from '@/test/helpers/pubmedRow';
import {server} from '@/test/mocks/server';

const TITLE = 'Search ClinicalTrials.gov';
const LOG_TITLE = 'Log a search I already ran';
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const press = (name: string | RegExp) => userEvent.click(button(name));
const param = (name: string) => new URLSearchParams(window.location.search).get(name);
const noPanel = () => waitFor(() => expect(screen.queryByRole('heading', {name: TITLE})).toBeNull());
/** The paste panel: PubMed's row has a Run of its own. */
const inPaste = () => within(screen.getByRole('region', {name: 'Paste a PubMed query'}));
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

/** Checks a pasted query and presses Run; its answer, `answer`, waits for what this returns. */
async function pasteHeld(answer: () => Response = () => HttpResponse.json({ok: true, data: searchStarted()}, {status: 202})) {
  const runs = {count: 0};
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  server.use(
    http.post(RUN_URL, async () => {
      runs.count += 1;
      await gate;
      return answer();
    }),
  );
  renderSearch(`${LIST_PATH}&searchPanel=paste`);
  await userEvent.type(await screen.findByRole('textbox', {name: 'PubMed query'}), 'asthma');
  await press('Check on PubMed');
  await userEvent.click(await inPaste().findByRole('button', {name: /Run and import/}));
  await screen.findByRole('button', {name: 'Running...'});
  await waitFor(() => expect(runs.count).toBe(1));
  return {release, runs};
}

const noBox = () => waitFor(() => expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull());
/** The text was sent with the run under way: closing asks nothing. */
async function closePaste() {
  await press('Close');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await noBox();
}
const openPaste = () =>
  userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: 'Paste a PubMed query'}));
const openLog = () =>
  userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: 'Log a search I already ran'}));
const refused = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');

describe('a pasted PubMed run whose panel was closed', () => {
  it('is still running in the panel opened again, which sends no second one', async () => {
    const {saved} = setUp();
    const {release, runs} = await pasteHeld();
    await closePaste();
    await openPaste();
    expect(button('Running...')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('textbox', {name: 'PubMed query'})).toHaveAttribute('readonly');
    expect(screen.getByRole('textbox', {name: 'PubMed query'})).toHaveValue('asthma');
    await userEvent.click(button('Running...'));
    saved();
    release();
    await waitFor(() => expect(newRow()).toHaveFocus());
    await noBox();
    expect(runs.count).toBe(1);
  });

  it.each([
    ['refused', refused, 'Your PubMed search: PubMed did not answer. Nothing was saved.'],
    ['refused by the quota', () => refusal(429, 'RATE_LIMITED'), 'Your PubMed search: Too many requests.'],
    ['lost', lostAnswer, 'The search may have been saved'],
  ])('is told in Sources when it is %s', async (_, answer, message) => {
    setUp();
    const {release} = await pasteHeld(answer);
    await closePaste();
    expect(screen.queryByRole('alert')).toBeNull();
    release();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    // The panel stays closed until it is opened, and then has the text back.
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', {name: 'Close'}));
    await openPaste();
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toHaveValue('asthma');
    // It is unsaved again, and once dropped it does not come back.
    await press('Close');
    await press('Leave without saving');
    await noBox();
    await openPaste();
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toHaveValue('');
  });

  it('gives the text back after another panel was opened in between', async () => {
    setUp();
    const {release} = await pasteHeld(refused);
    await openLog();
    release();
    await screen.findByRole('alert');
    await openPaste();
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toHaveValue('asthma');
  });

  it('is not told again after the panel already said it, and its text asks once more', async () => {
    setUp();
    const {release} = await pasteHeld(refused);
    release();
    await screen.findByRole('alert');
    await waitFor(() => expect(inPaste().getByRole('button', {name: /Run and import/})).toHaveAttribute('aria-disabled', 'false'));
    await press('Close');
    await press('Leave without saving');
    await noBox();
    expect(screen.queryByRole('alert')).toBeNull();
    await openPaste();
    expect(await screen.findByRole('textbox', {name: 'PubMed query'})).toHaveValue('');
  });
});

describe('what was told of a run that ended', () => {
  /** A refused register run, told in Sources. */
  async function told() {
    const served = setUp();
    served.register.started = refused;
    const release = await runHeld(served.register);
    await press('Close');
    await noPanel();
    release();
    await screen.findByRole('alert');
    return served;
  }

  it('is closed by its own control', async () => {
    await told();
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', {name: 'Close'}));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    await press(TITLE);
    await screen.findByRole('heading', {name: TITLE});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['pasting a query', openPaste],
    ['logging a search', openLog],
    ['searching the register again', () => press(TITLE)],
  ])('goes when another search is started: %s', async (_, start) => {
    await told();
    await start();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('goes when another search is saved', async () => {
    const {register, saved} = setUp();
    register.started = refused;
    const release = await runHeld(register);
    await press('Close');
    await noPanel();
    // The other search is started while the run is still under way, so only its save can end the alert.
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    server.use(
      http.post(RUN_URL, async () => {
        await gate;
        return HttpResponse.json({ok: true, data: searchStarted()}, {status: 202});
      }),
    );
    await openPaste();
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), 'asthma');
    await press('Check on PubMed');
    await userEvent.click(await inPaste().findByRole('button', {name: /Run and import/}));
    release();
    await screen.findByRole('alert');
    saved();
    finish();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('a run that ends while Search is on screen', () => {
  /** Leaves Sources for Search while the run goes on, and comes back once it ended. */
  async function endsInSearch(saved: () => void, release: () => void) {
    const said = vi.spyOn(toast, 'error');
    await press('Strategy view');
    await screen.findByRole('textbox', {name: 'Add a term'});
    saved();
    release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(param('protocolTab')).toBe('search');
    expect(said).not.toHaveBeenCalled();
    await press('Sources view');
    await waitFor(() => expect(newRow()).not.toBeNull());
    await noPanel();
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
    expect(param('searchPanel')).toBeNull();
  }

  it('moves nobody: on ClinicalTrials.gov', async () => {
    const {register, saved} = setUp();
    const release = await runHeld(register);
    await endsInSearch(saved, release);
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
    await userEvent.click(await inPaste().findByRole('button', {name: /Run and import/}));
    await endsInSearch(saved, release);
  });
});

/** Fills the log of a search made elsewhere and saves it; its answer waits for what this returns. */
async function logHeld() {
  const logs = {count: 0};
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  server.use(
    http.post(SEARCHES_URL, async () => {
      logs.count += 1;
      await gate;
      return HttpResponse.json({ok: true, data: {id: 'new'}}, {status: 201});
    }),
  );
  renderSearch(`${LIST_PATH}&searchPanel=log`);
  const log = within(await screen.findByRole('region', {name: LOG_TITLE}));
  await userEvent.click(log.getByRole('combobox', {name: 'Where the records came from'}));
  await userEvent.click(await screen.findByRole('option', {name: 'Embase'}));
  await userEvent.type(log.getByRole('textbox', {name: 'The query, as you ran it'}), 'asthma');
  await userEvent.click(log.getByRole('radio', {name: 'It found nothing'}));
  await userEvent.click(log.getByRole('button', {name: 'Log the search'}));
  await waitFor(() => expect(logs.count).toBe(1));
  return release;
}

describe('a run that is saved while Articles is shown', () => {
  const RUNS: [string, () => Promise<{saved: () => void; release: () => void}>][] = [
    [
      'on ClinicalTrials.gov',
      async () => {
        const {register, saved} = setUp();
        return {saved, release: await runHeld(register)};
      },
    ],
    [
      'a pasted PubMed query',
      async () => {
        const {saved} = setUp();
        return {saved, release: (await pasteHeld()).release};
      },
    ],
    [
      "the run of PubMed's row",
      async () => {
        const {saved} = setUp();
        const runs = serveRuns();
        const release = runs.hold();
        renderSearch(LIST_PATH);
        await userEvent.click(await runReady());
        await waitFor(() => expect(runs.bodies).toHaveLength(1));
        return {saved, release};
      },
    ],
    [
      'a logged search',
      async () => {
        const {saved} = setUp();
        return {saved, release: await logHeld()};
      },
    ],
  ];
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 200)));

  async function endsInArticles(start: () => Promise<{saved: () => void; release: () => void}>) {
    const {saved, release} = await start();
    await press('Articles view');
    await screen.findByRole('textbox', {name: 'Find an article'});
    saved();
    release();
    await waitFor(() => expect(newRow()).not.toBeNull());
    await settle();
  }

  it.each(RUNS)('a run saved while Articles is shown moves nobody: %s', async (_, start) => {
    const said = vi.spyOn(toast, 'error');
    await endsInArticles(start);
    expect(param('tab')).toBe('articles');
    expect(param('articlesTab')).toBeNull();
    expect(param('searchPanel')).toBeNull();
    expect(button('Articles view')).toHaveFocus();
    expect(said).not.toHaveBeenCalled();
  });

  it.each(RUNS)('its row takes the focus on return by Back: %s', async (_, start) => {
    await endsInArticles(start);
    await act(async () => {
      (document.activeElement as HTMLElement).blur();
      window.history.back();
    });
    await waitFor(() => expect(newRow()).toHaveFocus());
    // The entry it comes back to named the panel, whose search is saved.
    await waitFor(() => expect(param('searchPanel')).toBeNull());
    expect(screen.queryByRole('textbox', {name: 'PubMed query'})).toBeNull();
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    expect(screen.queryByRole('region', {name: LOG_TITLE})).toBeNull();
  });

  it.each(RUNS)('it does not take it from the view tab: %s', async (_, start) => {
    await endsInArticles(start);
    await press('Sources view');
    await settle();
    expect(newRow()).toBeVisible();
    expect(button('Sources view')).toHaveFocus();
    expect(param('searchPanel')).toBeNull();
    // Forgotten: it is not taken later either.
    act(() => (document.activeElement as HTMLElement).blur());
    await settle();
    expect(newRow()).not.toHaveFocus();
  });
});
