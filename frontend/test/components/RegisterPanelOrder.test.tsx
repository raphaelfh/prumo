/** The register panel opened after Search left a strategy whose save has not ended well, or not yet. */
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  renderSearch,
  servePubmed,
  serveRegister,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
  termAction,
} from '@/test/helpers/searchHarness';
import {strategySessionOf} from '@/stores/strategyDrafts';

const UNSAVED = 'Save your changes first.';
const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));

function setUp() {
  servePubmed();
  serveSearches(() => []);
  const register = serveRegister();
  const strategy = serveStrategy(strategyRead(blocksStrategy(word('asthma'), word('wheeze'))));
  renderSearch(STRATEGY_PATH);
  return {register, strategy};
}

/** Goes to Sources before the save delay ends, opens the panel and picks its concept. */
async function openPanel() {
  await press('Sources view');
  await press('Search ClinicalTrials.gov');
  await userEvent.click(await screen.findByRole('checkbox', {name: 'Population'}));
}

describe('RegisterPanel, opened after an edit in Search', () => {
  it('waits for the save under way, then checks its version', async () => {
    const {register, strategy} = setUp();
    await screen.findByRole('button', {name: 'Options for wheeze'});
    const release = strategy.hold();
    await termAction('wheeze', 'Remove');
    await openPanel();
    await waitFor(() => expect(strategy.puts).toHaveLength(1));
    expect(screen.getByText(UNSAVED)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Check'})).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Check'})).toBeEnabled());
    expect(screen.queryByText(UNSAVED)).toBeNull();
    await press('Check');
    await waitFor(() => expect(register.checks).toMatchObject([{strategy_version: 2}]));
  });

  it('stays closed over a save that found another version', async () => {
    const {register, strategy} = setUp();
    await screen.findByRole('button', {name: 'Options for wheeze'});
    strategy.stored = strategyRead(blocksStrategy(word('theirs')), 2);
    await termAction('wheeze', 'Remove');
    await openPanel();
    await waitFor(() => expect(strategySessionOf('p1').conflict).not.toBeNull());
    expect(await screen.findByText(UNSAVED)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Check'})).toBeDisabled();
    expect(register.checks).toEqual([]);
  });
});
