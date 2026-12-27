/** Leaving Sources asks about its own panels alone: a strategy the Search view left behind saves itself. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
} from '@/test/helpers/searchHarness';
import {strategySessionOf} from '@/stores/strategyDrafts';

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const box = () => screen.findByRole('textbox', {name: 'PubMed query'});

it('Sources asks about a pasted query, and Leave without saving still lets a strategy left by Search be saved', async () => {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead());
  renderSearch(STRATEGY_PATH);
  await box();
  const release = api.hold();
  await userEvent.type(await box(), ' more');
  await press('Sources view');
  await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 500});
  await press('Go to the paste panel');
  await userEvent.type(await box(), 'pasted');
  await press('Go to PRISMA');
  const question = await screen.findByRole('alertdialog', {name: 'Leave without saving?'});
  await userEvent.click(within(question).getByRole('button', {name: 'Leave without saving'}));
  await waitFor(() => expect(window.location.search).toBe('?tab=prisma'));
  expect(strategySessionOf('p1').local?.document).toMatchObject({query_text: 'asthma more'});
  act(() => release());
  await waitFor(() => expect(api.stored).toMatchObject({row_version: 2, document: {query_text: 'asthma more'}}));
  await waitFor(() => expect(strategySessionOf('p1')).toMatchObject({status: 'idle', local: {base: {row_version: 2}}}));
  expect(api.puts).toHaveLength(1);
});
