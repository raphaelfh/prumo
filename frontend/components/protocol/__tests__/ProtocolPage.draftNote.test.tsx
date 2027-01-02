/** A draft noted for a page that cannot start it: the read failed, or the person cannot edit. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider} from '@/contexts/HeaderActionsContext';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {clearStartText, keepStartText, setArrival, startTextOf, takeArrival} from '@/stores/protocolStartText';
import {serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol';
const empty = (can_edit = true): ProtocolRead => protocolReadWith({}, {is_empty: true, is_unstarted: true, version: null, can_edit});

/** The page over a fake server that answers `read`, after one failed read when asked. */
function mount(read: ProtocolRead, {failFirstRead = false} = {}) {
  server.use(...createProtocolServer({}).handlers);
  let calls = 0;
  server.use(
    http.get(ROUTE, () =>
      failFirstRead && calls++ === 0
        ? HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})
        : HttpResponse.json({ok: true, data: read}),
    ),
  );
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <ProtocolPage projectId="p1" projectName="Heart study" />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(() => clearStartText('p1'));

describe('ProtocolPage: a noted draft', () => {
  it('a draft noted while the protocol cannot be read: nothing is sent; Try again sends it once', async () => {
    const drafts = serveDraft();
    keepStartText('p1', 'Do statins help?');
    setArrival('p1', 'draft');
    mount(empty(), {failFirstRead: true});
    const retry = await screen.findByRole('button', {name: 'Try again'});
    expect(drafts.posts).toHaveLength(0);
    await userEvent.click(retry);
    await waitFor(() => expect(drafts.posts).toHaveLength(1));
    await pause();
    expect(drafts.posts).toHaveLength(1);
  });

  it('a draft noted for a protocol I cannot edit: nothing is sent and the text stays held', async () => {
    const drafts = serveDraft();
    keepStartText('p1', 'Do statins help?');
    setArrival('p1', 'draft');
    mount(empty(false));
    await screen.findByLabelText('Title');
    await pause();
    expect(drafts.posts).toHaveLength(0);
    expect(takeArrival('p1', 'draft')).toBe(false);
    expect(startTextOf('p1')).toBe('Do statins help?');
  });
});
