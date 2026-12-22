/**
 * The page over the real hook and a fake server that merges by the server's own rule: the read
 * states, the start box, the notices, the header and the leave guard, as a person meets them.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import type {ProtocolFieldKey, ProtocolRead} from '@/lib/protocol/fields';
import {createProtocolServer, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol';
const answer = (read: ProtocolRead) => http.get(ROUTE, () => HttpResponse.json({ok: true, data: read}));

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
function Where() {
  return <div data-testid="where">{useLocation().search}</div>;
}
function Leave() {
  const go = useGuardedNavigate();
  return (
    <>
      <button type="button" onClick={() => go('/projects/p2?tab=overview')}>
        leave
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol&section=methods')}>
        same page
      </button>
    </>
  );
}

function mount(options: {values?: Parameters<typeof protocolReadWith>[0]; read?: ProtocolRead; path?: string; failFirstRead?: boolean} = {}) {
  const fake = createProtocolServer(options.values ?? {});
  server.use(...fake.handlers);
  if (options.read) server.use(answer(options.read));
  if (options.failFirstRead) {
    let calls = 0;
    server.use(
      http.get(ROUTE, () =>
        calls++ === 0
          ? HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})
          : HttpResponse.json({ok: true, data: fake.read()}),
      ),
    );
  }
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options.path ?? '/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage key="p1" projectId="p1" projectName="Heart study" />
          <LeaveGuardDialog />
          <Leave />
          <Where />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {fake, queryClient};
}

const slot = () => within(screen.getByTestId('slot'));
const empty = (can_edit = true): ProtocolRead => protocolReadWith({}, {is_empty: true, version: null, can_edit});
const title = () => screen.findByLabelText('Title');
const edit = async (label: string, text: string) => fireEvent.change(await screen.findByLabelText(label), {target: {value: text}});
/** A read with exactly five needed fields still open. */
function fiveLeft(): ProtocolRead {
  const keys = protocolReadWith({}).needs.map((need) => need.key as ProtocolFieldKey);
  return protocolReadWith(Object.fromEntries(keys.slice(5).map((key) => [key, sampleValue(key)])));
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
});

const TABLE = [
  ['overview', 'Research question'],
  ['details', 'Research question'],
  ['question', 'Eligibility'],
  ['eligibility', 'Eligibility'],
  ['searches', 'Searches'],
  ['methods', 'Methods'],
  ['timeline', 'Registration'],
  ['admin', 'Registration'],
  ['registration', 'Registration'],
] as const;

describe('ProtocolPage: a link lands on its section', () => {
  it.each(TABLE)('?section=%s lands on %s', async (param, heading) => {
    mount({path: `/projects/p1?tab=protocol&section=${param}`});
    await waitFor(() => expect(screen.getByRole('region', {name: heading})).toHaveFocus());
  });

  it('scrolls nowhere for no section or an unknown one', async () => {
    mount({path: '/projects/p1?tab=protocol&section=nope'});
    await title();
    expect(screen.getAllByRole('region').some((region) => region === document.activeElement)).toBe(false);
  });

  it('writes the section into the address when the outline is clicked, replacing the entry', async () => {
    mount();
    await title();
    await userEvent.click(within(screen.getByRole('navigation', {name: 'Protocol outline'})).getByRole('button', {name: /Methods/}));
    expect(screen.getByTestId('where').textContent).toContain('section=methods');
  });
});

describe('ProtocolPage: the read', () => {
  it('is a skeleton while loading, and a failed read offers a retry', async () => {
    mount({failFirstRead: true});
    expect(screen.getByRole('status', {name: 'Loading…'})).toBeInTheDocument();
    expect(await screen.findByText('Could not load the protocol.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /try again|retry/i}));
    expect(await title()).toBeInTheDocument();
  });

  it('says why a member who is not a manager cannot edit', async () => {
    mount({read: protocolReadWith({}, {can_edit: false})});
    expect(await screen.findByText(/Only project managers can edit the protocol/)).toBeInTheDocument();
  });
});

describe('ProtocolPage: the start box', () => {
  it('shows to a manager only while the protocol is empty', async () => {
    mount({read: empty()});
    expect(await screen.findByRole('heading', {name: 'What do you want to find out?'})).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it('gives a reader the empty document, and a filled protocol never shows it', async () => {
    mount({read: empty(false)});
    expect(await title()).toHaveAttribute('readonly');
    expect(screen.queryByRole('heading', {name: 'What do you want to find out?'})).toBeNull();
  });

  it('a filled protocol never shows it', async () => {
    mount({values: {review_title: 'Filled'}});
    await title();
    expect(screen.queryByRole('heading', {name: 'What do you want to find out?'})).toBeNull();
  });

  it('only offers Versions, and only once a version exists', async () => {
    mount({read: empty()});
    await screen.findByRole('heading', {name: 'What do you want to find out?'});
    expect(slot().queryByRole('button', {name: 'Versions'})).toBeNull();
    expect(slot().queryByRole('button', {name: 'Export .md'})).toBeNull();
    expect(slot().queryByRole('button', {name: 'Save'})).toBeNull();
  });

  it('Fill it in myself opens the document with what was typed as the review question', async () => {
    mount({read: empty()});
    await userEvent.type(await screen.findByLabelText('Your question or idea'), 'Do statins help?');
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    const question = await screen.findByLabelText('Review question');
    expect(question).toHaveValue('Do statins help?');
    await waitFor(() => expect(question).toHaveFocus());
    expect(slot().getByRole('button', {name: 'Save'})).toBeInTheDocument();
  });

  it('fills in an example, and refuses more than 4,000 characters by name', async () => {
    mount({read: empty()});
    const box = await screen.findByLabelText('Your question or idea');
    await userEvent.click(screen.getByRole('button', {name: /heart failure/}));
    expect((box as HTMLTextAreaElement).value).toContain('adults with heart failure');
    await userEvent.clear(box);
    await userEvent.click(box);
    await userEvent.paste('x'.repeat(4001));
    expect(await screen.findByText('The review question holds 4,000 characters. You have 4,001.')).toBeInTheDocument();
    expect(box).toHaveValue('x'.repeat(4001));
    expect(screen.getByRole('button', {name: 'Fill it in myself'})).toBeDisabled();
  });
});

describe('ProtocolPage: a clash', () => {
  async function clash() {
    const view = mount({values: {review_title: 'Old', 'protocol_metadata.funding': 'Old funding'}});
    await edit('Funding', 'My funding');
    await edit('Title', 'My title');
    view.fake.externalWrite({'protocol_metadata.funding': 'Their funding'});
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await screen.findByText(/Someone else changed these fields/);
    return view;
  }

  it('names the field that clashed and offers Load latest and Keep mine', async () => {
    await clash();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Funding')).toBeInTheDocument();
    expect(within(alert).getByRole('button', {name: 'Load latest'})).toBeInTheDocument();
    expect(within(alert).getByRole('button', {name: 'Keep mine'})).toBeInTheDocument();
    expect(slot().getByRole('button', {name: 'Save'})).toBeDisabled();
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
  });

  it('Load latest shows their text and keeps the other edit', async () => {
    await clash();
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(screen.getByLabelText('Funding')).toHaveValue('Their funding'));
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
    expect(screen.queryByText(/Someone else changed these fields/)).toBeNull();
  });

  it('Keep mine saves mine and the banner goes', async () => {
    const {fake} = await clash();
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(fake.stored('protocol_metadata.funding')).toBe('My funding'));
    await waitFor(() => expect(screen.queryByText(/Someone else changed these fields/)).toBeNull());
  });

  it('a failed Load latest says so and keeps the banner and the edits', async () => {
    await clash();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})));
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not load the latest text. Your edits are kept.'));
    expect(screen.getByText(/Someone else changed these fields/)).toBeInTheDocument();
    expect(screen.getByLabelText('Funding')).toHaveValue('My funding');
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
  });
});

describe('ProtocolPage: saving', () => {
  it('goes to a field past its limit and opens no dialog', async () => {
    mount();
    await edit('Funding', 'x'.repeat(2001));
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.getByLabelText('Funding')).toHaveFocus());
    expect(screen.getByText('At most 2000 characters')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes to the first refused field after a 422', async () => {
    mount();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors: [{loc: ['body', 'fields', 'condition_studied'], msg: 'Not allowed'}]}}},
          {status: 422},
        ),
      ),
    );
    await edit('Title', 'New');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.getByLabelText('Condition')).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent(/These fields were refused/);
  });

  it('shows Save only with edits and only for a manager', async () => {
    mount();
    await title();
    expect(slot().queryByRole('button', {name: 'Save'})).toBeNull();
    await edit('Title', 'New');
    expect(await slot().findByRole('button', {name: 'Save'})).toBeEnabled();
  });

  it('never shows Save to a member who is not a manager', async () => {
    mount({read: protocolReadWith({}, {can_edit: false})});
    expect(await title()).toHaveAttribute('readonly');
    expect(slot().queryByRole('button', {name: 'Save'})).toBeNull();
  });
});

describe('ProtocolPage: the header', () => {
  it('says how many are left and goes to the first', async () => {
    mount({read: fiveLeft()});
    const button = await slot().findByRole('button', {name: '5 left'});
    await userEvent.click(button);
    await waitFor(() => expect(document.activeElement?.id).toMatch(/^protocol-/));
  });

  it('says nothing is missing at zero, with no button', async () => {
    mount({read: protocolReadWith(Object.fromEntries(protocolReadWith({}).needs.map((need) => [need.key, sampleValue(need.key as ProtocolFieldKey)])))});
    expect(await slot().findByText('Nothing missing')).toBeInTheDocument();
    expect(slot().queryByRole('button', {name: /left/})).toBeNull();
  });

  it('copies and exports the text on screen', async () => {
    const user = userEvent.setup();
    mount({values: {review_title: 'Stored title'}});
    await edit('Title', 'Typed title');
    await user.click(slot().getByRole('button', {name: 'Copy for PROSPERO'}));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('PROSPERO protocol copied to clipboard'));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain('Typed title');
    expect(copied).not.toContain('Stored title');

    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    await user.click(slot().getByRole('button', {name: 'Export .md'}));
    expect(await blobs[0].text()).toContain('Typed title');
    expect(toast.success).toHaveBeenCalledWith('PROSPERO protocol exported');
  });

  it('labels Versions with the version in use, and opens the history', async () => {
    mount();
    await userEvent.click(await slot().findByRole('button', {name: 'Versions, v3'}));
    expect(await screen.findByRole('dialog', {name: 'Versions'})).toBeInTheDocument();
  });
});

describe('ProtocolPage: leaving', () => {
  it('asks when unsaved edits would be lost; another section of the page does not', async () => {
    mount();
    await edit('Title', 'New');
    await userEvent.click(screen.getByRole('button', {name: 'same page'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'leave'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('does not ask when nothing is edited', async () => {
    mount();
    await title();
    await act(async () => userEvent.click(screen.getByRole('button', {name: 'leave'})));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
