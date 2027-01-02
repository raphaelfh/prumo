import {focusManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {protocolKeys} from '@/lib/query-keys/protocol';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';
import {protocolReadWith} from '@/test/helpers/protocolFixtures';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

const copy = vi.fn();
vi.mock('@/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => ({copied: false, copy}),
}));

import {MethodsView} from '@/components/reporting/MethodsView';

const URL_ = '*/api/v1/projects/:projectId/reporting/methods';
const FACTS = {
  sources: [{source: 'pubmed', count: 10, unsearched_count: 0, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [], duplicates_by_rule: 0, duplicates_by_person: 0, duplicate_rule_version: null,
  title_abstract: {decided_by_one: 0, decided_by_two: 8, waiting: 0, settled_by_pair: 0, settled_by_other: 0, settled_after_merge: 0, choice_changes: []},
  full_text: {decided_by_one: 0, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0, settled_after_merge: 0, choice_changes: []},
  full_text_in_progress: null, reports_not_retrieved: null, external_groups: [], eligibility_changes_after_screening: null,
  counts: {identified: [{source: 'pubmed', count: 10}], identified_total: 10, duplicates_removed: 0, screened: 10, not_yet_screened: 0,
    selected_outside: 0, selected_outside_groups: []},
  searches_without_records: [], forms: {in_review: 0, forms: []}, search_term_suggestions: [], every_search_has_query: false,
};
const PROTOCOL_URL = '*/api/v1/projects/:projectId/protocol';
const BEGAN = '2026-11-20T10:00:00Z';
const P = 'Changes to eligibility (criteria and PICOTS) after screening began:';
const ONE_CHANGE = {count: 1, dates: ['2026-12-05T09:00:00Z'], recorded_from: '2026-12-04T09:00:00Z'};
const COPY = {name: 'Copy methods text'};

const answerProtocol = (screening_began_at: string | null) =>
  HttpResponse.json({ok: true, data: protocolReadWith({}, {screening_began_at})});
const answerFacts = (eligibility_changes_after_screening: object | null) =>
  HttpResponse.json({ok: true, data: {...FACTS, eligibility_changes_after_screening}});
const failure = () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500});

/** A route that answers only once released. */
function held(answer: () => Response) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    handler: async () => {
      await gate;
      return answer();
    },
    release: () => release(),
  };
}

/** The app's own defaults (App.tsx): nothing is read again on focus unless a query asks for it. */
const appClient = () =>
  new QueryClient({defaultOptions: {queries: {staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false, retry: false}}});

/** The person leaves the tab and comes back. */
const comeBack = () =>
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

const newClient = () => new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});

function view(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MethodsView projectId="p1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  copy.mockReset();
  server.use(
    http.get(URL_, () => answerFacts(null)),
    http.get(PROTOCOL_URL, () => answerProtocol(null)),
  );
});

afterEach(() => focusManager.setFocused(undefined));

describe('MethodsView', () => {
  it('renders the draft from stored facts, flags it as a draft and copies it', async () => {
    const user = userEvent.setup();
    view();
    expect(await screen.findByText(/At title and abstract, two people.*decided 8 records/)).toBeInTheDocument();
    expect(screen.getByText(/Full-text retrieval: not recorded/)).toBeInTheDocument();
    // A long source name without spaces stays inside the box.
    expect(screen.getByText(/Full-text retrieval: not recorded/)).toHaveClass('wrap-anywhere');
    // Nothing is said about AI, neither used nor not used.
    expect(screen.queryByText(/\bAI\b/)).toBeNull();
    expect(screen.getByText(/draft/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Copy methods text'}));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('PubMed')));
  });

  it('prints the same numbers as the PRISMA counts', async () => {
    view();
    expect(await screen.findByText(/Records identified: 10/)).toBeInTheDocument();
    expect(screen.getByText(/Records screened: 10/)).toBeInTheDocument();
  });

  it('asks only for its facts and the protocol', async () => {
    const asked = new Set<string>();
    const note = ({request}: {request: Request}) => void asked.add(new URL(request.url).pathname);
    server.events.on('request:start', note);
    try {
      view();
      await screen.findByRole('button', COPY);
    } finally {
      server.events.removeListener('request:start', note);
    }
    expect([...asked].sort()).toEqual(['/api/v1/projects/p1/protocol', '/api/v1/projects/p1/reporting/methods']);
  });

  it('shows an error state when the facts fail', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
  });

  it('states the eligibility changes, comparing the history with the start of screening', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(URL_, () => answerFacts(ONE_CHANGE)),
      http.get(PROTOCOL_URL, () => answerProtocol(BEGAN)),
    );
    view();
    const sentence =
      `${P} 1 change, on Dec 5, 2026 (UTC). ` +
      'Recording of changes began during Dec 4, 2026 (UTC); changes made before then were not recorded.';
    expect(await screen.findByText(sentence, {exact: false})).toBeInTheDocument();
    await user.click(screen.getByRole('button', COPY));
    expect(copy).toHaveBeenCalledWith(expect.stringContaining(sentence));
  });

  it('shows an error with a retry, and no copy button, when the start of screening cannot be read', async () => {
    server.use(http.get(PROTOCOL_URL, failure));
    view();
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
  });

  it('claims nothing about eligibility while the start of screening is loading', async () => {
    const protocol = held(() => answerProtocol(BEGAN));
    const facts = vi.fn(() => answerFacts(ONE_CHANGE));
    server.use(http.get(URL_, facts), http.get(PROTOCOL_URL, protocol.handler));
    view();
    await waitFor(() => expect(facts).toHaveBeenCalled());
    await expect(screen.findByText(/At title and abstract/, {}, {timeout: 200})).rejects.toThrow();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
    protocol.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
  });

  it('waits when the cached protocol is older than the start of screening', async () => {
    const protocol = held(() => answerProtocol(BEGAN));
    server.use(http.get(URL_, () => answerFacts(ONE_CHANGE)), http.get(PROTOCOL_URL, protocol.handler));
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    client.setQueryData(protocolKeys.document('p1'), protocolReadWith({}, {screening_began_at: null}));
    view(client);
    await expect(screen.findByText(/At title and abstract/, {}, {timeout: 200})).rejects.toThrow();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
    protocol.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
  });

  it('never shows or copies a text from before screening began while both reads are being renewed', async () => {
    const facts = held(() => answerFacts(ONE_CHANGE));
    const protocol = held(() => answerProtocol(BEGAN));
    server.use(http.get(URL_, facts.handler), http.get(PROTOCOL_URL, protocol.handler));
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    client.setQueryData(screeningKeys.methods('p1'), {...FACTS});
    client.setQueryData(protocolKeys.document('p1'), protocolReadWith({}, {screening_began_at: null}));
    view(client);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
    facts.release();
    protocol.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
  });

  it.each([
    ['the facts report a change and the protocol says screening has not begun', ONE_CHANGE, null],
    ['the protocol says screening began and the facts say it has not', null, BEGAN],
  ])('two settled reads that disagree are an error whose retry reads both again: %s', async (_name, block, began) => {
    const user = userEvent.setup();
    const facts = vi.fn(() => answerFacts(block));
    const protocol = vi.fn(() => answerProtocol(began));
    server.use(http.get(URL_, facts), http.get(PROTOCOL_URL, protocol));
    view();
    const retry = await screen.findByRole('button', {name: /try again/i});
    expect(screen.queryByRole('button', COPY)).toBeNull();
    expect(screen.queryByText(/At title and abstract/)).toBeNull();
    const before = [facts.mock.calls.length, protocol.mock.calls.length];
    await user.click(retry);
    await waitFor(() => {
      expect(facts.mock.calls.length).toBeGreaterThan(before[0]);
      expect(protocol.mock.calls.length).toBeGreaterThan(before[1]);
    });
  });

  it('shows loading, not the error, while two reads that disagree are being read again', async () => {
    const user = userEvent.setup();
    let block: object | null = null;
    const again = held(() => answerFacts(ONE_CHANGE));
    server.use(
      http.get(URL_, () => (block ? again.handler() : answerFacts(null))),
      http.get(PROTOCOL_URL, () => answerProtocol(BEGAN)),
    );
    view();
    const retry = await screen.findByRole('button', {name: /try again/i});
    block = ONE_CHANGE;
    await user.click(retry);
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /try again/i})).toBeNull();
    again.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
  });

  it('shows the new sentence, not an error, when screening began while the person was away', async () => {
    let began = false;
    const protocol = held(() => answerProtocol(BEGAN));
    server.use(
      http.get(URL_, () => answerFacts(began ? ONE_CHANGE : null)),
      http.get(PROTOCOL_URL, () => (began ? protocol.handler() : answerProtocol(null))),
    );
    view(appClient());
    await screen.findByRole('button', COPY);
    began = true;
    comeBack();
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
    protocol.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /try again/i})).toBeNull();
  });

  it('never leaves "none." to be copied after eligibility changed while the person was away', async () => {
    let changed = false;
    const facts = held(() => answerFacts(ONE_CHANGE));
    const none = {count: 0, dates: [], recorded_from: '2026-11-01T00:00:00Z'};
    server.use(
      http.get(URL_, () => (changed ? facts.handler() : answerFacts(none))),
      http.get(PROTOCOL_URL, () => answerProtocol(BEGAN)),
    );
    view(appClient());
    expect(await screen.findByText(new RegExp('screening began: none\\.'))).toBeInTheDocument();
    changed = true;
    comeBack();
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', COPY)).toBeNull();
    expect(screen.queryByText(new RegExp('screening began: none'))).toBeNull();
    facts.release();
    expect(await screen.findByText(new RegExp('1 change, on Dec 5'))).toBeInTheDocument();
  });
});
