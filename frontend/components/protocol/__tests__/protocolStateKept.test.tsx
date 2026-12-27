/** The state line while the protocol's query is read again: kept over a save of the strategy, never over another protocol. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';

const DIFFERENT = 'Different from the protocol';
const MENU = {name: 'What to do about the difference'};
const save = () => screen.getByRole('button', {name: 'Save to protocol'});

/** The protocol holds another query, and says so; its next read waits for the function returned. */
async function different() {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  const wheeze = blocksStrategy(word('wheeze'));
  const {query_text} = strategyRead(wheeze);
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: query_text});
  protocol.query.read = protocolQueryRead({
    origin: 'saved',
    protocol_text: query_text,
    query_text,
    document: wheeze,
    strategy_version: 1,
    saved_at: '2026-12-20T12:00:00Z',
  });
  renderSearch(STRATEGY_PATH, {protocol});
  await screen.findByText(DIFFERENT);
  await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled', 'true'));
  let release = () => {};
  protocol.query.hold = new Promise<void>((resolve) => (release = resolve));
  return {api, protocol, release: () => act(async () => release())};
}

afterEach(() => clearAllStrategyDrafts());

it('keeps its words and its menu while another version of the strategy is compared, and Save waits', async () => {
  const {api, protocol, release} = await different();
  await userEvent.type(screen.getByRole('textbox', {name: 'Add a word or a phrase'}), 'sepsis{Enter}');
  await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
  await waitFor(() => expect(protocol.query.gets).toBe(2));
  expect(screen.getByText(DIFFERENT)).toBeVisible();
  expect(screen.getByRole('button', MENU)).toBeVisible();
  expect(save()).toHaveAttribute('aria-disabled', 'true');
  expect(save()).toHaveAccessibleDescription('Reading what the protocol has.');
  await release();
  await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled', 'true'));
  expect(within(screen.getByRole('complementary')).getByText(DIFFERENT)).toBeVisible();
});

it('says nothing while another version of the protocol is read', async () => {
  const {protocol, release} = await different();
  protocol.externalWrite({search_strategy: ''});
  protocol.query.read = protocolQueryRead();
  await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(1));
  await waitFor(() => expect(screen.queryByText(DIFFERENT)).toBeNull());
  expect(screen.queryByRole('button', MENU)).toBeNull();
  await release();
  expect(await screen.findByText('Not in the protocol yet')).toBeVisible();
});
