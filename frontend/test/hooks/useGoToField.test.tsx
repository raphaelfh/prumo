import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {useGoToField} from '@/hooks/protocol/useGoToField';
import {useProtocolDocument} from '@/hooks/protocol/useProtocolDocument';
import {fieldId} from '@/lib/protocol/fields';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
const wrapper = ({children}: {children: ReactNode}) => (
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>{children}</MemoryRouter>
  </QueryClientProvider>
);
const frame = () => act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

describe('useGoToField', () => {
  it('waits some frames for a field that is not drawn yet', async () => {
    server.use(...createProtocolServer().handlers);
    const initial = protocolReadWith({});
    const {result} = renderHook(() => useGoToField(useProtocolDocument('p1', initial)), {wrapper});
    const field = document.createElement('input');
    field.id = fieldId('protocol_metadata.publication_plans');
    onTestFinished(() => field.remove());
    act(() => result.current('protocol_metadata.publication_plans'));
    await frame();
    document.body.append(field);
    await frame();
    await frame();
    expect(field).toHaveFocus();
  });
});
