/** The review type on the page: asked, confirmed or chosen, over the real hook and the fake server. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {ProtocolField} from '@/components/protocol/ProtocolField';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {fieldId, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, previousRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import {type ReviewType} from '@/types/project';

const SENTENCE = 'Nobody has confirmed this yet';
const LATER = 'The elements and what is left follow the new type once you save.';
const LINE = 'Whether a treatment or another action works, and how safe it is.';
const SCOPING_LINE = 'A map of what has been studied, before a narrower question.';

interface Options {
  type?: string | null;
  chosen?: boolean;
  over?: Partial<ProtocolRead>;
  previous?: boolean;
}

function mount({type = null, chosen = type !== null, over = {}, previous = false}: Options = {}) {
  const values = {review_type: type};
  const fake = createProtocolServer(values, 'p1', {chosen});
  server.use(...fake.handlers);
  let read = protocolReadWith(values, {review_type_chosen: chosen, ...over});
  if (previous) read = previousRead({...over, document: read.document});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: {doc: ProtocolDocumentApi | null} = {doc: null};
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const doc = useProtocolDocument('p1', read);
    probe.doc = doc;
    return (
      <>
        <ProtocolField doc={doc} fieldKey="review_title" />
        <ProtocolField doc={doc} fieldKey="review_type" />
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  return {fake, probe};
}

const trigger = () => document.getElementById(fieldId('review_type')) as HTMLElement;
const title = () => document.getElementById(fieldId('review_title')) as HTMLTextAreaElement;
const confirmButton = () => screen.queryByRole('button', {name: 'Confirm Interventions'});
const confirms = (fake: ReturnType<typeof createProtocolServer>) =>
  fake.requests.filter((request) => request.path === 'review-type/confirm');
const choose = async (option: RegExp) => {
  await userEvent.click(trigger());
  await userEvent.click(await screen.findByRole('option', {name: option}));
};

beforeEach(() => vi.clearAllMocks());

describe('ReviewTypeField', () => {
  it('a new project asks: Choose the review type, no sentence, no Confirm', () => {
    mount();
    expect(trigger()).toHaveTextContent('Choose the review type');
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByRole('button', {name: /Confirm/})).toBeNull();
    expect(trigger()).not.toHaveAttribute('aria-describedby');
  });

  it('an old default shows its value, the sentence and Confirm; confirming takes both away and focuses the field', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    expect(trigger()).toHaveTextContent('Interventions');
    expect(trigger()).toHaveAccessibleDescription(`${LINE} ${SENTENCE}`);
    expect(confirmButton()).toHaveTextContent(/^Confirm$/);

    await userEvent.click(confirmButton() as HTMLElement);

    await waitFor(() => expect(confirmButton()).toBeNull());
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAccessibleDescription(LINE);
    expect(confirms(fake).map((request) => request.body)).toEqual([{review_type: 'interventional'}]);
    expect(toast.success).toHaveBeenCalledWith('Review type confirmed');
    expect(fake.versions()).toBe(4);
  });

  it('confirming keeps a title typed before, and one typed while it runs', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    fireEvent.change(title(), {target: {value: 'Typed before'}});
    await userEvent.click(confirmButton() as HTMLElement);
    await waitFor(() => expect(confirmButton()).toBeNull());
    expect(title()).toHaveValue('Typed before');
    expect(fake.stored('review_title')).toBe('');
  });

  it('keeps what is typed while the confirm is in flight', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    fake.duringSave(() => act(() => void fireEvent.change(title(), {target: {value: 'Typed meanwhile'}})));
    await userEvent.click(confirmButton() as HTMLElement);
    await waitFor(() => expect(confirmButton()).toBeNull());
    expect(title()).toHaveValue('Typed meanwhile');
  });

  it('a title focused while the confirm runs keeps the focus', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    fake.duringSave(() => act(() => title().focus()));
    await userEvent.click(confirmButton() as HTMLElement);
    await waitFor(() => expect(confirmButton()).toBeNull());
    expect(title()).toHaveFocus();
  });

  it('somebody chose another type meanwhile: their type is shown and said', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    fake.externalWrite({review_type: 'diagnostic'});
    await userEvent.click(confirmButton() as HTMLElement);

    await waitFor(() => expect(trigger()).toHaveTextContent('Diagnostic tests'));
    expect(toast.info).toHaveBeenCalledWith('Somebody changed the review type meanwhile. This is the one saved now.');
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(trigger()).toHaveFocus();
    expect(confirms(fake)).toHaveLength(1);
  });

  it('a failed confirm says so and can be tried again', async () => {
    const {fake} = mount({type: 'interventional', chosen: false});
    fake.failSaves('network');
    await userEvent.click(confirmButton() as HTMLElement);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not confirm the review type. Try again.'));
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(confirmButton()).toHaveFocus();

    fake.failSaves(null);
    await userEvent.click(confirmButton() as HTMLElement);
    await waitFor(() => expect(confirmButton()).toBeNull());
  });

  it('Confirm waits while another operation runs', async () => {
    const {fake, probe} = mount({type: 'interventional', chosen: false});
    let release = () => {};
    server.use(
      http.post('*/api/v1/projects/p1/protocol/review-type/confirm', async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return HttpResponse.json({ok: true, data: fake.read()});
      }),
    );
    await userEvent.click(confirmButton() as HTMLElement);
    expect(confirmButton()).toBeDisabled();
    expect(await (probe.doc as ProtocolDocumentApi).confirmType()).toBe('busy');
    await act(async () => release());
  });

  it('choosing another type hides Confirm and says when the elements follow', async () => {
    mount({type: 'interventional', chosen: false});
    await choose(/^Diagnostic tests/);
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByRole('button', {name: /Confirm/})).toBeNull();
    expect(screen.getByText(LATER)).toBeInTheDocument();
    expect(trigger()).toHaveAccessibleDescription(new RegExp(LATER));
    // back to the saved one: nothing changes on save, and it is still unconfirmed
    await choose(/^Interventions/);
    expect(screen.queryByText(LATER)).toBeNull();
    expect(trigger()).not.toHaveAccessibleDescription(new RegExp(LATER));
    expect(confirmButton()).toBeInTheDocument();
  });

  it('a reader reads the sentence and has no button', () => {
    mount({type: 'interventional', chosen: false, over: {can_edit: false}});
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    expect(trigger()).toHaveAccessibleDescription(`${LINE} ${SENTENCE}`);
    expect(screen.queryByRole('button', {name: /Confirm/})).toBeNull();
  });

  it('the previous API: six options, no sentence, no Confirm; a save works', async () => {
    const {fake, probe} = mount({type: 'interventional', chosen: false, previous: true});
    // The previous API's answer to the save: its own read, with what was sent stored.
    const stored = fake.read().document;
    const saved: unknown[] = [];
    server.use(
      http.patch('*/api/v1/projects/p1/protocol', async ({request}) => {
        const {fields} = (await request.json()) as {fields: {review_type: string}};
        saved.push(fields);
        const document = {...stored, review_type: fields.review_type as ReviewType};
        return HttpResponse.json({ok: true, data: previousRead({document, version: 4, base_version: 4})});
      }),
    );
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByRole('button', {name: /Confirm/})).toBeNull();
    await userEvent.click(trigger());
    expect(await screen.findAllByRole('option')).toHaveLength(6);
    expect(screen.queryByRole('option', {name: /Scoping/})).toBeNull();
    await userEvent.click(screen.getByRole('option', {name: /^Diagnostic tests/}));
    expect(screen.queryByText(LATER)).toBeNull();
    await act(async () => void (await (probe.doc as ProtocolDocumentApi).save('')));
    expect(saved).toEqual([{review_type: 'diagnostic'}]);
    // The page stays as with the previous API.
    expect((probe.doc as ProtocolDocumentApi).ledger.read.base_version).toBe(4);
    expect(trigger()).toHaveTextContent('Diagnostic tests');
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByRole('button', {name: /Confirm/})).toBeNull();
    await userEvent.click(trigger());
    expect(await screen.findAllByRole('option')).toHaveLength(6);
    expect(screen.queryByRole('option', {name: /Scoping/})).toBeNull();
  });

  it('a stored scoping keeps its name against the previous API', () => {
    mount({type: 'scoping', previous: true});
    expect(trigger()).toHaveTextContent('Scoping review');
  });

  it.each([null, 'diagnostic'])('Scoping review is offered, with its line, when the API announces the slice (stored: %s)', async (type) => {
    mount({type});
    await userEvent.click(trigger());
    const option = await screen.findByRole('option', {name: 'Scoping review'});
    expect(option).toHaveAccessibleDescription(SCOPING_LINE);
    expect(screen.getAllByRole('option')).toHaveLength(7);
    await userEvent.click(option);
    expect(trigger()).toHaveAccessibleDescription(`${SCOPING_LINE} ${LATER}`);
  });
});
