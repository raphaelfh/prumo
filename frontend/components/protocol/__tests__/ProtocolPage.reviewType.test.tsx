/** What the whole page calls things, and says, by the review type. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
const slot = () => within(screen.getByTestId('slot'));

function mount(values: Parameters<typeof createProtocolServer>[0]) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName="Heart study" />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fake;
}

describe('ProtocolPage by review type', () => {
  it.each([
    ['scoping', 'Copied. PROSPERO does not accept scoping reviews: OSF does.'],
    ['interventional', 'PROSPERO protocol copied to clipboard'],
  ])('Copy for PROSPERO on a %s review says where it can go', async (type, said) => {
    const user = userEvent.setup();
    mount({review_type: type});
    await screen.findByLabelText('Title');
    await user.click(slot().getByRole('button', {name: 'More actions'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'}));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(said));
  });

  it('a diagnostic review names the Target condition in a clash', async () => {
    const fake = mount({review_type: 'diagnostic'});
    fireEvent.change(await screen.findByLabelText('Target condition'), {target: {value: 'Mine'}});
    fake.externalWrite({condition_studied: 'Theirs'});
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    const clash = await screen.findByRole('list', {name: 'Fields that changed under you'});
    expect(within(clash).getByText('Target condition')).toBeInTheDocument();
  });
});
