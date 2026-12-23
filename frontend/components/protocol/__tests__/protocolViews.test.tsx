/**
 * Document and Board are two views of one page: going between them is not leaving it.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
const slot = () => within(screen.getByTestId('slot'));
const edit = async (label: string, text: string) => fireEvent.change(await screen.findByLabelText(label), {target: {value: text}});

/** The rail's two entries of the page, as the shell navigates them. */
function Rail() {
  const go = useGuardedNavigate();
  return (
    <>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol&protocolTab=board')}>
        board view
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol')}>
        document view
      </button>
      <output data-testid="where">{useLocation().search}</output>
    </>
  );
}

describe('ProtocolPage: the two views', () => {
  it('switching between Document and Board asks nothing and keeps the unsaved edits', async () => {
    server.use(...createProtocolServer({}).handlers);
    render(
      <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
        <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
          <HeaderActionsProvider>
            <Slot />
            <ProtocolPage projectId="p1" projectName="Heart study" />
            <LeaveGuardDialog />
            <Rail />
          </HeaderActionsProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await edit('Title', 'New');
    for (const view of ['board view', 'document view']) {
      await userEvent.click(screen.getByRole('button', {name: view}));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByTestId('where').textContent?.includes('protocolTab=board')).toBe(view === 'board view');
      expect(slot().getByRole('button', {name: 'Save'})).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Title')).toHaveValue('New');
  });
});
