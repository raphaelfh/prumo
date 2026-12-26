/**
 * Under 600 the bar folds the missing total away and More actions offers it instead.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {fieldId, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {createProtocolServer, previousRead, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
const slot = () => within(screen.getByTestId('slot'));

/** A read with the first `missing` needed fields open and the others written. */
function readWithLeft(missing: number): ProtocolRead {
  const keys = protocolReadWith({}).needs.map((need) => need.key as ProtocolFieldKey);
  return protocolReadWith(Object.fromEntries(keys.slice(missing).map((key) => [key, sampleValue(key)])));
}

async function mount(read: ProtocolRead) {
  server.use(...createProtocolServer({}).handlers);
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  server.use(http.get('*/api/v1/projects/p1/protocol', () => HttpResponse.json({ok: true, data: read})));
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName="Heart study" />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText('Title');
}

/** A read with these needed fields open and every other needed field written. */
function readOpen(open: (need: ProtocolRead['needs'][number]) => boolean): ProtocolRead {
  const written = protocolReadWith({}).needs.filter((need) => !open(need)).map((need) => need.key as ProtocolFieldKey);
  return protocolReadWith(Object.fromEntries(written.map((key) => [key, sampleValue(key)])));
}
const registrationOnly = () => readOpen((need) => need.section === 'registration');
/** Five of the protocol and all of registration, registration listed first: the jump must skip it. */
function fiveAndRegistration(): ProtocolRead {
  const five = protocolReadWith({}).needs.slice(0, 5).map((need) => need.key);
  const read = readOpen((need) => need.section === 'registration' || five.includes(need.key));
  const registration = (need: ProtocolRead['needs'][number]) => need.section === 'registration';
  return {...read, needs: [...read.needs.filter(registration), ...read.needs.filter((need) => !registration(need))]};
}

/** jsdom has no container queries: this stands for the width at which the bar hides the button. */
const hideFolded = () => {
  const style = document.createElement('style');
  style.textContent = '.hidden { display: none; }';
  document.head.append(style);
  onTestFinished(() => style.remove());
};
const openMenu = async () => userEvent.click(slot().getByRole('button', {name: 'More actions'}));

describe('ProtocolPage: the missing total on a narrow bar', () => {
  it('offers what is missing in More actions when the bar has folded the total away, and goes there', async () => {
    hideFolded();
    await mount(readWithLeft(5));
    await openMenu();
    const items = await screen.findAllByRole('menuitem');
    expect(items[0]).toHaveAccessibleName('5 left');
    await userEvent.click(items[0]);
    const first = readWithLeft(5).needs.find((need) => need.missing)!.key as ProtocolFieldKey;
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Past the menu's own return of focus, which runs on a timeout.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.activeElement?.id).toBe(fieldId(first));
  });

  it.each([
    ['nothing is missing', readWithLeft(0), 'Nothing missing', '@[38.75rem]/headerbar:inline'],
    ['a reader has something missing', {...readWithLeft(5), can_edit: false}, '5 left', '@[37.5rem]/headerbar:inline'],
  ])('draws the plain total from its own width: %s', async (_name, read, text, from) => {
    await mount(read);
    expect(slot().getByText(text)).toHaveClass('hidden', from);
  });

  it('does not offer the total twice when the bar draws it', async () => {
    await mount(readWithLeft(5));
    expect(slot().getByRole('button', {name: '5 left'})).toHaveClass('hidden', '@[37.5rem]/headerbar:inline-flex');
    await openMenu();
    await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'});
    expect(screen.queryByRole('menuitem', {name: '5 left'})).toBeNull();
  });

  it('tells a reader what is missing inside the menu, where the keyboard reaches it and nothing happens', async () => {
    hideFolded();
    await mount({...readWithLeft(5), can_edit: false});
    slot().getByRole('button', {name: 'More actions'}).focus();
    await userEvent.keyboard('{Enter}');
    const total = await screen.findByRole('menuitem', {name: '5 left'});
    await waitFor(() => expect(total).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', {name: '5 left'})).toBeInTheDocument();
  });

  it('offers no item when nothing is missing', async () => {
    hideFolded();
    await mount(readWithLeft(0));
    await openMenu();
    await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'});
    expect(screen.queryByRole('menuitem', {name: /left|Nothing missing/})).toBeNull();
  });
});

describe.each([
  ['this API', (read: ProtocolRead) => read],
  ['the previous API', (read: ProtocolRead) => previousRead(read)],
])('ProtocolPage: registration is not in the header, %s', (_name, answered) => {
  it('says nothing is missing when only registration is open', async () => {
    hideFolded();
    await mount(answered(registrationOnly()));
    expect(slot().getByText('Nothing missing')).toBeInTheDocument();
    expect(slot().queryByRole('button', {name: /left|register/})).toBeNull();
    await openMenu();
    await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'});
    expect(screen.queryByRole('menuitem', {name: /left|register/})).toBeNull();
  });

  it('counts only the protocol, and jumps into it', async () => {
    const read = answered(fiveAndRegistration());
    const protocol = read.needs.filter((need) => need.missing && need.section !== 'registration');
    await mount(read);
    await userEvent.click(slot().getByRole('button', {name: `${protocol.length} left`}));
    await waitFor(() => expect(document.activeElement?.id).toBe(fieldId(protocol[0].key as ProtocolFieldKey)));
  });
});
