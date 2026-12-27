/** The start box of a protocol that holds only a search, and a draft started from it over an unsaved search field. */
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {useNavigate} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {protocolKeys} from '@/lib/query-keys/protocol';
import {clearAllStartText, useDismissedDrafts} from '@/stores/protocolStartText';
import {aDraft, draftState} from '@/test/helpers/protocolDraft';
import {mount, ROUTE} from '@/test/helpers/protocolPage';
import {server} from '@/test/mocks/server';

import {closingAsks, draftButton, mountDraft, typeIn} from './draftPage';

const HEADING = {name: 'What do you want to find out?'};
const WAIT = /This can take a few minutes, at most about 10./;
const RUNNING = 'The AI is drafting the empty fields. What you fill in stays.';
const PENDING = 'The draft is in. Save or discard your edits to see it.';
const CLASHES = {name: 'Fields that changed under you'};

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
});

describe('the start box', () => {
  it('the box is still offered after a search was saved', async () => {
    await mount({
      values: {search_strategy: 'statins[tiab]'},
      read: (stored) => ({...stored, is_empty: false, is_unstarted: true}),
      waitFor: null,
    });
    expect(await screen.findByRole('heading', HEADING)).toBeInTheDocument();
  });

  it('with the previous API an empty protocol shows the box', async () => {
    await mount({values: {}, read: (stored) => ({...stored, is_empty: true}), waitFor: null});
    expect(await screen.findByRole('heading', HEADING)).toBeInTheDocument();
  });
});

/** The sidebar's Research question. */
function ResearchQuestion() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate('/projects/p1?tab=protocol&section=overview', {state: {goToSection: true}})}>
      Research question
    </button>
  );
}

describe('a draft that ends over unsaved edits', () => {
  type Page = ReturnType<typeof mountDraft>;

  const writeDatabases = async () => {
    await userEvent.click(await screen.findByRole('button', {name: 'Fill it in myself'}));
    await userEvent.type(await screen.findByLabelText('Databases'), 'PubMed{Enter}');
    expect(await screen.findByText('PubMed')).toBeInTheDocument();
  };

  /** Fills in the databases by hand, goes back to the box, and drafts from it. */
  async function draftOverDatabases(): Promise<Page> {
    const view = mountDraft({beside: <ResearchQuestion />});
    await writeDatabases();
    await userEvent.click(screen.getByRole('button', {name: 'Research question'}));
    await typeIn('Do statins help?');
    await waitFor(() => expect(draftButton()).toBeEnabled());
    await userEvent.click(draftButton());
    expect(await screen.findByText(WAIT)).toBeInTheDocument();
    return view;
  }

  /** The server writes the draft's version; the page is not told. */
  const write = ({page}: Page, more: Parameters<Page['page']['externalWrite']>[0] = {}) =>
    page.externalWrite({review_title: 'AI title', ...more});
  const readProtocol = ({queryClient}: Page) => act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
  const readDraft = ({page, fake, reread}: Page) => {
    fake.state = draftState({draft: aDraft({status: 'done', version: page.versions(), filled: ['review_title']})});
    return act(() => reread());
  };

  /** The document shows the draft, and the databases are still an edit, which a save stores beside it. */
  async function landed({page}: Page) {
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('AI title'));
    expect(screen.getByText('PubMed')).toBeInTheDocument();
    expect(screen.queryByRole('list', CLASHES)).toBeNull();
    expect(screen.queryByText(WAIT)).toBeNull();
    expect(screen.queryByText(RUNNING)).toBeNull();
    expect(screen.queryByText(PENDING)).toBeNull();
    expect(page.stored('protocol_metadata.databases')).toEqual([]);
    expect(closingAsks()).toBe(true);
  }

  it('a draft that ends over a databases edit lands and keeps the edit', async () => {
    const view = await draftOverDatabases();
    write(view);
    await readDraft(view);
    await landed(view);
    await userEvent.click(screen.getByRole('button', {name: 'save page'}));
    await waitFor(() => expect(view.page.stored('protocol_metadata.databases')).toEqual(['PubMed']));
    expect(view.page.stored('review_title')).toBe('AI title');
  });

  it('the same, with the protocol read before the draft state', async () => {
    const view = await draftOverDatabases();
    write(view);
    await readProtocol(view);
    // Nothing says yet that a draft wrote it: it waits, as any read over an edit.
    expect(screen.getByText(WAIT)).toBeInTheDocument();
    await readDraft(view);
    await landed(view);
  });

  it('a databases value stored meanwhile by somebody else is a clash', async () => {
    const view = await draftOverDatabases();
    write(view, {'protocol_metadata.databases': ['Embase']});
    await readDraft(view);
    const clashes = await screen.findByRole('list', CLASHES);
    expect(clashes).toHaveTextContent('Embase');
    expect(clashes).toHaveTextContent('PubMed');
    expect(screen.getByLabelText('Title')).toHaveValue('AI title');
  });

  it('over a title edit the draft waits, as today', async () => {
    const view = mountDraft({state: {draft: aDraft()}});
    await screen.findByText(WAIT);
    await writeDatabases();
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: 'Mine'}});
    write(view);
    await readDraft(view);
    expect(await screen.findByText(PENDING)).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('Mine');
    // The title given up, only the databases are left: the draft comes.
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: ''}});
    await landed(view);
  });

  it('a draft that ends during a save lands when the save ends', async () => {
    const view = await draftOverDatabases();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    server.use(
      http.patch(ROUTE, async () => {
        asked = true;
        await held;
        return HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500});
      }),
    );
    await userEvent.click(screen.getByRole('button', {name: 'save page'}));
    await waitFor(() => expect(asked).toBe(true));
    write(view);
    await readDraft(view);
    await readProtocol(view);
    expect(screen.queryByLabelText('Title')).toBeNull();
    await act(async () => release());
    await landed(view);
  });

  /** A colleague stored other databases: the save from the box is refused, and the choice waits. */
  async function refusedInTheBox(): Promise<Page> {
    const view = await draftOverDatabases();
    view.page.externalWrite({'protocol_metadata.databases': ['Embase']});
    await userEvent.click(screen.getByRole('button', {name: 'save page'}));
    await screen.findByRole('list', CLASHES);
    return view;
  }

  /** The box, then the document, say that the draft is in and waits; neither says that the AI works. */
  async function saysItWaits() {
    expect(await screen.findByText(PENDING)).toBeInTheDocument();
    expect(screen.queryByText(WAIT)).toBeNull();
    expect(document.querySelector('.animate-spin')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    expect(await screen.findByLabelText('Title')).toHaveValue('');
    expect(screen.getByText(PENDING)).toBeInTheDocument();
    expect(screen.queryByText(RUNNING)).toBeNull();
  }

  it('with a clash on the databases open, the page says that the draft waits, and the choice lands it', async () => {
    const view = await refusedInTheBox();
    write(view);
    await readDraft(view);
    await saysItWaits();
    await userEvent.click(screen.getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('AI title'));
    expect(view.page.stored('protocol_metadata.databases')).toEqual(['PubMed']);
    expect(screen.queryByText(PENDING)).toBeNull();
  });

  it('after a Keep mine whose resend fails, the page says that the draft waits, and a save lands it', async () => {
    const view = await refusedInTheBox();
    server.use(
      http.patch(ROUTE, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500}), {once: true}),
    );
    await userEvent.click(screen.getByRole('button', {name: 'Keep mine'}));
    await waitFor(() => expect(screen.queryByRole('list', CLASHES)).toBeNull());
    write(view);
    await readDraft(view);
    await saysItWaits();
    await userEvent.click(screen.getByRole('button', {name: 'save page'}));
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('AI title'));
    expect(view.page.stored('protocol_metadata.databases')).toEqual(['PubMed']);
    expect(screen.queryByText(PENDING)).toBeNull();
  });
});
