/**
 * The page over the real hook and a fake server that merges by the server's own rule: the read
 * states, the start box, the notices, the header and the leave guard, as a person meets them.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useNavigationType} from 'react-router';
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
import {useGuardedAction, useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {fieldId, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {clearStartText, keepStartText, startTextOf} from '@/stores/protocolStartText';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol';
const answer = (read: ProtocolRead) => http.get(ROUTE, () => HttpResponse.json({ok: true, data: read}));

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
function Where() {
  return (
    <div data-testid="where" data-nav={useNavigationType()}>
      {useLocation().search}
    </div>
  );
}
function Leave() {
  const go = useGuardedNavigate();
  const guarded = useGuardedAction();
  return (
    <>
      <button type="button" onClick={() => guarded(() => undefined)}>
        sign out
      </button>
      <button type="button" onClick={() => go('/projects/p2?tab=overview')}>
        leave
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol&section=methods')}>
        same page
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=overview')}>
        other tab
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol&section=searches')}>
        go searches
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol&section=methods')}>
        go methods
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
  clearStartText('p1');
  clearStartText('p2');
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
    expect(screen.getByTestId('where')).toHaveAttribute('data-nav', 'REPLACE');
  });

  it('the same section clicked twice leaves no marker: a later link to it still scrolls', async () => {
    mount();
    await title();
    const outline = within(screen.getByRole('navigation', {name: 'Protocol outline'}));
    await userEvent.click(outline.getByRole('button', {name: /Methods/}));
    await userEvent.click(outline.getByRole('button', {name: /Methods/}));
    await userEvent.click(screen.getByRole('button', {name: 'go searches'}));
    await waitFor(() => expect(screen.getByRole('region', {name: 'Searches'})).toHaveFocus());
    await userEvent.click(screen.getByRole('button', {name: 'go methods'}));
    await waitFor(() => expect(screen.getByRole('region', {name: 'Methods'})).toHaveFocus());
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
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    expect(await screen.findByRole('button', {name: 'Copy it'})).toBeInTheDocument();
    expect(startTextOf('p1')).toHaveLength(4001);
  });
});

const notice = () => screen.getByRole('group', {name: /^Someone else changed these fields/});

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
    const alert = notice();
    expect(within(alert).getByText('Funding')).toBeInTheDocument();
    expect(within(alert).getByRole('button', {name: 'Load latest'})).toBeInTheDocument();
    expect(within(alert).getByRole('button', {name: 'Keep mine'})).toBeInTheDocument();
    expect(slot().getByRole('button', {name: 'Save'})).toBeDisabled();
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
  });

  it('shows both texts of a clashed field, labelled, and what each button does', async () => {
    await clash();
    const alert = notice();
    const row = within(within(alert).getByRole('list', {name: 'Fields that changed under you'}).children[0] as HTMLElement);
    expect(row.getByText('Theirs')).toBeInTheDocument();
    expect(row.getByText('Their funding')).toBeInTheDocument();
    expect(row.getByText('Yours')).toBeInTheDocument();
    expect(row.getByText('My funding')).toBeInTheDocument();
    expect(within(alert).getByText('Load latest uses their text in these fields. Keep mine saves yours over it.')).toBeInTheDocument();
  });

  it('says why Save is off, to the page and to a screen reader', async () => {
    await clash();
    const save = slot().getByRole('button', {name: 'Save'});
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription(/Save is off until you choose/);
  });

  it('clamps a long text behind Show more', async () => {
    const long = 'word '.repeat(80).trim();
    const view = mount({values: {review_title: 'Old', 'protocol_metadata.funding': 'Old funding'}});
    await edit('Funding', 'My funding');
    view.fake.externalWrite({'protocol_metadata.funding': long});
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await screen.findByText(/Someone else changed these fields/);
    const alert = notice();
    expect(within(alert).queryByRole('button', {name: 'Show more'})).toBeInTheDocument();
    expect(within(alert).getAllByRole('button', {name: 'Show more'})).toHaveLength(1);
    await userEvent.click(within(alert).getByRole('button', {name: 'Show more'}));
    expect(within(alert).getByRole('button', {name: 'Show less'})).toBeInTheDocument();
  });

  it('Load latest shows their text and keeps the other edit', async () => {
    await clash();
    await userEvent.click(within(notice()).getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(screen.getByLabelText('Funding')).toHaveValue('Their funding'));
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
    expect(screen.queryByText(/Someone else changed these fields/)).toBeNull();
  });

  it('Keep mine saves mine and the banner goes', async () => {
    const {fake} = await clash();
    await userEvent.click(within(notice()).getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(fake.stored('protocol_metadata.funding')).toBe('My funding'));
    await waitFor(() => expect(screen.queryByText(/Someone else changed these fields/)).toBeNull());
  });

  it('a failed Load latest says so and keeps the banner and the edits', async () => {
    await clash();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500})));
    await userEvent.click(within(notice()).getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not load the latest text. Your edits are kept.'));
    expect(screen.getByText(/Someone else changed these fields/)).toBeInTheDocument();
    expect(screen.getByLabelText('Funding')).toHaveValue('My funding');
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
  });

  it('announces the lead line only: typing in a clashed field changes nothing in an alert', async () => {
    await clash();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/^Someone else changed these fields while you were editing:$/);
    await edit('Funding', 'My other funding');
    expect(within(notice()).getByText('My other funding')).toBeInTheDocument();
    expect(within(alert).queryByText('My other funding')).toBeNull();
  });

  it('a list reads as words, not as JSON', async () => {
    const KEY = 'picots.population.inclusion';
    const view = mount({values: {[KEY]: ['Adults']}});
    fireEvent.change(await screen.findByDisplayValue('Adults'), {target: {value: 'Older adults'}});
    view.fake.externalWrite({[KEY]: ['Adults', 'Children']});
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await screen.findByText(/Someone else changed these fields/);
    expect(within(notice()).getByRole('group', {name: 'Theirs'})).toHaveTextContent(/^TheirsAdultsChildren$/);
    expect(within(notice()).getByRole('group', {name: 'Yours'})).toHaveTextContent(/^YoursOlder adults$/);
    expect(notice().textContent).not.toMatch(/[[\]"{}]/);
  });

  it('a clash the page found itself says Keep mine only settles it: Save is still to come', async () => {
    const view = await clash();
    view.fake.externalWrite({review_title: 'Their title'});
    // Load latest settles Funding and finds that the title, still edited, moved too.
    await userEvent.click(within(notice()).getByRole('button', {name: 'Load latest'}));
    await waitFor(() => expect(within(notice()).getByText('Their title')).toBeInTheDocument());
    expect(within(notice()).getByText(/Keep mine keeps yours: it is stored when you save\./)).toBeInTheDocument();
    expect(within(notice()).queryByText(/saves yours over it/)).toBeNull();
    await userEvent.click(within(notice()).getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(slot().getByRole('button', {name: 'Save'})).toBeEnabled());
    expect(view.fake.stored('review_title')).toBe('Their title');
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
    const first = fiveLeft().needs.find((need) => need.missing)!.key as ProtocolFieldKey;
    await waitFor(() => expect(document.activeElement?.id).toBe(fieldId(first)));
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
    await user.click(slot().getByRole('button', {name: 'Export'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'}));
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
    await user.click(slot().getByRole('button', {name: 'Export'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Export .md'}));
    expect(await blobs[0].text()).toContain('Typed title');
    expect(toast.success).toHaveBeenCalledWith('PROSPERO protocol exported');
  });

  it('labels Versions with the version in use, and opens the history', async () => {
    mount();
    await userEvent.click(await slot().findByRole('button', {name: 'Versions v3'}));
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

  const saveAndLeave = async () => {
    await userEvent.click(screen.getByRole('button', {name: 'leave'}));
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
    await waitFor(() => expect(document.getElementById('protocol-clash-first')).toHaveFocus());
    await noQuestion();
    expect(screen.getByLabelText('Title')).toHaveValue('Mine');
    here();

    await userEvent.click(screen.getByRole('button', {name: 'leave'}));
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

describe('ProtocolPage: text typed in the start box', () => {
  const box = () => screen.findByLabelText('Your question or idea');

  it('survives a read that brings a protocol that is no longer empty, and goes into an empty review question', async () => {
    const {queryClient} = mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    act(() => queryClient.setQueryData(protocolKeys.document('p1'), protocolReadWith({review_title: 'Their title'})));
    expect(await screen.findByLabelText('Title')).toHaveValue('Their title');
    expect(screen.getByText('Someone started this protocol while you were writing. Your text is kept.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Put it in the review question'}));
    expect(screen.getByLabelText('Review question')).toHaveValue('Do statins help?');
    expect(screen.queryByText('Someone started this protocol while you were writing. Your text is kept.')).toBeNull();
    expect(startTextOf('p1')).toBe('');
    expect(slot().getByRole('button', {name: 'Save'})).toBeInTheDocument();
  });

  it('offers a copy, not a replacement, when the review question is already written', async () => {
    const {queryClient} = mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    act(() =>
      queryClient.setQueryData(protocolKeys.document('p1'), protocolReadWith({review_title: 'T', 'protocol_metadata.review_question': 'Theirs'})),
    );
    await screen.findByText('Someone started this protocol while you were writing. Your text is kept.');
    expect(screen.queryByRole('button', {name: 'Put it in the review question'})).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Copy it'}));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Text copied'));
    expect(await navigator.clipboard.readText()).toBe('Do statins help?');
    expect(screen.getByLabelText('Review question')).toHaveValue('Theirs');
  });

  it('Dismiss drops it', async () => {
    const {queryClient} = mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    act(() => queryClient.setQueryData(protocolKeys.document('p1'), protocolReadWith({review_title: 'T'})));
    await userEvent.click(await screen.findByRole('button', {name: 'Dismiss'}));
    expect(screen.queryByText('Someone started this protocol while you were writing. Your text is kept.')).toBeNull();
    expect(startTextOf('p1')).toBe('');
  });

  it('moving inside the app asks nothing: the text is kept and is there when the page is back', async () => {
    mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    await userEvent.click(screen.getByRole('button', {name: 'go methods'}));
    await userEvent.click(screen.getByRole('button', {name: 'other tab'}));
    await userEvent.click(screen.getByRole('button', {name: 'leave'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('arms the browser warning for a closing or reloading tab only while text is there', async () => {
    mount({read: empty()});
    const closing = () => {
      const event = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    await userEvent.type(await box(), 'Do');
    expect(closing()).toBe(true);
    await userEvent.clear(await box());
    expect(closing()).toBe(false);
  });

  it('starts with what was kept for this project, and with nothing from another; any project\'s text still guards signing out', async () => {
    keepStartText('p2', 'Typed in another project');
    keepStartText('p1', 'Typed here before');
    mount({read: empty()});
    expect(await box()).toHaveValue('Typed here before');
    clearStartText('p1');
    // The other project's text is not this page's to move, but signing out would lose it.
    await userEvent.clear(await box());
    await act(async () => userEvent.click(screen.getByRole('button', {name: 'sign out'})));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(startTextOf('p2')).toBe('Typed in another project');
  });

  it('is sent with Fill it in myself and not kept after', async () => {
    mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    await screen.findByLabelText('Review question');
    expect(startTextOf('p1')).toBe('');
    expect(screen.queryByText('Someone started this protocol while you were writing. Your text is kept.')).toBeNull();
  });
});

describe('ProtocolPage: a field behind More details', () => {
  const only = (key: string): ProtocolRead => {
    const read = protocolReadWith({});
    return {...read, needs: read.needs.map((need) => ({...need, missing: need.key === key}))};
  };
  const KEY = 'protocol_metadata.certainty';

  it('"N left" opens More details and goes to the field', async () => {
    mount({read: {...only('review_title'), needs: [{key: KEY, section: 'methods', minimum: 1, missing: true}]}});
    await userEvent.click(await slot().findByRole('button', {name: '1 left'}));
    await waitFor(() => expect(screen.getByLabelText('Certainty of evidence')).toHaveFocus());
  });

  it('goes to a field past its limit that sits in a closed More details', async () => {
    mount();
    const methods = within(await screen.findByRole('region', {name: 'Methods'}));
    await userEvent.click(methods.getByRole('button', {name: 'More details'}));
    await edit('Certainty of evidence', 'x'.repeat(2001));
    await userEvent.click(methods.getByRole('button', {name: 'More details (1 filled)'}));
    expect(screen.queryByLabelText('Certainty of evidence')).toBeNull();
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.getByLabelText('Certainty of evidence')).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes to a field the server refused that sits in a closed More details', async () => {
    mount();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors: [{loc: ['body', 'fields', KEY], msg: 'Not allowed'}]}}},
          {status: 422},
        ),
      ),
    );
    await edit('Title', 'New');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.getByLabelText('Certainty of evidence')).toHaveFocus());
    expect(screen.getByText('Not allowed')).toBeInTheDocument();
  });
});

describe('ProtocolPage: a rare field filled while the page is open', () => {
  it('stays behind More details, which says how many of its fields are filled', async () => {
    const {fake, queryClient} = mount();
    const methods = within(await screen.findByRole('region', {name: 'Methods'}));
    const more = methods.getByRole('button', {name: 'More details'});
    fake.externalWrite({'protocol_metadata.certainty': 'GRADE', 'protocol_metadata.subgroups': 'By age'});
    act(() => queryClient.setQueryData(protocolKeys.document('p1'), fake.read()));
    await waitFor(() => expect(more).toHaveAccessibleName('More details (2 filled)'));
    expect(methods.queryByLabelText('Certainty of evidence')).toBeNull();
    await userEvent.click(more);
    await edit('Certainty of evidence', '');
    expect(more).toHaveAccessibleName('More details (1 filled)');
  });
});

describe('ProtocolPage: a reader', () => {
  /** Everything needed is written except the keywords (three are needed). */
  const readerRead = (keywords: string[] = []): ProtocolRead => {
    const values = Object.fromEntries(protocolReadWith({}).needs.map((need) => [need.key, sampleValue(need.key as ProtocolFieldKey)]));
    return protocolReadWith({...values, review_keywords: keywords}, {can_edit: false});
  };

  it('is told how many are missing in plain text: there is nothing to go and do', async () => {
    mount({read: readerRead()});
    expect(await slot().findByText('1 left')).toBeInTheDocument();
    expect(slot().queryByRole('button', {name: /left/})).toBeNull();
  });
});

describe('ProtocolPage: the outline', () => {
  it('separates the section from its status in the name a screen reader says', async () => {
    mount();
    await title();
    const outline = within(screen.getByRole('navigation', {name: 'Protocol outline'}));
    expect(outline.getByRole('button', {name: /^Research question/}).textContent).toBe('Research question, 6 left');
  });
});

describe('ProtocolPage: the header', () => {
  it('keeps Copy and Export in the Export menu, with Versions beside the total', async () => {
    mount();
    await title();
    expect(slot().queryByRole('button', {name: 'Copy for PROSPERO'})).toBeNull();
    expect(slot().queryByRole('button', {name: 'Export .md'})).toBeNull();
    await userEvent.click(slot().getByRole('button', {name: 'Export'}));
    expect(await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'})).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: 'Export .md'})).toBeInTheDocument();
  });

  it('puts focus back on Versions after it closes', async () => {
    mount();
    await userEvent.click(await slot().findByRole('button', {name: 'Versions v3'}));
    await screen.findByRole('dialog', {name: 'Versions'});
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(slot().getByRole('button', {name: 'Versions v3'})).toHaveFocus());
  });
});

describe('ProtocolPage: after a save', () => {
  const save = async () => {
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
  };

  it('says which version it stored and puts focus on Versions, the Save button being gone', async () => {
    mount();
    await edit('Title', 'New');
    await save();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Saved as v4'));
    await waitFor(() => expect(slot().getByRole('button', {name: 'Versions v4'})).toHaveFocus());
  });

  it('after a clash closes the dialog, focus goes to the banner', async () => {
    const view = mount({values: {'protocol_metadata.funding': 'Old'}});
    await edit('Funding', 'Mine');
    view.fake.externalWrite({'protocol_metadata.funding': 'Theirs'});
    await save();
    await screen.findByText(/Someone else changed these fields/);
    await waitFor(() => expect(screen.getByRole('button', {name: 'Load latest'})).toHaveFocus());
  });

  it('after Keep mine stores, focus goes to Versions', async () => {
    const view = mount({values: {'protocol_metadata.funding': 'Old'}});
    await edit('Funding', 'Mine');
    view.fake.externalWrite({'protocol_metadata.funding': 'Theirs'});
    await save();
    await userEvent.click(await screen.findByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^Saved as v/)));
    await waitFor(() => expect(document.activeElement?.id).toBe('protocol-versions-button'));
  });

  it('Keep mine blocked by another invalid field says so and goes there', async () => {
    const view = mount({values: {'protocol_metadata.country': 'Old'}});
    await edit('Country', 'Mine');
    view.fake.externalWrite({'protocol_metadata.country': 'Theirs'});
    await save();
    await screen.findByText(/Someone else changed these fields/);
    await edit('Funding', 'x'.repeat(2001));
    await userEvent.click(screen.getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not saved: fix Funding first.'));
    await waitFor(() => expect(screen.getByLabelText('Funding')).toHaveFocus());
  });
});

describe('ProtocolPage: the Eligibility section and the AI switch', () => {
  it('puts the AI hint under the AI switch only, and ties it to that switch', async () => {
    mount();
    await screen.findByRole('region', {name: 'Eligibility'});
    // Living review is a rarely used field: it sits behind More details.
    for (const button of screen.getAllByRole('button', {name: 'More details'})) await userEvent.click(button);
    await screen.findByRole('switch', {name: 'Living review'});
    expect(screen.getAllByText(/Turn off to withhold the review question/)).toHaveLength(1);
    const hint = screen.getByText(/Turn off to withhold the review question/);
    const described = (name: string) => (screen.getByRole('switch', {name}).getAttribute('aria-describedby') ?? '').split(' ');
    expect(described('Send to the AI')).toContain(hint.id);
    expect(described('Living review')).not.toContain(hint.id);
  });

  it('explains the switch, and says the truth about what is sent when it is off', async () => {
    mount();
    const eligibility = within(await screen.findByRole('region', {name: 'Eligibility'}));
    expect(eligibility.getByText(/Turn off to withhold the review question/)).toBeInTheDocument();
    expect(eligibility.getByText(/are sent to the AI/)).toBeInTheDocument();
    await userEvent.click(eligibility.getByRole('switch', {name: 'Send to the AI'}));
    expect(eligibility.getByText('Nothing in the protocol is sent to the AI while the switch below is off.')).toBeInTheDocument();
    expect(eligibility.queryByText(/are sent to the AI/)).toBeNull();
  });
});

describe('ProtocolPage: leaving to another tab of the project', () => {
  it('asks while edits are unsaved', async () => {
    mount();
    await edit('Title', 'New');
    await userEvent.click(screen.getByRole('button', {name: 'other tab'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});


describe('ProtocolPage: Versions is offered once', () => {
  /** jsdom has no container queries: this stands for the width at which the bar hides the button. */
  const hideButton = () => {
    const style = document.createElement('style');
    style.textContent = '.hidden { display: none; }';
    document.head.append(style);
    return () => style.remove();
  };

  it('is in the menu when the bar has folded the button away', async () => {
    const remove = hideButton();
    mount();
    await title();
    await userEvent.click(slot().getByRole('button', {name: 'More actions'}));
    expect(await screen.findByRole('menuitem', {name: 'Versions v3'})).toBeInTheDocument();
    remove();
  });

  it('is not in the menu when the button is drawn', async () => {
    mount();
    await title();
    expect(slot().getByRole('button', {name: 'Versions v3'})).toBeInTheDocument();
    await userEvent.click(slot().getByRole('button', {name: 'More actions'}));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', {name: 'Versions v3'})).toBeNull();
  });
});

describe('ProtocolPage: where focus goes', () => {
  const box = () => screen.findByLabelText('Your question or idea');

  it('after Cancel in the Save dialog it is on the Save button', async () => {
    mount();
    await edit('Title', 'New');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(slot().getByRole('button', {name: 'Save'})).toHaveFocus());
  });

  it('after a 422 that names no field of the page it is on the Save button', async () => {
    mount();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors: [{loc: ['body', 'fields', 'not_a_field'], msg: 'Not allowed'}]}}},
          {status: 422},
        ),
      ),
    );
    await edit('Title', 'New');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(slot().getByRole('button', {name: 'Save'})).toHaveFocus());
  });

  it('after Dismiss it is on the top bar, not on the page', async () => {
    const {queryClient} = mount({read: empty()});
    await userEvent.type(await box(), 'Do statins help?');
    act(() => queryClient.setQueryData(protocolKeys.document('p1'), protocolReadWith({review_title: 'T'})));
    await userEvent.click(await screen.findByRole('button', {name: 'Dismiss'}));
    await waitFor(() => expect(slot().getByRole('button', {name: /^Versions/})).toHaveFocus());
  });
});

describe('ProtocolPage: an empty read-only criteria list', () => {
  const KEY = 'picots.population.inclusion';

  it('says Not specified under its own name, and is a place focus can be sent to', async () => {
    mount({read: protocolReadWith({[KEY]: []}, {can_edit: false})});
    await screen.findByRole('region', {name: 'Eligibility'});
    const target = document.getElementById(fieldId(KEY)) as HTMLElement;
    expect(target).toHaveTextContent('Not specified');
    expect(target).toHaveTextContent(/Include.*:/s);
    target.focus();
    expect(target).toHaveFocus();
  });
});
