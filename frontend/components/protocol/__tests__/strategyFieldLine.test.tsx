/** Under the document's search strategy: whether its text holds the working strategy, and the way to it. */
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  DOCUMENT_PATH,
  lostAnswer,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import type {ProtocolQueryRead} from '@/services/strategyService';

const SAME = 'Same as the working strategy';
const DIFFERENT = 'Different from the working strategy';
const savedQuery = (query_text: string, protocol_text = query_text) =>
  protocolQueryRead({origin: 'saved', protocol_text, query_text});

function open(read: ProtocolQueryRead, strategy: ReturnType<typeof strategyRead> | null = strategyRead(textStrategy('asthma'))) {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategy);
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: read.protocol_text});
  protocol.query.read = read;
  renderSearch(DOCUMENT_PATH, {protocol});
  return {api, protocol};
}
const field = () => screen.findByLabelText('Search strategy');
/** The field with what stands under it. */
const place = async () => within((await field()).parentElement as HTMLElement);
const openSearch = async () => (await place()).findByRole('button', {name: 'Open Search'});

describe('the line under the search strategy of the document', () => {
  it.each([
    ['asthma', SAME],
    ['wheeze', DIFFERENT],
  ])('the strategy field says whether it is the working strategy: %s', async (query, words) => {
    open(savedQuery(query));
    expect(await (await place()).findByText(words)).toBeVisible();
    expect(await openSearch()).toBeVisible();
  });

  it('with a note before and after the query it is the same', async () => {
    open(savedQuery('asthma', 'PubMed:\nasthma\nRun by Ana.'));
    expect(await (await place()).findByText(SAME)).toBeVisible();
  });

  it('typed text is different', async () => {
    open(protocolQueryRead({origin: 'typed', protocol_text: 'asthma'}));
    expect(await (await place()).findByText(DIFFERENT)).toBeVisible();
  });

  it('an unsaved edit of the field changes nothing', async () => {
    open(savedQuery('asthma'));
    await (await place()).findByText(SAME);
    fireEvent.change(await field(), {target: {value: 'something else'}});
    expect((await place()).getByText(SAME)).toBeVisible();
  });

  it('Open Search goes there with an edit unsaved, and the view has the focus', async () => {
    open(savedQuery('asthma'));
    fireEvent.change(await screen.findByLabelText('Title'), {target: {value: 'A new title'}});
    await userEvent.click(await openSearch());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const box = await screen.findByRole('textbox', {name: 'PubMed query'});
    expect(window.location.pathname + window.location.search).toBe(STRATEGY_PATH);
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(box);
    await userEvent.click(screen.getByRole('button', {name: 'Document view'}));
    expect(await screen.findByLabelText('Title')).toHaveValue('A new title');
  });

  it('without a strategy it only offers Open Search', async () => {
    const {api, protocol} = open(protocolQueryRead({origin: 'typed', protocol_text: 'asthma'}), null);
    await openSearch();
    await waitFor(() => expect(api.gets).toBe(1));
    expect(screen.queryByText(SAME)).toBeNull();
    expect(screen.queryByText(DIFFERENT)).toBeNull();
    // Nothing to compare: nothing is asked.
    expect(protocol.query.gets).toBe(0);
  });

  it('with nothing in the protocol it only offers Open Search', async () => {
    const {protocol} = open(protocolQueryRead());
    await openSearch();
    await waitFor(() => expect(protocol.query.gets).toBe(1));
    expect(screen.queryByText(DIFFERENT)).toBeNull();
  });

  it('an error shows only Open Search', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(textStrategy('asthma')));
    const protocol = createProtocolServer({search_strategy: 'asthma'});
    protocol.query.fail = lostAnswer;
    renderSearch(DOCUMENT_PATH, {protocol});
    await openSearch();
    await waitFor(() => expect(protocol.query.gets).toBeGreaterThan(0));
    expect(screen.queryByText(SAME)).toBeNull();
    expect(screen.queryByText(DIFFERENT)).toBeNull();
    expect(screen.queryByText('Could not compare with the protocol')).toBeNull();
  });
});
