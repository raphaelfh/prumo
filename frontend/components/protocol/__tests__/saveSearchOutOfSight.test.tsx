/** A save to the protocol that ends while the Search view is hidden, or its page is gone. */
import {act, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));

import {clearAllStartText} from '@/stores/protocolStartText';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  lostAnswer,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';

const FAILED = 'Could not save to the protocol. Try again.';
const LEFT = 'The strategy was not saved to the protocol.';
const ID = 'search-save-p1';
const WAYS = [['the document', 'Document view'], ['Sources', 'Sources view']] as const;

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

/** Pressed, and not answered until `release`. */
async function saving(before?: (protocol: ReturnType<typeof createProtocolServer>) => void, text = '') {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: text});
  if (text) protocol.query.read = protocolQueryRead({origin: 'typed', protocol_text: text});
  protocol.search.strategy = () => api.stored;
  before?.(protocol);
  let release = () => {};
  protocol.search.hold = new Promise<void>((resolve) => (release = resolve));
  renderSearch(STRATEGY_PATH, {protocol});
  const button = await screen.findByRole('button', {name: 'Save to protocol'});
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'));
  await userEvent.click(button);
  await waitFor(() => expect(protocol.search.posts).toHaveLength(1));
  return {protocol, release: () => act(async () => release())};
}
const told = async () => {
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  const [message, options] = vi.mocked(toast.error).mock.calls[0];
  return {message, options: options as unknown as {id: string; description: string; duration: number; action: {label: string; onClick: (event: unknown) => void}}};
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => clearAllStrategyDrafts());

describe('a save that ends out of sight', () => {
  it('a save that fails after going to the document is said there', async () => {
    const {release} = await saving(({search}) => void (search.fail = lostAnswer));
    await press('Document view');
    await release();
    const {message, options} = await told();
    expect(message).toBe(LEFT);
    expect(options).toMatchObject({id: ID, description: FAILED, duration: Infinity, action: {label: 'Open Search'}});
    vi.mocked(toast.dismiss).mockClear();
    const preventDefault = vi.fn();
    act(() => options.action.onClick({preventDefault}));
    expect(preventDefault).toHaveBeenCalled();
    expect(await screen.findByText(FAILED)).toBeVisible();
    expect(screen.getByText(FAILED)).toHaveAttribute('role', 'alert');
    expect(toast.dismiss).toHaveBeenCalledWith(ID);
  });

  it('a save refused after leaving for Sources is said there', async () => {
    const {release} = await saving(undefined, 'typed by hand');
    await press('Sources view');
    await release();
    const {message, options} = await told();
    expect(message).toBe(LEFT);
    expect(options.description).toBe('The protocol holds something else. Choose in Search what to keep.');
    act(() => options.action.onClick({preventDefault: vi.fn()}));
    await waitFor(() => expect(window.location.search).toBe('?tab=protocol&protocolTab=search'));
  });

  it('a field refused after going to the document is said there, and nobody is moved', async () => {
    const errors = [{type: 'value_error', loc: ['body', 'fields', 'protocol_metadata', 'databases', 0], msg: 'Not a database'}];
    const {release} = await saving(
      ({search}) =>
        void (search.fail = () =>
          HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors}}}, {status: 422})),
    );
    await press('Board view');
    await release();
    expect((await told()).options.description).toBe('A field of the search was refused. Open Search to see it.');
    expect(window.location.search).toContain('protocolTab=board');
    // The outcome waits in the view.
    await press('Strategy view');
    expect(await screen.findByText(FAILED)).toBeVisible();
  });

  it.each(WAYS)('neither message holds a word of the query: %s', async (_, way) => {
    const {release} = await saving(undefined, 'secretword by hand');
    await press(way);
    await release();
    const said = JSON.stringify(await told());
    for (const word_ of ['asthma', 'secretword', 'Population']) expect(said).not.toContain(word_);
  });

  it('it goes at a sign-out', async () => {
    const {release} = await saving(({search}) => void (search.fail = lostAnswer));
    await press('Sources view');
    await release();
    await told();
    vi.mocked(toast.dismiss).mockClear();
    act(() => clearAllStartText());
    expect(toast.dismiss).toHaveBeenCalledWith(ID);
  });

  it.each(WAYS)('a save that ends well out of sight says nothing: %s', async (_, way) => {
    const {protocol, release} = await saving();
    await press(way);
    await release();
    expect(protocol.stored('search_strategy')).toBe('("asthma"[tiab])');
    await wait(100);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each(WAYS)('after a change of account nothing is told: %s', async (_, way) => {
    const {release} = await saving(({search}) => void (search.fail = lostAnswer));
    await press(way);
    act(() => clearAllStartText());
    await release();
    await wait(100);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
