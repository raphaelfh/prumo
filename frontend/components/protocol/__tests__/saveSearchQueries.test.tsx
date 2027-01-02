/** Save to protocol with unsaved queries of other databases: what a clash on them shows before anything is written over. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));

// The page's own document, so that a test can edit the queries whatever draws them.
const page = vi.hoisted(() => ({doc: null as unknown}));
vi.mock('@/hooks/protocol/useProtocolDocument', async (load) => {
  const real = await load<typeof import('@/hooks/protocol/useProtocolDocument')>();
  const useProtocolDocument: typeof real.useProtocolDocument = (...args) => {
    const doc = real.useProtocolDocument(...args);
    page.doc = doc;
    return doc;
  };
  return {...real, useProtocolDocument};
});

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {writeFields} from '@/hooks/protocol/writeFields';
import type {DatabaseQueries, DatabaseQuery} from '@/lib/protocol/databaseQueries';
import {DATABASE_QUERIES} from '@/lib/protocol/fields';
import {queryDefaultOptions} from '@/lib/query-client';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {createProtocolServer, protocolQueryRead} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';

const entry = (query: string, state: DatabaseQuery['state'] = 'written', base = ''): DatabaseQuery => ({query, state, base});
const SAVED = 'Saved to the protocol.';

async function open(stored: DatabaseQueries) {
  serveSearches(() => []);
  servePubmed();
  const api = serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  const protocol = createProtocolServer({review_title: 'Stored title', search_strategy: '', [DATABASE_QUERIES]: stored});
  protocol.query.read = protocolQueryRead({});
  protocol.search.strategy = () => api.stored;
  renderSearch(STRATEGY_PATH, {protocol, queries: queryDefaultOptions.queries});
  await screen.findByRole('button', {name: 'Save to protocol'});
  return protocol;
}

const edit = (queries: DatabaseQueries) => act(async () => writeFields(page.doc as ProtocolDocumentApi, [[DATABASE_QUERIES, queries]]));
const save = async () => {
  const button = screen.getByRole('button', {name: 'Save to protocol'});
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'), {timeout: 3000});
  await userEvent.click(button);
};
const clash = async () => within(await screen.findByRole('dialog', {name: 'The protocol has other values'}));
const shown = (view: Awaited<ReturnType<typeof clash>>, name: 'Now' | 'New') =>
  [...view.getByRole('group', {name}).querySelectorAll('p:not([id])')].map((line) => line.textContent);

beforeEach(() => vi.clearAllMocks());
afterEach(() => clearAllStrategyDrafts());

describe('a clash on the queries by database', () => {
  const stored = {Embase: entry('first text'), LILACS: entry('equal text')};
  const mine = {...stored, Embase: entry('my text', 'edited', 'f1'), Scopus: entry('only mine')};
  const theirs = {...stored, Embase: entry('their text'), CINAHL: entry('only theirs')};

  it('shows each database that differs on both sides, and nothing is written before the choice', async () => {
    const protocol = await open(stored);
    await edit(mine);
    protocol.externalWrite({[DATABASE_QUERIES]: theirs});
    await save();
    const view = await clash();
    expect(shown(view, 'Now')).toEqual(['CINAHL:\nonly theirs', 'Embase:\ntheir text', 'Scopus: no strategy']);
    expect(shown(view, 'New')).toEqual([
      'CINAHL: no strategy',
      'Embase (converted from PubMed, then edited, not run on the site):\nmy text',
      'Scopus:\nonly mine',
    ]);
    expect(view.getByText('The same on both sides: LILACS')).toBeInTheDocument();
    expect(view.queryByText(/equal text|object Object/)).toBeNull();
    expect(protocol.stored(DATABASE_QUERIES)).toEqual(theirs);

    await userEvent.click(view.getByRole('button', {name: 'Replace'}));
    await screen.findByText(SAVED);
    expect(protocol.stored(DATABASE_QUERIES)).toEqual(mine);
  });

  it('shows the queries as the page has them now, when they change while the question waits', async () => {
    const protocol = await open(stored);
    await edit(mine);
    protocol.externalWrite({[DATABASE_QUERIES]: theirs});
    await save();
    await clash();
    await edit({...mine, Embase: entry('my later text')});
    expect(shown(await clash(), 'New')).toContain('Embase:\nmy later text');
  });

  it('says what differs when both sides read the same', async () => {
    const protocol = await open({Embase: entry('a', 'edited', 'f1')});
    await edit({Embase: entry('a', 'edited', 'f2')});
    protocol.externalWrite({[DATABASE_QUERIES]: {Embase: entry('a', 'edited', 'f3')}});
    await save();
    expect((await clash()).getByText('Embase: same text, kept for a changed PubMed strategy.')).toBeInTheDocument();
  });
});

it('a save from Search forgets the text cleared before it, as the page’s own save does', async () => {
  const old = entry('old text', 'converted', 'f1');
  await open({Embase: old});
  const doc = () => page.doc as ProtocolDocumentApi;
  const tab = {id: 'embase', name: 'Embase', entryKey: 'Embase', listed: false, target: 'embase'} as const;
  act(() => doc().setCleared(new Map([['embase', {tab, entry: old}]])));
  await edit({});
  await save();
  await screen.findByText(SAVED);
  expect(doc().cleared.size).toBe(0);
});

describe('the length of a query, in characters as the server counts them', () => {
  // Two units of a JavaScript string each.
  const wide = (n: number) => ({Embase: entry('\u{1D538}'.repeat(n))});

  it('50,001 outside the basic plane are refused', async () => {
    const protocol = await open({});
    await edit(wide(50_001));
    await save();
    const error = () => (page.doc as ProtocolDocumentApi).form.getFieldState(DATABASE_QUERIES).error?.message;
    await waitFor(() => expect(error()).toBe('Embase: at most 50000 characters'));
    expect(protocol.stored(DATABASE_QUERIES)).toEqual({});
  });

  it('50,000 outside the basic plane are saved', async () => {
    const protocol = await open({});
    await edit(wide(50_000));
    await save();
    await screen.findByText(SAVED);
    expect(protocol.stored(DATABASE_QUERIES)).toEqual(wide(50_000));
  });
});
