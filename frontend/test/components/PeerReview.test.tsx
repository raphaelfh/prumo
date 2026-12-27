/** The peer review kept with a strategy, and the copy of it for a colleague. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {reviewText} from '@/lib/search/reviewText';
import {localToday} from '@/lib/search/sources';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {
  blocksStrategy,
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

const LATER = {timeout: 3000};
const QUERY = '("asthma"[tiab])';
const EARLIER = 'Reviewed on an earlier query';
const CHANGED = 'This review was changed elsewhere. Read it, then press Save again to replace it.';
const GONE = 'This review was removed elsewhere. Press Save again to record yours for the present query.';
const QUERY_CHANGED = 'The query changed after you opened this form. Read it, then press Save again.';
const SAVE_FIRST = 'Save your changes first.';

const ANA = {name: 'Ana Souza', reviewed_on: '2026-01-10', note: 'Add wheeze.\nCheck the dates.', query_text: QUERY};
const RUI = {name: 'Rui Lima', reviewed_on: '2026-02-11', note: null, query_text: '("wheeze"[tiab])'};

const ASTHMA = blocksStrategy(word('asthma'));
const reviewed = (review: object, document: StrategyDocument = ASTHMA) =>
  ({...document, version: 2, peer_review: review}) as StrategyDocument;

function start(document: StrategyDocument = ASTHMA, options: Parameters<typeof serveStrategy>[1] = {}) {
  serveSearches(() => [], options.canReview);
  const api = serveStrategy(strategyRead(document), options);
  servePubmed();
  renderSearch(STRATEGY_PATH);
  return api;
}

const settle = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const section = () => screen.findByRole('region', {name: 'Peer review'});
const button = (name: string) => screen.getByRole('button', {name});
const press = async (name: string) => userEvent.click(within(await section()).getByRole('button', {name}));
const reviewer = () => screen.getByRole('textbox', {name: 'Reviewer'});
const day = () => screen.getByLabelText('Reviewed on');
const note = () => screen.getByRole('textbox', {name: 'Note (optional)'});
const save = () => press('Save');
const addWord = async (text: string) =>
  userEvent.type(await screen.findByRole('textbox', {name: 'Add a term'}), `${text}{Enter}`);
const putCount = (api: ReturnType<typeof serveStrategy>, n: number) =>
  waitFor(() => expect(api.puts).toHaveLength(n), LATER);
const saved = () => screen.findByText('Saved', {}, LATER);

/** `userEvent.setup` puts a clipboard in jsdom, which has none. */
const clipboard = () => {
  userEvent.setup();
  return vi.spyOn(navigator.clipboard, 'writeText');
};

/** A colleague saved `document`, and the page reads the strategy again. */
async function colleague(api: ReturnType<typeof serveStrategy>, document: StrategyDocument) {
  const reads = api.gets;
  api.stored = strategyRead(document, (api.stored?.row_version ?? 0) + 1);
  act(() => void window.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(api.gets).toBeGreaterThan(reads));
  await settle(50);
}

afterEach(() => {
  // Before the unmount, which would send what a test left unsaved into the next one.
  clearAllStrategyDrafts();
  vi.restoreAllMocks();
});

describe('a peer review', () => {
  it('a review is saved with the query it is about', async () => {
    const api = start();
    await press('Record a review');
    expect(reviewer()).toHaveFocus();
    expect(day()).toHaveValue(localToday());
    expect(day()).toHaveAttribute('max', localToday());
    await userEvent.type(reviewer(), 'Ana $& Souza');
    fireEvent.change(day(), {target: {value: '2026-01-10'}});
    await userEvent.type(note(), 'Fine');
    await save();
    expect(screen.queryByRole('textbox', {name: 'Reviewer'})).toBeNull();
    expect(button('Edit')).toHaveFocus();
    expect(screen.getByText('Reviewed by Ana $& Souza on Jan 10, 2026')).toBeInTheDocument();
    expect(screen.queryByText(EARLIER)).toBeNull();
    await putCount(api, 1);
    expect(api.puts[0].document).toEqual({
      ...ASTHMA,
      version: 2,
      peer_review: {name: 'Ana $& Souza', reviewed_on: '2026-01-10', note: 'Fine', query_text: QUERY},
    });
  });

  it('a text strategy keeps one too', async () => {
    const api = start(textStrategy('asthma'));
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    await save();
    await putCount(api, 1);
    expect(api.puts[0].document).toMatchObject({version: 2, peer_review: {name: 'Ana', note: null, query_text: 'asthma'}});
  });

  it('removing it saves version 1 without the key', async () => {
    const api = start(reviewed(ANA));
    expect(await screen.findByText(/^Add wheeze\.\s+Check the dates\.$/)).toHaveClass('whitespace-pre-wrap');
    await press('Remove the review');
    expect(button('Record a review')).toHaveFocus();
    await putCount(api, 1);
    expect(api.puts[0].document).toEqual(ASTHMA);
    expect('peer_review' in api.puts[0].document).toBe(false);
  });

  it('Reviewed on an earlier query', async () => {
    const api = start(reviewed(ANA));
    await section();
    expect(screen.queryByText(EARLIER)).toBeNull();
    const answer = api.hold();
    await addWord('wheeze');
    await putCount(api, 1);
    expect(screen.queryByText(EARLIER)).toBeNull();
    answer();
    expect(await screen.findByText(EARLIER)).toBeInTheDocument();
    await press('Record a new review');
    expect(reviewer()).toHaveValue('');
    await userEvent.type(reviewer(), 'Rui');
    await save();
    expect(screen.queryByText(EARLIER)).toBeNull();
    expect(button('Edit')).toHaveFocus();
    expect(screen.queryByRole('button', {name: 'Record a new review'})).toBeNull();
    await putCount(api, 2);
    expect(api.puts[1].document.peer_review).toMatchObject({name: 'Rui', query_text: api.stored?.query_text});
  });

  it('editing the name keeps the query it was about', async () => {
    const api = start(reviewed(RUI));
    await press('Edit');
    expect(reviewer()).toHaveValue('Rui Lima');
    expect(day()).toHaveValue('2026-02-11');
    await userEvent.type(reviewer(), ' Neto');
    await save();
    expect(button('Edit')).toHaveFocus();
    await putCount(api, 1);
    expect(api.puts[0].document.peer_review).toEqual({...RUI, name: 'Rui Lima Neto'});
    expect(screen.getByText(EARLIER)).toBeInTheDocument();
  });

  it('an edit does not wait for the save of the strategy', async () => {
    const api = start(reviewed(ANA));
    await press('Edit');
    await addWord('wheeze');
    await userEvent.type(reviewer(), ' Neto');
    expect(within(screen.getByRole('form')).getByRole('button', {name: 'Save'})).not.toHaveAttribute('aria-disabled', 'true');
    await save();
    expect(await screen.findByText(/Reviewed by Ana Souza Neto/)).toBeInTheDocument();
    await waitFor(() => expect(api.stored?.document.peer_review).toEqual({...ANA, name: 'Ana Souza Neto'}), LATER);
  });

  it('a note ending in a new line is sent trimmed, in one PUT', async () => {
    const api = start();
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    await userEvent.click(note());
    await userEvent.paste('Fine\u0000\n\u0085');
    await save();
    await putCount(api, 1);
    expect(api.puts[0].document.peer_review).toMatchObject({note: 'Fine'});
    await settle(1200);
    expect(api.puts).toHaveLength(1);
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  it('the sections stand in the order of the spec', async () => {
    start();
    const last = await section();
    const inOrder = [
      button('Add a concept'),
      screen.getByRole('heading', {level: 2, name: 'More limits'}),
      screen.getByRole('heading', {level: 2, name: 'Reused strategy or published filter'}),
      within(last).getByRole('heading', {level: 2, name: 'Peer review'}),
    ];
    for (const [i, node] of inOrder.slice(1).entries()) {
      expect(inOrder[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe('what changed while the form was open', () => {
  it.each([
    ['Edit', reviewed(ANA), RUI.query_text],
    ['Record a review', ASTHMA, QUERY],
    ['Record a new review', reviewed({...ANA, query_text: 'older'}), QUERY],
  ])('a review a colleague saved while the form was open is not replaced unseen: %s', async (opener, document, query_text) => {
    const api = start(document);
    await press(opener);
    await userEvent.clear(reviewer());
    await userEvent.type(reviewer(), 'Mine');
    await userEvent.type(note(), 'My own');
    const written = (note() as HTMLTextAreaElement).value;
    await colleague(api, reviewed(RUI));
    await save();
    expect(within(screen.getByRole('form')).getByRole('alert')).toHaveTextContent(CHANGED);
    expect(screen.getByText(/^Reviewed by Rui Lima on/)).toBeInTheDocument();
    expect(reviewer()).toHaveValue('Mine');
    expect(note()).toHaveValue(written);
    await settle(1000);
    expect(api.puts).toHaveLength(0);
    await save();
    await putCount(api, 1);
    expect(api.puts[0]).toMatchObject({row_version: 2, document: {peer_review: {name: 'Mine', note: written, query_text}}});
  });

  it('a review removed meanwhile is said, and Save again records it for the present query', async () => {
    const api = start(reviewed({...ANA, query_text: 'older'}));
    await press('Edit');
    await userEvent.type(reviewer(), ' Neto');
    await colleague(api, ASTHMA);
    await save();
    expect(within(screen.getByRole('form')).getByRole('alert')).toHaveTextContent(GONE);
    await settle(1000);
    expect(api.puts).toHaveLength(0);
    await save();
    await putCount(api, 1);
    expect(api.puts[0].document.peer_review).toEqual({...ANA, name: 'Ana Souza Neto', query_text: QUERY});
  });

  it('a query that changed while the form was open is not recorded as the one reviewed', async () => {
    const api = start();
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    await colleague(api, blocksStrategy(word('asthma'), word('wheeze')));
    await save();
    expect(within(screen.getByRole('form')).getByRole('alert')).toHaveTextContent(QUERY_CHANGED);
    await settle(1000);
    expect(api.puts).toHaveLength(0);
    await save();
    await putCount(api, 1);
    expect(api.puts[0].document.peer_review?.query_text).toBe('("asthma"[tiab] OR "wheeze"[tiab])');
  });

  it.each([
    ['another review', reviewed({...RUI, query_text: QUERY}, blocksStrategy(word('theirs'))), CHANGED],
    ['the review removed', blocksStrategy(word('theirs')), GONE],
  ])('a review and a query that changed together are both said: %s', async (_, theirs, ofReview) => {
    const api = start(reviewed({...ANA, query_text: 'older'}));
    await press(ofReview === GONE ? 'Edit' : 'Record a new review');
    await userEvent.type(reviewer(), 'Mine');
    await colleague(api, theirs);
    await save();
    const said = within(screen.getByRole('form')).getByRole('alert');
    expect(said).toHaveTextContent(ofReview);
    expect(said).toHaveTextContent(QUERY_CHANGED);
    await settle(1000);
    expect(api.puts).toHaveLength(0);
    await save();
    await putCount(api, 1);
    expect(api.puts[0].document.peer_review?.query_text).toBe('("theirs"[tiab])');
  });

  it('a query that changed under an edit is said once the edit would take it', async () => {
    const api = start(reviewed(ANA));
    await press('Edit');
    await userEvent.type(reviewer(), ' Neto');
    await colleague(api, reviewed(RUI, blocksStrategy(word('theirs'))));
    await save();
    const said = () => within(screen.getByRole('form')).getByRole('alert');
    expect(said()).toHaveTextContent(CHANGED);
    // The edit keeps the query of its review: the present one is no matter of it.
    expect(said()).not.toHaveTextContent(QUERY_CHANGED);
    await colleague(api, blocksStrategy(word('theirs')));
    await save();
    expect(said()).toHaveTextContent(GONE);
    expect(said()).toHaveTextContent(QUERY_CHANGED);
    expect(api.puts).toHaveLength(0);
  });

  it('another change meanwhile does not stop the save', async () => {
    const api = start(textStrategy('asthma'));
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    await colleague(api, textStrategy('asthma', {limits_note: 'Adults only'}));
    await save();
    await putCount(api, 1);
    expect(api.puts[0]).toMatchObject({row_version: 2, document: {limits_note: 'Adults only', peer_review: {name: 'Ana'}}});
  });

  it('in a conflict a stored review cannot be changed', async () => {
    const api = start(reviewed({...ANA, query_text: 'older'}));
    await section();
    const names = ['Edit', 'Record a new review', 'Remove the review'];
    for (const name of names) expect(button(name)).toBeEnabled();
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await addWord('sepsis');
    await screen.findByRole('dialog', {}, LATER);
    for (const name of names) expect(screen.getByRole('button', {name, hidden: true})).toBeDisabled();
  });

  it('the form stays when the other version is taken', async () => {
    const api = start();
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    api.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await addWord('sepsis');
    const dialog = await screen.findByRole('dialog', {}, LATER);
    // The dialog hides the page from the roles.
    expect(screen.getByRole('button', {name: 'Save', hidden: true})).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Use the other version'}));
    expect(await screen.findByText('theirs', {selector: 'li > span'})).toBeInTheDocument();
    expect(reviewer()).toHaveValue('Ana');
  });
});

describe('the form', () => {
  it('without a name, or with a date after today, it says why and saves nothing', async () => {
    const api = start();
    await press('Record a review');
    fireEvent.change(day(), {target: {value: '2999-01-01'}});
    await save();
    const who = 'Write who reviewed it, in 200 characters or fewer.';
    const when = 'Write a date that is not in the future.';
    expect(reviewer()).toBeInvalid();
    expect(reviewer()).toHaveAccessibleDescription(who);
    expect(day()).toBeInvalid();
    expect(day()).toHaveAccessibleDescription(when);
    await userEvent.click(reviewer());
    await userEvent.paste('é'.repeat(201));
    fireEvent.change(day(), {target: {value: ''}});
    await save();
    expect(reviewer()).toHaveAccessibleDescription(who);
    expect(day()).toHaveAccessibleDescription(when);
    await settle(1000);
    expect(api.puts).toHaveLength(0);
    await userEvent.type(reviewer(), '{Backspace}');
    fireEvent.change(day(), {target: {value: localToday()}});
    expect(reviewer()).toBeValid();
    expect(day()).toBeValid();
    await save();
    await putCount(api, 1);
  });

  it('it waits for the save, and says so', async () => {
    const api = start();
    await press('Record a review');
    const answer = api.hold();
    await addWord('wheeze');
    const inForm = () => within(screen.getByRole('form')).getByRole('button', {name: 'Save'});
    expect(inForm()).toHaveAttribute('aria-disabled', 'true');
    expect(inForm()).toHaveAccessibleDescription(SAVE_FIRST);
    expect(button('Copy for review')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Copy for review')).toHaveAccessibleDescription(SAVE_FIRST);
    expect(within(await section()).getAllByText(SAVE_FIRST)).toHaveLength(1);
    await userEvent.type(reviewer(), 'Ana{Enter}');
    expect(reviewer()).toHaveValue('Ana');
    await putCount(api, 1);
    expect(api.puts[0].document).toHaveProperty('version', 1);
    answer();
    await waitFor(() => expect(inForm()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(button('Copy for review')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('an empty strategy has nothing to review or to copy', async () => {
    const write = clipboard();
    start(blocksStrategy());
    await press('Record a review');
    const inForm = within(screen.getByRole('form')).getByRole('button', {name: 'Save'});
    expect(inForm).toHaveAttribute('aria-disabled', 'true');
    expect(inForm).toHaveAccessibleDescription('Add a term first.');
    expect(button('Copy for review')).toHaveAccessibleDescription('Add a term first.');
    await press('Copy for review');
    expect(write).not.toHaveBeenCalled();
  });

  it('with no saved strategy yet the button waits', async () => {
    serveSearches(() => []);
    const api = serveStrategy(null);
    servePubmed();
    renderSearch(STRATEGY_PATH);
    const build = await screen.findByRole('button', {name: 'Build a search'});
    const answer = api.hold();
    await userEvent.click(build);
    await section();
    expect(button('Record a review')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Record a review')).toHaveAccessibleDescription(SAVE_FIRST);
    await press('Record a review');
    expect(screen.queryByRole('textbox', {name: 'Reviewer'})).toBeNull();
    await putCount(api, 1);
    answer();
    await waitFor(() => expect(button('Record a review')).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('a review half written asks before leaving', async () => {
    start(reviewed(ANA));
    const leave = () => userEvent.click(button('Go to PRISMA'));
    await press('Edit');
    await userEvent.type(note(), ' More');
    await leave();
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    expect(note()).toHaveValue(`${ANA.note} More`);
    await press('Cancel');
    expect(button('Edit')).toHaveFocus();
    await press('Edit');
    expect(note()).toHaveValue(ANA.note);
    await leave();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.location.search).toContain('tab=prisma');
  });

  it('a review half written stops neither the save nor the run', async () => {
    const api = start();
    await press('Record a review');
    await userEvent.type(reviewer(), 'Ana');
    await addWord('sepsis');
    await putCount(api, 1);
    await saved();
    await waitFor(() => expect(button('Run and import 812 records')).toBeEnabled());
    expect(reviewer()).toHaveValue('Ana');
  });
});

describe('Copy for review', () => {
  it('Copy for review copies plain text and says so', async () => {
    const write = clipboard();
    start();
    await screen.findByRole('button', {name: 'Run and import 812 records'});
    await settle(100);
    const asked: string[] = [];
    const hear = ({request}: {request: Request}) => void asked.push(request.url);
    server.events.on('request:start', hear);
    await press('Record a review');
    await press('Copy for review');
    expect(await within(await section()).findByRole('status')).toHaveTextContent('Copied');
    expect(write).toHaveBeenCalledExactlyOnceWith(reviewText(ASTHMA, QUERY));
    expect(button('Copy for review')).toBeInTheDocument();
    await settle(100);
    server.events.removeListener('request:start', hear);
    expect(asked).toEqual([]);
  });

  it('a refused clipboard says so and never Copied', async () => {
    const said = vi.spyOn(toast, 'error');
    clipboard().mockRejectedValueOnce(new Error('denied'));
    start();
    await press('Record a review');
    await press('Copy for review');
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith('Could not copy to the clipboard. Check browser permissions and try again.'),
    );
    expect(within(await section()).getByRole('status')).toBeEmptyDOMElement();
  });

  const noForm = () => {
    for (const name of ['Record a review', 'Record a new review', 'Edit', 'Remove the review']) {
      expect(screen.queryByRole('button', {name})).toBeNull();
    }
  };

  it('a viewer reads and copies, and has no form', async () => {
    const write = clipboard();
    start(reviewed(RUI), {canReview: false});
    expect(await screen.findByText('Reviewed by Rui Lima on Feb 11, 2026')).toBeInTheDocument();
    expect(screen.getByText(EARLIER)).toBeInTheDocument();
    noForm();
    await press('Copy for review');
    await waitFor(() => expect(write).toHaveBeenCalledWith(reviewText(ASTHMA, QUERY)));
  });

  it('a viewer copies a strategy that nobody reviewed, from the line of the title', async () => {
    const write = clipboard();
    start(ASTHMA, {canReview: false});
    const row = await section();
    expect(within(row).getByText('None')).toBeVisible();
    expect(within(row).queryByText(/^Optional\./)).toBeNull();
    noForm();
    await press('Copy for review');
    await waitFor(() => expect(write).toHaveBeenCalledWith(reviewText(ASTHMA, QUERY)));
  });

  it('a server before peer review offers no form, and copies', async () => {
    const write = clipboard();
    start(ASTHMA, {beforeReview: true});
    await section();
    noForm();
    await press('Copy for review');
    await waitFor(() => expect(write).toHaveBeenCalledWith(reviewText(ASTHMA, QUERY)));
  });

  it('nothing written is in the URL or in a browser store', async () => {
    const local = vi.spyOn(localStorage, 'setItem');
    const session = vi.spyOn(Storage.prototype, 'setItem');
    const api = start();
    await press('Record a review');
    await userEvent.type(reviewer(), 'Zebedee');
    await userEvent.type(note(), 'Marmalade');
    await save();
    await putCount(api, 1);
    await saved();
    const kept = JSON.stringify([
      window.location.href,
      window.history.state,
      local.mock.calls,
      session.mock.calls,
      {...sessionStorage},
    ]);
    for (const text of ['Zebedee', 'Marmalade']) expect(kept).not.toContain(text);
  });
});
