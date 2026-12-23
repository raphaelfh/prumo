import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {SaveDialog} from '@/components/protocol/SaveDialog';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const LABELS = {population: 'Population', index_models: 'Index', comparator_models: 'Comp', outcomes: 'Out', timing: 'T', setting_and_intended_use: 'S'};
const EXCLUSION_NOTICE = 'Decisions already made keep the reason as it was worded.';

function mount(
  values: Parameters<typeof protocolReadWith>[0] = {},
  over: Partial<ProtocolRead> = {},
  onOpenChange = vi.fn(),
) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = protocolReadWith(values, {labels: LABELS, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: {doc: ProtocolDocumentApi | null; show: () => void} = {doc: null, show: () => undefined};
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const doc = useProtocolDocument('p1', read);
    const [open, setOpen] = useState(false);
    probe.doc = doc;
    probe.show = () => setOpen(true);
    return (
      <SaveDialog
        doc={doc}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onOpenChange(next);
        }}
      />
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  const edit = (key: Parameters<ProtocolDocumentApi['form']['setValue']>[0], value: never) =>
    act(() => (probe.doc as ProtocolDocumentApi).form.setValue(key, value, {shouldDirty: true}));
  /** Edits come first, then the dialog opens: it lists what was edited when it opened. */
  const show = () => act(() => probe.show());
  return {fake, probe, edit, show, onOpenChange, queryClient};
}
const dialog = () => screen.getByRole('dialog', {name: 'Save changes'});

describe('SaveDialog', () => {
  it('shows removed and added text, not by colour alone', () => {
    const {show, edit} = mount({review_title: 'Old title', 'protocol_metadata.databases': ['PubMed', 'Embase']});
    edit('review_title', 'New title' as never);
    edit('protocol_metadata.databases', ['PubMed', 'Scopus'] as never);
    show();
    const view = within(dialog());
    const removed = view.getByText('Old title');
    expect(removed.tagName).toBe('DEL');
    expect(within(removed.parentElement as HTMLElement).getByText('Removed')).toHaveClass('sr-only');
    const added = view.getByText('New title');
    expect(added.tagName).toBe('INS');
    expect(within(added.parentElement as HTMLElement).getByText('Added')).toHaveClass('sr-only');
    expect(view.getByText('Embase').tagName).toBe('DEL');
    expect(view.getByText('Scopus').tagName).toBe('INS');
    expect(view.queryByText('PubMed')).toBeNull(); // unchanged list items are not shown
  });

  it('sends the optional note and closes when saved', async () => {
    const {show, edit, fake, onOpenChange} = mount();
    edit('review_title', 'Title' as never);
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'First draft');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(fake.saves()[0]).toMatchObject({note: 'First draft', fields: {review_title: 'Title'}});
  });

  it('adds the exclusion notice only once screening has begun, with no number in it', () => {
    const values = {'eligibility_criteria.exclusion': ['no children']};
    const first = mount(values, {screening_began_at: '2026-01-01T00:00:00Z'});
    first.edit('eligibility_criteria.exclusion', [] as never);
    first.show();
    expect(within(dialog()).getByText(EXCLUSION_NOTICE)).toBeInTheDocument();
    expect(EXCLUSION_NOTICE).not.toMatch(/\d/);
  });

  it('has no exclusion notice before screening begins', () => {
    const {show, edit} = mount({'eligibility_criteria.exclusion': ['no children']}, {screening_began_at: null});
    edit('eligibility_criteria.exclusion', [] as never);
    show();
    expect(screen.queryByText(EXCLUSION_NOTICE)).toBeNull();
  });

  it('stays open with the edits when the save fails', async () => {
    const {show, edit, fake, onOpenChange} = mount();
    fake.failSaves('network');
    edit('review_title', 'My new title' as never);
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'keep me');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(within(dialog()).getByText('My new title')).toBeInTheDocument();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('keep me');
    expect(screen.getByRole('button', {name: 'Save'})).toBeEnabled();
  });

  it('closes on a clash, so the page can show it', async () => {
    const {show, edit, fake, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'Mine' as never);
    show();
    fake.externalWrite({review_title: 'Theirs'});
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('gives the note back when the dialog opens again after a refused save', async () => {
    const {show, edit, fake, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'Mine' as never);
    fake.externalWrite({review_title: 'Theirs'});
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'my reason');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    show();
    expect(await screen.findByLabelText(/What changed/)).toHaveValue('my reason');
  });

  it('opens empty again once Keep mine has stored the save the note belonged to', async () => {
    const {show, edit, fake, probe, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'Mine' as never);
    fake.externalWrite({review_title: 'Theirs'});
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'my reason');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    await act(async () => {
      expect(await (probe.doc as ProtocolDocumentApi).keepMine()).toBe('saved');
    });
    edit('review_title', 'Mine again' as never);
    show();
    expect(await screen.findByLabelText(/What changed/)).toHaveValue('');
  });

  it('closes on a refused field, so the page can show it', async () => {
    const {show, edit, onOpenChange} = mount();
    edit('review_title', 'x'.repeat(5000) as never);
    show();
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('refuses a note over 500 characters by name, without cutting it', async () => {
    const {show, edit, fake, onOpenChange} = mount();
    edit('review_title', 'Title' as never);
    show();
    const note = screen.getByLabelText(/What changed/);
    await userEvent.click(note);
    await userEvent.paste('n'.repeat(501));
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    expect(await screen.findByText('"What changed?" holds at most 500 characters')).toBeInTheDocument();
    expect(note).toHaveValue('n'.repeat(501));
    expect(fake.saves()).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('saves with Ctrl+Enter in the note', async () => {
    const {show, edit, fake} = mount();
    edit('review_title', 'Title' as never);
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'why{Control>}{Enter}{/Control}');
    await waitFor(() => expect(fake.saves()).toHaveLength(1));
  });

  it('discards every edit when asked', async () => {
    const {show, edit, probe, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'New' as never);
    show();
    await userEvent.click(screen.getByRole('button', {name: 'Discard edits'}));
    expect((probe.doc as ProtocolDocumentApi).form.getValues('review_title')).toBe('Old');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('disables Save while a save is in flight', async () => {
    const {show, edit, fake} = mount();
    edit('review_title', 'Title' as never);
    show();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.patch('*/api/v1/projects/p1/protocol', async () => {
        await gate;
        return HttpResponse.json({ok: true, data: fake.read()});
      }),
    );
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Save'})).toBeDisabled());
    release();
  });

  it('keeps a typed note through Cancel, X, Esc and reopening, and drops it once saved', async () => {
    const {show, edit, onOpenChange} = mount();
    edit('review_title', 'Title' as never);
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'my reason');
    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('my reason');
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('my reason');
    await userEvent.keyboard('{Escape}');
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('my reason');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
    edit('review_title', 'Another' as never);
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('');
  });

  it('keeps the note after a failed save, and drops it on Discard', async () => {
    const {show, edit, fake} = mount({review_title: 'Old'});
    fake.failSaves('network');
    edit('review_title', 'New' as never);
    show();
    await userEvent.type(screen.getByLabelText(/What changed/), 'still here');
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('still here');
    await userEvent.click(screen.getByRole('button', {name: 'Discard edits'}));
    edit('review_title', 'Again' as never);
    show();
    expect(screen.getByLabelText(/What changed/)).toHaveValue('');
  });

  it('never says nothing changed while a save would carry a field in a clash', async () => {
    const {show, edit, fake, probe, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'Mine' as never);
    fake.externalWrite({review_title: 'Theirs'});
    await act(() => (probe.doc as ProtocolDocumentApi).save(''));
    // Put back to the text the page was read with: no difference from the read, yet still in a clash.
    edit('review_title', 'Old' as never);
    show();
    expect(screen.queryByText('Nothing has changed.')).toBeNull();
    expect(screen.getByRole('button', {name: 'Save'})).toBeEnabled();
    expect(onOpenChange).not.toHaveBeenCalledWith(true);
  });

  it('sends nothing and does not save with Ctrl+Enter when nothing changed', async () => {
    const {show, fake} = mount();
    show();
    expect(screen.getByText('Nothing has changed.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Save'})).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/What changed/), 'why{Control>}{Enter}{/Control}');
    expect(fake.saves()).toHaveLength(0);
  });

  it('is not moved by a newer read landing while it is open; the server then decides', async () => {
    const {show, edit, fake, queryClient, onOpenChange} = mount({review_title: 'Old'});
    edit('review_title', 'Mine' as never);
    show();
    const before = within(dialog()).getByRole('list').textContent;
    fake.externalWrite({'protocol_metadata.funding': 'Theirs'});
    act(() => queryClient.setQueryData(protocolKeys.document('p1'), fake.read()));
    expect(within(dialog()).getByRole('list').textContent).toBe(before);
    await userEvent.click(screen.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(fake.saves()).toHaveLength(1);
    expect(fake.saves()[0]).toMatchObject({base_version: 3, fields: {review_title: 'Mine'}});
    expect(Object.keys(fake.saves()[0].fields as object)).toEqual(['review_title']);
    expect(fake.stored('review_title')).toBe('Mine');
    expect(fake.stored('protocol_metadata.funding')).toBe('Theirs');
  });
});
