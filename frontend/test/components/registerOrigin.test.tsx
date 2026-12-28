/** The register panel searches the concepts of the strategy the protocol holds, else those of the one in Search. */
import {act, screen, waitFor, within} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import type {BlocksStrategy} from '@/lib/search/strategyDocument';
import {patchStrategyDraft} from '@/stores/strategyDrafts';
import {protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {protocolHolding, settle} from '@/test/helpers/pubmedRow';
import {
  EARLIER_LOOK,
  lostAnswer,
  refusal,
  REGISTER_PATH,
  renderSearch,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

const FROM_PROTOCOL = 'Concepts of the strategy saved in the protocol.';
const FROM_WORKING = 'Concepts of the strategy in Search, which is not in the protocol yet.';
const UNREAD = 'Could not read the protocol and the searches. Nothing runs until both are read.';

const blocks = (...names: string[]) =>
  ({
    version: 1,
    mode: 'blocks',
    concepts: names.map((name) => ({id: name, name, element: null, terms: [word(name)]})),
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  }) as BlocksStrategy;

/** The protocol holds version 4 with these concepts; the strategy in Search is version 9 with others. */
const IN_PROTOCOL = blocks('Heart failure', 'Readmission');
const IN_SEARCH = blocks('Heart failure', 'Telehealth');

function setUp(protocol = protocolHolding({document: IN_PROTOCOL})) {
  servePubmed();
  const register = serveRegister();
  const list = serveSearches(() => []);
  const strategy = serveStrategy(strategyRead(IN_SEARCH, 9));
  return {protocol, register, list, strategy, open: () => renderSearch(REGISTER_PATH, {protocol})};
}

const panel = async () =>
  within((await screen.findByRole('heading', {name: 'Search ClinicalTrials.gov'})).closest('section') as HTMLElement);
const box = async (name: string) => (await panel()).findByRole('checkbox', {name});
const button = async (name: string) => (await panel()).getByRole('button', {name});
const press = async (name: string) => userEvent.click(await button(name));
/** Both reads have answered: Check may be pressed. */
const ready = async () => {
  await waitFor(async () => expect(await button('Check')).toHaveAttribute('aria-disabled', 'false'));
};
async function checkBoth() {
  await userEvent.click(await box('Heart failure'));
  await userEvent.click(await box('Readmission'));
  await ready();
  await press('Check');
  await (await panel()).findByText('1,410 studies');
}
const lookAgain = async () => {
  await act(() => focusManager.setFocused(false));
  await act(() => focusManager.setFocused(true));
};

afterEach(() => focusManager.setFocused(undefined));

describe('whose concepts the register panel searches', () => {
  it('saved: the concepts of the protocol, its version in the check and the run, and says so', async () => {
    const {register, open} = setUp();
    open();
    expect(await (await panel()).findByText(FROM_PROTOCOL)).toBeInTheDocument();
    await checkBoth();
    expect(screen.queryByRole('checkbox', {name: 'Telehealth'})).toBeNull();
    const pick = {strategy_version: 4, concept_ids: ['Heart failure', 'Readmission']};
    expect(register.checks).toEqual([pick]);
    await press('Run');
    await waitFor(() => expect(register.runs).toMatchObject([pick]));
  });

  it('saved, with an unsaved strategy in Search: Check stays open', async () => {
    const {register, open} = setUp();
    open();
    await box('Readmission');
    act(() => patchStrategyDraft('p1', {local: {document: blocks('Edited'), base: strategyRead(IN_SEARCH, 9)}}));
    await checkBoth();
    expect(screen.queryByText('Save your changes first.')).toBeNull();
    expect(register.checks).toMatchObject([{strategy_version: 4}]);
  });

  it('saved, and the strategy in Search is not read yet: the concepts of the protocol are there', async () => {
    const {strategy, open} = setUp();
    strategy.hold();
    open();
    expect(await box('Readmission')).toBeInTheDocument();
  });

  it.each([
    ['typed', {origin: 'typed', protocol_text: 'asthma'}],
    ['none', {}],
  ] as const)('%s: the strategy in Search, and says so', async (_, read) => {
    const {protocol, register, open} = setUp();
    protocol.query.read = protocolQueryRead(read);
    open();
    expect(await (await panel()).findByText(FROM_WORKING)).toBeInTheDocument();
    expect(screen.queryByText(FROM_PROTOCOL)).toBeNull();
    await userEvent.click(await box('Telehealth'));
    await ready();
    await press('Check');
    await waitFor(() => expect(register.checks).toEqual([{strategy_version: 9, concept_ids: ['Telehealth']}]));
  });

  it('an API without the protocol query: the strategy in Search', async () => {
    const {protocol, open} = setUp();
    protocol.query.fail = () => refusal(404, 'NOT_FOUND');
    open();
    expect(await box('Telehealth')).toBeInTheDocument();
    expect((await panel()).getByText(FROM_WORKING)).toBeInTheDocument();
  });

  it('no strategy anywhere: nothing is said of its concepts', async () => {
    const {protocol, strategy, open} = setUp();
    protocol.query.read = protocolQueryRead();
    strategy.stored = null;
    open();
    expect(await (await panel()).findByText('Build a search first. Its concepts are used here.')).toBeInTheDocument();
    expect(screen.queryByText(FROM_WORKING)).toBeNull();
  });

  it('a saved text strategy needs concepts', async () => {
    const {open} = setUp(protocolHolding({document: textStrategy()}));
    open();
    expect(await (await panel()).findByText(/Your strategy is a pasted query/)).toBeInTheDocument();
    expect((await panel()).getByText(FROM_PROTOCOL)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('while the protocol is read', () => {
  it('the resolver answers late: a skeleton, no concept shown twice', async () => {
    const {protocol, strategy, open} = setUp();
    let release = () => {};
    protocol.query.hold = new Promise<void>((resolve) => (release = resolve));
    open();
    await panel();
    await waitFor(() => expect(strategy.gets).toBeGreaterThan(0));
    await settle();
    expect((await panel()).getByTestId('strategy-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    release();
    expect(await box('Readmission')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.queryByTestId('strategy-skeleton')).toBeNull();
  });

  it('the resolver fails: Try again, nothing sent', async () => {
    const {protocol, register, open} = setUp();
    protocol.query.fail = lostAnswer;
    open();
    const again = await (await panel()).findByRole('button', {name: 'Try again'}, {timeout: 4000});
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect((await panel()).queryByRole('button', {name: 'Check'})).toBeNull();
    protocol.query.fail = null;
    await userEvent.click(again);
    expect(await box('Readmission')).toBeInTheDocument();
    expect([register.checks, register.asked, register.runs]).toEqual([[], [], []]);
  });

  it('the searches fail, and the section offers Try again: the panel says why it is off, without a second one', async () => {
    const {list, open} = setUp();
    open();
    await checkBoth();
    list.fail = lostAnswer;
    await lookAgain();
    expect(await (await panel()).findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    expect(screen.getByText('Could not load the searches')).toBeInTheDocument();
    for (const name of ['Check', 'Run']) expect(await button(name)).toHaveAccessibleDescription(UNREAD);
    expect((await panel()).queryByRole('button', {name: 'Try again'})).toBeNull();
    const beside = screen.getByText('Could not load the searches').parentElement as HTMLElement;
    list.fail = null;
    await userEvent.click(within(beside).getByRole('button', {name: 'Try again'}));
    await ready();
    expect(screen.queryByText(UNREAD)).toBeNull();
  }, 10_000);

  it('a viewer at the address of the panel is still told that the protocol was not read', async () => {
    const {protocol, open} = setUp();
    serveSearches(() => [], false);
    protocol.query.fail = lostAnswer;
    open();
    expect(await screen.findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
    expect(screen.queryByRole('heading', {name: 'Search ClinicalTrials.gov'})).toBeNull();
  });

  it('a protocol saved meanwhile outdates the result and keeps the ticks', async () => {
    const {protocol, register, open} = setUp();
    open();
    await checkBoth();
    protocol.query.read = {...protocol.query.read, document: blocks('Heart failure', 'Elderly'), strategy_version: 5};
    await lookAgain();
    expect(await box('Elderly')).not.toBeChecked();
    expect(await box('Heart failure')).toBeChecked();
    expect(screen.getByText('Outdated. Check again.')).toBeInTheDocument();
    // Told by ink, not by transparency: it still reads.
    expect(screen.getByText('1,410 studies').closest(EARLIER_LOOK)).not.toBeNull();
    expect(await button('Run')).toBeDisabled();
    await ready();
    await press('Check');
    await waitFor(() => expect(register.checks.at(-1)).toEqual({strategy_version: 5, concept_ids: ['Heart failure']}));
  });

  it('a run refused for a changed strategy reads the protocol again', async () => {
    const {protocol, register, open} = setUp();
    open();
    await checkBoth();
    register.started = () => refusal(409, 'STRATEGY_CHANGED');
    protocol.query.read = {...protocol.query.read, document: blocks('Heart failure', 'Elderly'), strategy_version: 5};
    await press('Run');
    expect(await box('Elderly')).toBeInTheDocument();
    expect(await box('Heart failure')).toBeChecked();
    expect(screen.getByRole('alert')).toHaveTextContent('The strategy was changed.');
  });

  it.each([
    ['refused', () => refusal(502, 'EXTERNAL_SERVICE_ERROR')],
    ['lost', lostAnswer],
  ])('a %s run reads the protocol and the searches again, and Run is off until both answered', async (_, answer) => {
    const {protocol, register, list, open} = setUp();
    open();
    await checkBoth();
    register.started = answer;
    const [reads, lists] = [protocol.query.gets, list.count];
    let release = () => {};
    protocol.query.hold = new Promise<void>((resolve) => (release = resolve));
    await press('Run');
    await (await panel()).findByRole('alert');
    await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(reads));
    await settle();
    expect(list.count).toBeGreaterThan(lists);
    expect(await button('Run')).toHaveAttribute('aria-disabled', 'true');
    await press('Run');
    expect(register.runs).toHaveLength(1);
    release();
    await ready();
    expect(await button('Run')).toHaveAttribute('aria-disabled', 'false');
  });

  it.each(['the second read answers', 'it fails'])('a tick outlives a window focus, %s', async (how) => {
    const {protocol, register, open} = setUp();
    open();
    await checkBoth();
    const check = await button('Check');
    check.focus();
    let release = () => {};
    protocol.query.hold = new Promise<void>((resolve) => (release = resolve));
    if (how === 'it fails') protocol.query.fail = lostAnswer;
    await lookAgain();
    const isOff = async () => {
      for (const name of ['Check', 'Run']) {
        expect(await button(name)).toHaveAttribute('aria-disabled', 'true');
        await userEvent.click(await button(name));
      }
      expect(await box('Heart failure')).toBeChecked();
      expect(register.checks).toHaveLength(1);
      expect(register.runs).toHaveLength(0);
    };
    // The same button: it kept the focus it had.
    expect(check).toHaveFocus();
    await isOff();
    release();
    protocol.query.hold = null;
    if (how === 'it fails') {
      expect(await (await panel()).findByText(UNREAD, {}, {timeout: 4000})).toBeInTheDocument();
      await isOff();
      expect(await button('Run')).toHaveAccessibleDescription(UNREAD);
      protocol.query.fail = null;
      await press('Try again');
      expect(document.body).not.toHaveFocus();
    }
    await ready();
    expect(screen.queryByText('Outdated. Check again.')).toBeNull();
    expect((await panel()).queryByText(UNREAD)).toBeNull();
    expect(await box('Readmission')).toBeChecked();
    await press('Run');
    await waitFor(() => expect(register.runs).toHaveLength(1));
  });
});
