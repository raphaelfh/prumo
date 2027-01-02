/** A text cut from the tab of a database and pasted back, over the real hook and the fake server. */
import {focusManager} from '@tanstack/react-query';
import {act, fireEvent, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {DATABASES, mountStrategy, queryBox, tab} from '@/components/protocol/__tests__/strategyPage';
import {DATABASE_QUERIES} from '@/lib/protocol/fields';
import {fingerprint} from '@/lib/search/convert/convert';
import type {protocolReadWith} from '@/test/helpers/protocolFixtures';

const PUBMED = '"heart attack"[tiab] AND "Aspirin"[mh]';
const LIST = ['PubMed', 'Embase', 'Scopus', 'CINAHL'];
const entry = (query: string, state = 'converted', from = fingerprint(PUBMED) as string) => ({query, state, base: state === 'written' ? '' : from});
const values = (queries: Record<string, unknown> = {}) =>
  ({[DATABASES]: LIST, search_strategy: PUBMED, [DATABASE_QUERIES]: queries}) as Parameters<typeof protocolReadWith>[0];

const button = (name: string) => within(screen.getByRole('tabpanel')).getByRole('button', {name});
const open = (name: string | RegExp) => userEvent.click(tab(name));
const EDITED = 'Converted from PubMed, then edited. Not run on the site: check it there before you search.';
const CHANGED = 'PubMed changed after this was converted.';

beforeEach(() => vi.clearAllMocks());
afterEach(() => focusManager.setFocused(undefined));

describe('a text cut from a tab', () => {
  const old = entry('old text', 'converted', 'f0');
  const cut = () => userEvent.clear(queryBox());
  const paste = async (text = old.query) => {
    await userEvent.click(queryBox());
    await userEvent.paste(text);
  };

  it.each(['converted', 'edited'])('pasted back it is edited, from the same PubMed query, with its notices (%s)', async (state) => {
    const {queries} = mountStrategy({values: values({Embase: {...old, state}})});
    await open(/^Embase/);
    await cut();
    expect(queries()).toEqual({});
    await paste();
    expect(queries()).toEqual({Embase: {...old, state: 'edited'}});
    for (const line of [EDITED, CHANGED]) expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('in its own tab only, also after another was opened, and under the name it was stored with', async () => {
    const {queries} = mountStrategy({values: values({'embase.com': old})});
    await open(/^Embase/);
    await cut();
    await open(/^Scopus/);
    await paste('by hand');
    await open(/^Embase/);
    await paste();
    expect(queries()).toEqual({Scopus: entry('by hand', 'written'), 'embase.com': {...old, state: 'edited'}});
  });

  it('a text written by hand stays written', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry('mine', 'written')})});
    await open(/^Embase/);
    await cut();
    await paste('mine');
    expect(queries()).toEqual({Embase: entry('mine', 'written')});
  });

  it('a save forgets it', async () => {
    const {queries, save} = mountStrategy({values: values({Embase: old})});
    await open(/^Embase/);
    await cut();
    expect(await save()).toBe('saved');
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a text cut while a save runs was not in it, and is remembered', async () => {
    const {queries, doc} = mountStrategy({values: values({Embase: old})});
    await open(/^Embase/);
    fireEvent.change(queryBox(), {target: {value: 'more'}});
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    fireEvent.change(queryBox(), {target: {value: ''}});
    await act(async () => void (await saving));
    expect(queries()).toEqual({});
    await paste();
    expect(queries()).toEqual({Embase: {...old, state: 'edited'}});
  });

  it('a discard forgets it', async () => {
    const {queries, doc} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    act(() => doc().discard());
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a restore forgets it', async () => {
    const {queries, doc, fake, colleagueSaves} = mountStrategy({values: values()});
    const before = fake.versions();
    await colleagueSaves({[DATABASE_QUERIES]: {Embase: old}} as never);
    await open(/^Embase/);
    await cut();
    await act(async () => expect(await doc().restore(before, doc().ledger.read.base_version)).toBe('restored'));
    await paste('by hand');
    expect(queries()).toEqual({Embase: entry('by hand', 'written')});
  });

  it('a read that brings a query to the tab forgets it', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    await colleagueSaves({[DATABASE_QUERIES]: {Embase: entry('theirs', 'written')}} as never);
    expect(queryBox()).toHaveValue('theirs');
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a read that brings none does not', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    await colleagueSaves({[DATABASES]: [...LIST, 'LILACS']});
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'edited')});
  });
});
