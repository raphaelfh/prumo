/** The published strategies and filters a strategy builds on. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  openNote,
  renderSearch,
  REUSED_NOTE,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

function start(document: StrategyDocument = blocksStrategy(word('asthma')), canReview = true) {
  serveSearches(() => [], canReview);
  const api = serveStrategy(strategyRead(document), {canReview});
  servePubmed();
  const view = renderSearch(STRATEGY_PATH);
  return {api, view};
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const open = () => openNote(REUSED_NOTE);
const field = (name: string) => screen.getByRole('textbox', {name});
const submit = () => {
  const form = screen.getByRole('form', {name: REUSED_NOTE});
  return userEvent.click(within(form).getByRole('button', {name: 'Add this source'}));
};

describe('ReusedSources', () => {
  it('a reused filter is saved with its reference and shown again', async () => {
    const {api, view} = start();
    await open();
    await userEvent.click(screen.getByRole('radio', {name: 'Published filter'}));
    await userEvent.type(field('What you took from it'), 'The trial terms');
    await submit();
    expect(screen.getByRole('alert')).toHaveTextContent('Write what you took from it and the reference.');
    expect(field('Reference')).toBeInvalid();
    expect(field('Reference')).toHaveAccessibleDescription('Write what you took from it and the reference.');
    expect(field('What you took from it')).toBeValid();
    await userEvent.type(field('Reference'), 'Cochrane Handbook 6.5');
    await submit();
    expect(screen.queryByRole('textbox', {name: 'Reference'})).toBeNull();
    expect(document.activeElement).toContainElement(screen.getByRole('button', {name: 'Add a source'}));
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    const source = {kind: 'filter', note: 'The trial terms', reference: 'Cochrane Handbook 6.5'};
    expect(api.puts[0].document).toMatchObject({reused: [source]});

    view.unmount();
    renderSearch(STRATEGY_PATH);
    expect(await screen.findByText('Cochrane Handbook 6.5')).toBeInTheDocument();
    expect(screen.getByText('The trial terms')).toBeInTheDocument();
    expect(screen.getByText('Published filter')).toBeInTheDocument();
  });

  it('removing a source takes it off', async () => {
    const source = {kind: 'strategy', note: 'Outcomes', reference: 'Doe 2020'};
    const {api} = start({...blocksStrategy(word('asthma')), reused: [source]} as StrategyDocument);
    await open();
    await press('Remove Doe 2020');
    // Nothing is left to press but the form: the row keeps the focus.
    expect(document.activeElement).toContainElement(field('Reference'));
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({reused: []});
  });

  it('a viewer sees limits, articles and sources with no control', async () => {
    const document = {
      ...blocksStrategy(word('asthma')),
      limits: {dates: {from_date: '2010-01-01', to_date: null, reason: 'New drug'}},
      known_articles: [{kind: 'pmid', value: '31452104'}],
      reused: [{kind: 'strategy', note: 'Outcomes', reference: 'Doe 2020'}],
    } as unknown as StrategyDocument;
    start(document, false);
    expect(await screen.findByText('New drug')).toBeInTheDocument();
    expect(screen.getByText('From 2010-01-01')).toBeInTheDocument();
    expect(screen.getByText('31452104')).toBeInTheDocument();
    expect(screen.getByText('Doe 2020')).toBeInTheDocument();
    for (const name of [/^Add a limit/, /^Add a source/, /^Remove/, /^Check these/]) {
      expect(screen.queryByRole('button', {name})).toBeNull();
    }
    expect(screen.queryByRole('textbox', {name: 'Add a PMID or DOI'})).toBeNull();
  });
});
