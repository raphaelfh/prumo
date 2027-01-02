/**
 * In the browser's own history: a section pressed while the page on screen still has a request of its own
 * to take out of the address. The press stands, and what it asked for is done.
 */
import {notifyManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {http} from 'msw';
import {useEffect} from 'react';
import {BrowserRouter, useNavigate, type NavigateFunction} from 'react-router';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

let navigate: NavigateFunction;
function Press() {
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  }, [go]);
  return null;
}

beforeEach(() => {
  // As in the browser: what the server answers is drawn by itself, not in one batch with the press.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  notifyManager.setScheduler((callback) => callback());
});
afterEach(() => {
  vi.unstubAllGlobals();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

const AT = '/projects/p1?tab=protocol';
const empty = () => protocolReadWith({}, {is_empty: true, is_unstarted: true, version: null});
const written = () => protocolReadWith({});

it.each([
  {of: 'the start box', read: empty, at: '&section=overview', state: {goToSection: true}},
  {of: 'a section', read: written, at: '&section=overview', state: {goToSection: true}},
  {of: 'a field', read: written, at: '', state: {goToField: 'protocol_metadata.review_question'}},
  {of: 'the board', read: written, at: '&view=board', state: {switchedView: true}},
  {of: 'the search strategy', read: written, at: '&view=search', state: {goToField: 'search_strategy'}},
])('the protocol is read after Methods was pressed on a page asked for $of', async ({read, at, state}) => {
  server.use(
    http.get('*/api/v1/projects/p1/protocol', () => new Promise<never>(() => {})),
    ...createProtocolServer({}).handlers,
  );
  window.history.replaceState({usr: state, key: 'asked', idx: 0}, '', AT + at);
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <HeaderActionsProvider>
          <ProtocolPage projectId="p1" projectName="Heart" />
          <Press />
        </HeaderActionsProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0));

  void navigate(`${AT}&section=methods`, {state: {goToSection: true}});
  client.setQueryData(protocolKeys.document('p1'), read());

  await waitFor(() => expect(screen.getByRole('region', {name: 'Methods'})).toHaveFocus());
  // Its own request was taken: nothing is asked for any more.
  await waitFor(() => expect(window.history.state).toMatchObject({idx: 1, usr: null}));
  expect(window.location.search).toBe('?tab=protocol&section=methods');
});
