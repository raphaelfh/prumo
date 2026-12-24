/** "Has it been reviewed already?" under Similar reviews, over the real hook and the fake server. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, previousRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const TITLE = 'Has it been reviewed already?';
const NO_TERMS = 'Fill in the condition or the keywords, and links to search with them appear here.';
const TOO_LONG = 'No room: the field holds 4,000 characters. Shorten it first.';
const SUBJECT = {condition_studied: 'heart failure', review_keywords: ['telemonitoring']};
const TERMS = '"heart failure" AND "telemonitoring"';

function mount(values: Parameters<typeof protocolReadWith>[0] = {}, {over = {}, previous = false}: {over?: Partial<ProtocolRead>; previous?: boolean} = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  let read = protocolReadWith(values, over);
  if (previous) read = previousRead({...over, document: read.document});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: {doc: ProtocolDocumentApi | null} = {doc: null};
  function Offered({doc}: {doc: ProtocolDocumentApi}) {
    // What the header asks to offer Save.
    return <output>{useProtocolFact(doc, isDirty) ? 'Save offered' : 'Nothing to save'}</output>;
  }
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const doc = useProtocolDocument('p1', read);
    probe.doc = doc;
    return (
      <>
        <ProtocolDocument doc={doc} />
        <Offered doc={doc} />
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {probe};
}

const question = () => screen.getByRole('region', {name: 'Research question'});
const similar = () => screen.getByLabelText('Similar reviews') as HTMLTextAreaElement;
const block = () => within(screen.getByRole('group', {name: TITLE}));
const linkNames = () => block().queryAllByRole('link').map((link) => link.textContent);
const addButton = () => block().queryByRole('button', {name: "Add today's check"});
const byName = (name: RegExp) => block().getByRole('link', {name});

const writeText = vi.fn(async (_text: string) => {});

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'clipboard', {value: {writeText}, configurable: true});
});
afterEach(() => vi.useRealTimers());

describe('ExistingReviews', () => {
  it('Similar reviews is in view with nothing written in it, before More details', () => {
    mount();
    const section = within(question());
    const more = section.getByRole('button', {name: /^More details/});
    expect(similar()).toHaveValue('');
    const after = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(similar(), screen.getByRole('group', {name: TITLE}))).toBe(true);
    expect(after(screen.getByRole('group', {name: TITLE}), more)).toBe(true);
  });

  it('shows the terms and follows the condition as it is typed', async () => {
    mount(SUBJECT);
    expect(block().getByText('Search terms')).toBeInTheDocument();
    expect(block().getByText(TERMS)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Condition'), ' x');
    expect(block().getByText('"heart failure x" AND "telemonitoring"')).toBeInTheDocument();
    const pubmed = byName(/^PubMed reviews/);
    expect(new URL(pubmed.getAttribute('href') as string).searchParams.get('term')).toBe('"heart failure x" AND "telemonitoring"');
    for (const link of block().getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
      expect(link).toHaveAccessibleName(/opens in a new tab$/);
    }
  });

  it('the links are a list, so their number is said', () => {
    mount(SUBJECT);
    const items = within(block().getByRole('list')).getAllByRole('listitem');
    expect(items.map((item) => within(item).getByRole('link').textContent)).toEqual(linkNames());
    expect(items).toHaveLength(4);
  });

  it('no terms yet: the sentence, no link, no button', () => {
    mount();
    expect(block().getByText(NO_TERMS)).toBeInTheDocument();
    expect(linkNames()).toEqual([]);
    expect(block().queryByRole('button')).toBeNull();
    expect(block().queryByText('Search terms')).toBeNull();
  });

  it('OSF is there for a saved scoping review', () => {
    mount({...SUBJECT, review_type: 'scoping'});
    expect(byName(/^OSF, for "heart failure"/)).toBeInTheDocument();
  });

  it('no OSF for another type, nor while Scoping is chosen and not saved', () => {
    const {probe} = mount({...SUBJECT, review_type: 'interventional'});
    expect(block().queryByRole('link', {name: /^OSF/})).toBeNull();
    act(() => probe.doc?.form.setValue('review_type', 'scoping'));
    expect(block().queryByRole('link', {name: /^OSF/})).toBeNull();
    expect(byName(/^PubMed reviews/)).toBeInTheDocument();
  });

  it('PROSPERO copies and still opens; a failed copy toasts and leaves the terms in view', async () => {
    mount(SUBJECT);
    for (const name of [/^PROSPERO \(copies the terms\)/, /^Cochrane Library \(copies the terms\)/]) {
      writeText.mockClear();
      // False would mean the click's default, opening the link, was prevented.
      expect(fireEvent.click(byName(name))).toBe(true);
      expect(writeText).toHaveBeenCalledWith(TERMS);
    }
    writeText.mockClear();
    fireEvent.click(byName(/^PubMed reviews/));
    expect(writeText).not.toHaveBeenCalled();
    writeText.mockRejectedValueOnce(new Error('denied'));
    expect(fireEvent.click(byName(/^PROSPERO/))).toBe(true);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not copy to the clipboard. Check browser permissions and try again.'));
    expect(block().getByText(TERMS)).toBeInTheDocument();
  });

  it("Add today's check fills the date and the terms, focuses the place to write, and Save is offered", async () => {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    mount({...SUBJECT, 'protocol_metadata.check_similar': 'Smith 2020 differs.'});
    expect(screen.getByText('Nothing to save')).toBeInTheDocument();
    await userEvent.click(addButton() as HTMLElement);
    const text = `Smith 2020 differs.\n\n24 December 2026. Terms: ${TERMS}\nWhere I looked: \nWhat I found: `;
    expect(similar()).toHaveValue(text);
    expect(similar()).toHaveFocus();
    const cursor = text.indexOf('\nWhat I found');
    expect(similar().selectionStart).toBe(cursor);
    expect(similar().selectionEnd).toBe(cursor);
    expect(screen.getByText('Save offered')).toBeInTheDocument();
  });

  it('over 4,000 characters: nothing changes and it says why', async () => {
    const long = 'x'.repeat(3950);
    mount({...SUBJECT, 'protocol_metadata.check_similar': long});
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    await userEvent.click(addButton() as HTMLElement);
    expect(block().getByText(TOO_LONG)).toBeInTheDocument();
    expect(similar()).toHaveValue(long);
    expect(addButton()).toHaveAccessibleDescription(TOO_LONG);
    expect(screen.getByText('Nothing to save')).toBeInTheDocument();
    // Shortened: the reason no longer holds.
    fireEvent.change(similar(), {target: {value: 'short'}});
    expect(block().queryByText(TOO_LONG)).toBeNull();
  });

  it('a reader has the links and no button', () => {
    mount(SUBJECT, {over: {can_edit: false}});
    expect(byName(/^PubMed reviews/)).toBeInTheDocument();
    expect(addButton()).toBeNull();
  });

  it('the previous API: the field alone', () => {
    mount(SUBJECT, {previous: true});
    expect(similar()).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByRole('link', {name: /^PubMed/})).toBeNull();
  });
});
