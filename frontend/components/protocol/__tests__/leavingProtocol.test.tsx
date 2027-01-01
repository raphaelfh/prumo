/**
 * Leaving the protocol with unsaved edits, over the real page and a fake server that merges by the
 * server's own rule: when it asks, what *Save and leave* does, and what keeps the person here.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {GuardedLink} from '@/components/layout/GuardedLink';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {CLASH_FIRST_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const Slot = () => <>{useHeaderActions()}</>;
const Where = () => <div data-testid="where">{useLocation().search}</div>;

function mount({values = {}, read}: {values?: Parameters<typeof protocolReadWith>[0]; read?: ProtocolRead} = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  if (read) server.use(http.get('*/api/v1/projects/p1/protocol', () => HttpResponse.json({ok: true, data: read})));
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage key="p1" projectId="p1" projectName="Heart study" />
          <LeaveGuardDialog />
          <GuardedLink to="/projects/p1?tab=overview">leave</GuardedLink>
          <GuardedLink to="/projects/p1?tab=protocol&section=methods">same page</GuardedLink>
          <Where />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {fake};
}

const title = () => screen.findByLabelText('Title');
const edit = async (label: string, text: string) => fireEvent.change(await screen.findByLabelText(label), {target: {value: text}});

describe('ProtocolPage: leaving', () => {
  it('asks when unsaved edits would be lost; another section of the page does not', async () => {
    mount();
    await edit('Title', 'New');
    await userEvent.click(screen.getByRole('link', {name: 'same page'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await userEvent.click(screen.getByRole('link', {name: 'leave'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('does not ask when nothing is edited', async () => {
    mount();
    await title();
    await act(async () => userEvent.click(screen.getByRole('link', {name: 'leave'})));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  const saveAndLeave = async () => {
    await userEvent.click(screen.getByRole('link', {name: 'leave'}));
    await userEvent.click(await screen.findByRole('button', {name: 'Save and leave'}));
  };
  const here = () => expect(screen.getByTestId('where')).toHaveTextContent('?tab=protocol');
  const noQuestion = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

  it('Save and leave saves the protocol, then goes', async () => {
    const {fake} = mount();
    await edit('Title', 'New');
    await saveAndLeave();
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('?tab=overview'));
    expect(fake.stored('review_title')).toBe('New');
    expect(fake.saves()).toHaveLength(1);
    await noQuestion();
  });

  it('a field past its limit: nothing is sent, and the person stays at the field', async () => {
    const {fake} = mount();
    const methods = within(await screen.findByRole('region', {name: 'Methods'}));
    await userEvent.click(methods.getByRole('button', {name: 'More details'}));
    await edit('Certainty of evidence', 'x'.repeat(2001));
    await saveAndLeave();
    await waitFor(() => expect(screen.getByLabelText('Certainty of evidence')).toHaveFocus());
    await noQuestion();
    expect(screen.getByLabelText('Certainty of evidence')).toBeInvalid();
    expect(fake.saves()).toHaveLength(0);
    here();
  });

  it('a conflict: the person stays, at its first choice, and is not offered to save while it waits', async () => {
    const {fake} = mount({values: {review_title: 'Stored'}});
    await edit('Title', 'Mine');
    fake.externalWrite({review_title: 'Theirs'});
    await saveAndLeave();
    await waitFor(() => expect(document.getElementById(CLASH_FIRST_BUTTON_ID)).toHaveFocus());
    await noQuestion();
    expect(screen.getByLabelText('Title')).toHaveValue('Mine');
    here();

    await userEvent.click(screen.getByRole('link', {name: 'leave'}));
    expect(await screen.findByRole('button', {name: 'Leave without saving'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Save and leave'})).toBeNull();
  });

  it('a failure: it is said, and the person stays with the edits', async () => {
    const {fake} = mount();
    await edit('Title', 'New');
    fake.failSaves('network');
    await saveAndLeave();
    await noQuestion();
    expect(toast.error).toHaveBeenCalled();
    expect(screen.getByLabelText('Title')).toHaveValue('New');
    here();
  });

  it('a reason removed after screening began is for the save dialog: it opens, and nothing is saved yet', async () => {
    const {fake} = mount({
      values: {'eligibility_criteria.exclusion': ['no children']},
      read: protocolReadWith({'eligibility_criteria.exclusion': ['no children']}, {screening_began_at: '2026-01-01T00:00:00Z'}),
    });
    await userEvent.click(await screen.findByRole('button', {name: /^Remove item 1/}));
    await saveAndLeave();
    const dialog = await screen.findByRole('dialog', {name: 'Save changes'});
    expect(dialog).toHaveTextContent('no children');
    expect(fake.saves()).toHaveLength(0);
    here();
  });
});
