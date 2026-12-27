/** A run that ends while the person is not on its view is told by a toast, once, and only then. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi, type MockInstance} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {
  blocksStrategy,
  LIST_PATH,
  lostAnswer,
  refusal,
  REGISTER_PATH,
  REGISTER_URL,
  renderSearch,
  RUN_URL,
  searchRow,
  searchStarted,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {runReady} from '@/test/helpers/pubmedRow';
import {server} from '@/test/mocks/server';

type Kind = 'paste' | 'register' | 'strategy' | 'row';
const KINDS: Kind[] = ['paste', 'register', 'strategy', 'row'];

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const leave = async () => {
  await press('Go to PRISMA');
  await waitFor(() => expect(screen.queryByRole('heading', {name: 'Databases'})).toBeNull());
};
const comeBack = () => press('Go to the paste panel');
const box = () => screen.findByRole('textbox', {name: 'PubMed query'});

const saved = (over = {}) => HttpResponse.json({ok: true, data: searchStarted(over)}, {status: 202});
const refused = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
const notStarted = () => saved({sync_run_id: null, import_status: 'failed'});

let said: MockInstance<typeof toast.error>;
/** What the page of the run reads again before it says how the run ended. */
let page: {reads: () => number; hold: () => () => void};

/** The run is under way; its answer waits for the function returned. */
async function runOf(kind: Kind, answer: () => Response) {
  servePubmed();
  serveRegister();
  const strategy = serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  const list = serveSearches(() => [searchRow()]);
  page =
    kind === 'strategy'
      ? {reads: () => strategy.gets, hold: () => strategy.hold()}
      : {reads: () => list.count, hold: () => list.hold()};
  const sent = {count: 0};
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  server.use(
    http.post(kind === 'register' ? REGISTER_URL : RUN_URL, async () => {
      sent.count += 1;
      await gate;
      return answer();
    }),
  );
  if (kind === 'register') {
    renderSearch(REGISTER_PATH);
    await userEvent.click(await screen.findByRole('checkbox', {name: 'Population'}));
    await press('Check');
    await screen.findByText('1,410 studies');
    await press('Run');
  } else if (kind === 'row') {
    renderSearch(LIST_PATH);
    await userEvent.click(await runReady());
  } else {
    renderSearch(kind === 'paste' ? `${LIST_PATH}&searchPanel=paste` : STRATEGY_PATH);
    if (kind === 'paste') {
      await userEvent.type(await box(), 'asthma');
      await press('Check on PubMed');
    }
    // PubMed's row has a Run of its own.
    const place = kind === 'paste' ? within(screen.getByRole('region', {name: 'Paste a PubMed query'})) : screen;
    const run = await place.findByRole('button', {name: /Run and import/});
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);
  }
  await waitFor(() => expect(sent.count).toBe(1));
  return release;
}

/** Everything a late answer could still say has been said. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));

beforeEach(() => {
  said = vi.spyOn(toast, 'error');
  act(() => usePubmedImportRuns.getState().adoptOwner('ana'));
});
afterEach(() => {
  act(() => usePubmedImportRuns.getState().adoptOwner(null));
  vi.restoreAllMocks();
});

const NAME = {paste: 'PubMed', register: 'ClinicalTrials.gov', strategy: 'PubMed', row: 'PubMed'};

describe.each(KINDS)('a %s run that ends after the person left', (kind) => {
  it.each([
    ['refused', refused, `Your ${NAME[kind]} search: ${NAME[kind]} did not answer. Nothing was saved.`],
    ['refused by the quota', () => refusal(429, 'X'), `Your ${NAME[kind]} search: Too many requests.`],
    ['lost', lostAnswer, `Your ${NAME[kind]} search: No answer came back. The search may have been saved`],
    ['saved without its import', notStarted, `Your ${NAME[kind]} search: The search is saved, but its import did not`],
  ])('is told once when it is %s', async (_, answer, message) => {
    const release = await runOf(kind, answer);
    await leave();
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await settle();
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0][0]).toContain(message);
  });

  it('is not told when it is saved', async () => {
    const release = await runOf(kind, () => saved());
    await leave();
    release();
    await waitFor(() => expect(usePubmedImportRuns.getState().searchRuns.p1).toEqual(['r1']));
    await settle();
    expect(said).not.toHaveBeenCalled();
  });

  it('is told on screen alone while the section is there', async () => {
    const release = await runOf(kind, refused);
    release();
    expect(await screen.findByRole('alert')).toHaveTextContent('did not answer');
    await leave().catch(() => press('Leave without saving'));
    await settle();
    expect(said).not.toHaveBeenCalled();
  });

  it('is told when the person leaves before the screen could say it', async () => {
    const release = await runOf(kind, refused);
    const reads = page.reads();
    const answerRead = page.hold();
    release();
    await waitFor(() => expect(page.reads()).toBeGreaterThan(reads));
    await leave();
    answerRead();
    await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['after a sign-out', [null]],
    ['to another person', ['bia']],
    ['to the same person signed in again', [null, 'ana']],
  ])('is not told %s', async (_, people) => {
    const release = await runOf(kind, refused);
    await leave();
    act(() => people.forEach((person) => usePubmedImportRuns.getState().adoptOwner(person)));
    release();
    await settle();
    expect(said).not.toHaveBeenCalled();
    expect(usePubmedImportRuns.getState().refusedQueries).toEqual({});
  });
});

describe.each(['paste', 'register', 'row'] as const)('a %s run that ends while Articles is shown', (kind) => {
  const ENDS: [string, () => Response, string][] = [
    ['refused', refused, 'did not answer. Nothing was saved.'],
    ['lost', lostAnswer, 'The search may have been saved'],
    ['saved but not started', notStarted, 'The search is saved, but its import did not'],
  ];
  const toArticles = async () => {
    await press('Articles view');
    await screen.findByRole('textbox', {name: 'Find an article'});
  };

  it.each(ENDS)('%s: one toast, and nothing on return', async (_, answer, message) => {
    const release = await runOf(kind, answer);
    await toArticles();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await settle();
    await press('Sources view');
    await screen.findByRole('heading', {name: 'Databases'});
    await settle();
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0][0]).toContain(`Your ${NAME[kind]} search:`);
    expect(said.mock.calls[0][0]).toContain(message);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(new RegExp(message.slice(0, 20)))).toBeNull();
  });

  it.each(ENDS)('%s, back before the answer: said in the view, no toast', async (_, answer, message) => {
    const release = await runOf(kind, answer);
    await toArticles();
    await press('Sources view');
    release();
    expect(await screen.findByText(new RegExp(message.slice(0, 20)))).toBeInTheDocument();
    await settle();
    expect(said).not.toHaveBeenCalled();
  });

  it('told, then on to Screening: no second toast', async () => {
    const release = await runOf(kind, refused);
    await toArticles();
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await settle();
    await press('Go to PRISMA');
    // The refused text is unsaved again; a register run has nothing typed.
    if (kind === 'paste') await press('Leave without saving');
    await waitFor(() => expect(screen.queryByRole('textbox', {name: 'Find an article'})).toBeNull());
    await settle();
    expect(said).toHaveBeenCalledTimes(1);
  });
});

it('a message still on screen goes with the person', async () => {
  const dismissed = vi.spyOn(toast, 'dismiss');
  const release = await runOf('register', refused);
  await leave();
  release();
  await waitFor(() => expect(said).toHaveBeenCalled());
  act(() => usePubmedImportRuns.getState().adoptOwner(null));
  expect(dismissed).toHaveBeenCalledWith(said.mock.results[0].value);
});

it.each([
  ['double_quote', 'One of your words has a character that cannot be sent. Change it in Search.'],
  ['empty_concept', 'Nothing can be sent for one of the concepts you picked. Add a full word, or do not pick it.'],
])('a refused expression (%s) names no word of the strategy', async (reason, message) => {
  const details = {reason, concept_id: 'c1', term_index: 0};
  const release = await runOf('register', () =>
    HttpResponse.json({ok: false, error: {code: 'REGISTER_EXPRESSION_REFUSED', message: 'x', details}}, {status: 422}),
  );
  await leave();
  release();
  await waitFor(() => expect(said).toHaveBeenCalled());
  expect(said.mock.calls[0][0]).toBe(`Your ClinicalTrials.gov search: ${message}`);
});

describe('the pasted text after its run was refused', () => {
  it('is back in the box when the section is opened again', async () => {
    const release = await runOf('paste', refused);
    await leave();
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await comeBack();
    expect(await box()).toHaveValue('asthma');
  });

  it('is not offered while the run may still be saved', async () => {
    const release = await runOf('paste', () => saved());
    await leave();
    await comeBack();
    expect(await box()).toHaveValue('');
    release();
    await settle();
    expect(await box()).toHaveValue('');
  });

  it('is back in the open, empty box when the refusal arrives after the person came back', async () => {
    const release = await runOf('paste', refused);
    await leave();
    await comeBack();
    expect(await box()).toHaveValue('');
    release();
    await waitFor(async () => expect(await box()).toHaveValue('asthma'));
  });

  it('of the Strategy view is never put in the paste box', async () => {
    const release = await runOf('strategy', () => refused());
    await leave();
    release();
    await waitFor(() => expect(said).toHaveBeenCalled());
    await comeBack();
    expect(await box()).toHaveValue('');
  });
});
