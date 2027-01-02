import {focusManager, onlineManager} from '@tanstack/react-query';
import {act, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

/** The review's fix round: one test per finding, against the same fake server (`createProtocolServer`). */

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';

import {protocolKeys} from '@/lib/query-keys/protocol';
import {saveProtocol} from '@/services/protocolService';
import {protocolRead} from '@/test/helpers/protocolFixtures';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {COND, FUNDING, type Hook, ROUTE, setup, TITLE, type} from '@/test/helpers/protocolHook';

import {server} from '../mocks/server';

describe('useProtocolDocument, fix round', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
  });
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  const queryClientBase = (read: unknown) => (read as ProtocolRead).base_version;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** The person comes back to the page, and what it reads again has arrived. */
  const focusAgain = async (h: Hook) => {
    const asked = h.fake.requests.length;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(h.fake.requests.length).toBeGreaterThan(asked));
    await waitFor(() => expect(h.queryClient.isFetching()).toBe(0));
  };
  /** The server has the read that Load latest asked for: what it answers is settled. */
  const readArrived = (h: Hook) => waitFor(() => expect(h.fake.requests.at(-1)).toMatchObject({method: 'GET', path: 'protocol'}));
  async function clashed() {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await act(async () => {
      await h.result.current.doc.save('n');
    });
    return h;
  }

  it('1. a sent field put back to its old value while the save is in flight stays an edit', async () => {
    const h = setup({[TITLE]: 'old'});
    await type(h, 'title', 'a');
    h.fake.duringSave(() => h.result.current.doc.form.setValue(TITLE, 'old'));
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    h.fake.duringSave(null);
    expect(h.fake.stored(TITLE)).toBe('a');
    expect(h.result.current.title.value).toBe('old');
    expect(h.result.current.dirty).toBe(true);
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.saves()[1]).toMatchObject({base_version: 4, fields: {review_title: 'old'}});
    expect(h.fake.stored(TITLE)).toBe('old');
  });

  it('1. no read is adopted while a write is in flight', async () => {
    const h = setup({[TITLE]: 'old'});
    await type(h, 'title', 'a');
    h.fake.duringSave(() => {
      h.result.current.doc.form.setValue(TITLE, 'old'); // nothing is edited now
      h.fake.externalWrite({[FUNDING]: 'theirs'});
      h.queryClient.setQueryData(protocolKeys.document('p1'), h.fake.read());
    });
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    h.fake.duringSave(null);
    await waitFor(() => expect(h.result.current.funding.value).toBe('theirs'));
    expect(h.result.current.title.value).toBe('old');
    expect(h.fake.stored(TITLE)).toBe('a');
  });

  it('2. text typed in the clashed field after Load latest was clicked survives and is asked about again', async () => {
    const h = await clashed();
    const release = h.fake.holdGets();
    let load: Promise<boolean> | undefined;
    act(() => {
      load = h.result.current.doc.loadLatest();
    });
    await readArrived(h);
    await type(h, 'title', 'mine, typed after the click');
    await act(async () => {
      release();
      await load;
    });
    expect(h.result.current.title.value).toBe('mine, typed after the click');
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: TITLE, current: 'theirs'}]);
    expect(h.fake.stored(TITLE)).toBe('theirs');
  });

  it('2. Load latest offline or failed resolves false at once and changes nothing', async () => {
    const h = await clashed();
    const before = h.result.current.doc.ledger;
    onlineManager.setOnline(false);
    server.use(http.get(ROUTE, () => HttpResponse.error()));
    let done: unknown = 'pending';
    act(() => {
      void h.result.current.doc.loadLatest().then((value) => {
        done = value;
      });
    });
    await waitFor(() => expect(done).toBe(false));
    expect(h.result.current.doc.ledger).toBe(before);
    expect(h.result.current.title.value).toBe('mine');
  });

  it('3. an older read never counts as a successful Load latest', async () => {
    const h = await clashed();
    const before = h.result.current.doc.ledger;
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: protocolRead({base_version: 2, version: 2})})));
    await act(async () => {
      expect(await h.result.current.doc.loadLatest()).toBe(false);
    });
    expect(h.result.current.doc.ledger).toBe(before);
    expect(h.result.current.title.value).toBe('mine');
    expect(h.queryClient.getQueryData<{base_version: number}>(protocolKeys.document('p1'))?.base_version).toBe(3);
  });

  it('4. one operation at a time: the second save is not sent and the page can see it is busy', async () => {
    const h = setup();
    await type(h, 'title', 'a');
    let outcomes: unknown;
    await act(async () => {
      const pending = Promise.all([h.result.current.doc.save('x'), h.result.current.doc.save('x')]);
      outcomes = await pending;
    });
    expect(outcomes).toEqual(['saved', 'busy']);
    expect(h.fake.saves()).toHaveLength(1);
    expect(h.result.current.doc.saving).toBe(false);
  });

  it('4. Keep mine, Load latest and restore wait for the operation in flight', async () => {
    const h = await clashed();
    const release = h.fake.holdGets();
    let load: Promise<boolean> | undefined;
    act(() => {
      load = h.result.current.doc.loadLatest();
    });
    await readArrived(h);
    expect(h.result.current.doc.saving).toBe(true);
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('busy');
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('busy');
      expect(await h.result.current.doc.loadLatest()).toBe(false);
    });
    expect(h.fake.saves()).toHaveLength(1);
    expect(h.result.current.doc.ledger.kept).toEqual([]);
    await act(async () => {
      release();
      expect(await load).toBe(true);
    });
    expect(h.result.current.doc.saving).toBe(false);
  });

  it('4. an older answer to a save changes nothing', async () => {
    const h = setup();
    server.use(
      http.patch(ROUTE, () => HttpResponse.json({ok: true, data: protocolRead({base_version: 2, version: 2})})),
    );
    await type(h, 'title', 'a');
    await act(async () => {
      await h.result.current.doc.save('');
    });
    expect(h.result.current.doc.ledger.read.base_version).toBe(3);
    expect(h.result.current.title.value).toBe('a');
    expect(h.result.current.dirty).toBe(true);
  });

  it('5. when the edits become empty, a newer read already in the cache is adopted', async () => {
    const h = setup({[TITLE]: 'old'});
    await type(h, 'title', 'x');
    h.fake.externalWrite({[TITLE]: 'by an agent'});
    await focusAgain(h);
    expect(h.result.current.title.value).toBe('x');
    await type(h, 'title', 'old');
    await waitFor(() => expect(h.result.current.title.value).toBe('by an agent'));
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
    await focusAgain(h);
    expect(h.result.current.title.value).toBe('by an agent');
  });

  it('7. Keep mine, then the original text typed again, still lands over theirs', async () => {
    const h = setup({[TITLE]: 'old', [COND]: 'c'});
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'cond', 'my c');
    await act(async () => {
      await h.result.current.doc.save('');
    });
    h.fake.externalWrite({[COND]: 'their c'});
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('clash');
    });
    await type(h, 'title', 'old'); // the text the page was read with
    expect(h.result.current.dirty).toBe(true);
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('saved');
    });
    expect(h.fake.stored(TITLE)).toBe('old');
    expect(h.fake.stored(COND)).toBe('my c');
    const last = h.fake.saves().at(-1) as {base_version: number; fields: unknown};
    expect(last.base_version).toBe(5);
  });

  it('7. and asks again when the stored text moved while it was being re-based', async () => {
    const h = setup({[TITLE]: 'old'});
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await act(async () => {
      await h.result.current.doc.save('');
    });
    await act(async () => {
      await h.result.current.doc.keepMine();
    });
    expect(h.fake.stored(TITLE)).toBe('mine');
    const g = setup({[TITLE]: 'old'});
    g.fake.externalWrite({[TITLE]: 'theirs'});
    await type(g, 'title', 'mine');
    await act(async () => {
      await g.result.current.doc.save('');
    });
    act(() => g.result.current.doc.form.setValue(TITLE, 'old'));
    g.fake.externalWrite({[TITLE]: 'newer'});
    await act(async () => {
      expect(await g.result.current.doc.keepMine()).toBe('clash');
    });
    expect(g.result.current.doc.ledger.clashes).toEqual([{key: TITLE, current: 'newer'}]);
    expect(g.fake.stored(TITLE)).toBe('newer');
    expect(g.result.current.title.value).toBe('old');
  });

  it('9. a 409 with no clashes shows the general failure and keeps the edits', async () => {
    const h = setup();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'FIELD_CLASH', message: 'x', details: {base_version: 3, clashes: []}}},
          {status: 409},
        ),
      ),
    );
    await type(h, 'title', 'mine');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('failed');
    });
    expect(toast.error).toHaveBeenCalledWith('Could not save the protocol');
    expect(h.result.current.title.value).toBe('mine');
    expect(h.result.current.doc.ledger.refused).toBeNull();
  });

  it('9. without a connection Save says so and keeps the edits', async () => {
    const h = setup();
    server.use(http.patch(ROUTE, () => HttpResponse.error()));
    await type(h, 'title', 'mine');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('failed');
    });
    expect(toast.error).toHaveBeenCalledWith(
      'prumo could not be reached. Your text is kept. Check your internet connection and try again.',
    );
    expect(h.result.current.title.value).toBe('mine');
  });

  it('9. a stale restore whose reload fails says so', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'by an agent'});
    server.use(http.get(ROUTE, () => HttpResponse.error()));
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('stale');
    });
    expect(toast.error).toHaveBeenCalledWith('The protocol changed and could not be reloaded');
    expect(h.result.current.doc.ledger.read.base_version).toBe(3);
  });

  it('9. save resolves once the save is stored, not after the other queries have refetched', async () => {
    const h = setup();
    h.invalidate.mockImplementation(() => new Promise<void>(() => undefined));
    await type(h, 'title', 'a');
    let outcome: unknown = 'pending';
    act(() => {
      void h.result.current.doc.save('').then((value) => {
        outcome = value;
      });
    });
    await waitFor(() => expect(outcome).toBe('saved'));
    expect(h.result.current.doc.saving).toBe(false);
    expect(h.result.current.title.value).toBe('a');
  });

  it('10. a change made outside prumo moves the base to latest + 1, and the next save records it first', async () => {
    const h = setup();
    h.fake.outsideWrite({[FUNDING]: 'by sql'});
    await act(async () => {
      expect(await h.result.current.doc.loadLatest()).toBe(true);
    });
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
    expect(h.result.current.funding.value).toBe('by sql');
    await type(h, 'title', 'a');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.saves()[0]).toMatchObject({base_version: 4});
    expect(h.fake.versions()).toBe(5);
    expect(h.result.current.doc.ledger.read.base_version).toBe(5);
    expect(h.fake.stored(FUNDING)).toBe('by sql');
  });

  it('10. a page that read before an outside change clashes on the field it changed', async () => {
    const h = setup();
    h.fake.outsideWrite({[FUNDING]: 'by sql'});
    await type(h, 'funding', 'mine');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('clash');
    });
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: FUNDING, current: 'by sql'}]);
  });

  it('10. the fake refuses what the API refuses, with a 422 on the field', async () => {
    const h = setup();
    const long = protocolRead().document;
    expect(long).toBeDefined();
    const result = await saveProtocol('p1', {
      base_version: 3,
      fields: {protocol_metadata: {funding: 'x'.repeat(2001)}} as never,
      note: null,
      keep: [],
    });
    expect(result.ok).toBe(false);
    expect(h.fake.stored(FUNDING)).toBe('');
    const nul = await saveProtocol('p1', {base_version: 3, fields: {review_title: 'a\u0000b'} as never, note: null, keep: []});
    expect(nul.ok).toBe(false);
  });

  it('10. a restore that changes nothing cuts no version', async () => {
    const h = setup();
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('restored');
    });
    expect(h.fake.versions()).toBe(3);
    expect(h.result.current.doc.ledger.read.base_version).toBe(3);
  });

  // ---- last round ----

  it('N2. something that throws inside the operation releases the guard and says it failed', async () => {
    const h = setup();
    server.use(http.patch(ROUTE, () => HttpResponse.json({ok: true, data: null})));
    await type(h, 'title', 'a');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('failed');
    });
    expect(toast.error).toHaveBeenCalledWith('Could not save the protocol');
    expect(h.result.current.doc.saving).toBe(false);
    server.resetHandlers(...h.fake.handlers);
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.stored(TITLE)).toBe('a');
  });

  it('N3. Keep mine that ends in a clash the page found keeps the note until the save is stored', async () => {
    const h = setup({[TITLE]: 'old'});
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await act(async () => {
      expect(await h.result.current.doc.save('my note')).toBe('clash');
    });
    await type(h, 'title', 'old');
    h.fake.externalWrite({[TITLE]: 'newer'});
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('clash');
    });
    expect(h.result.current.doc.ledger.refused).toEqual({note: 'my note'});
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('saved');
    });
    expect(h.fake.saves().at(-1)).toMatchObject({note: 'my note'});
    expect(h.fake.stored(TITLE)).toBe('old');
  });

  it('N5. a newer read that reached the cache while the operation ran is adopted when it ends', async () => {
    const h = setup();
    await type(h, 'title', 'a');
    h.fake.duringSave(() => {
      // after the server stored the save, before its answer is read
      setTimeout(() => {
        h.fake.externalWrite({[FUNDING]: 'by an agent'});
        h.queryClient.setQueryData(protocolKeys.document('p1'), h.fake.read());
      }, 0);
    });
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    h.fake.duringSave(null);
    await waitFor(() => expect(h.result.current.funding.value).toBe('by an agent'));
    expect(h.result.current.title.value).toBe('a');
    expect(h.result.current.doc.ledger.read.base_version).toBe(5);
  });

  // ---- carried from the third review ----

  const cachedBase = (h: ReturnType<typeof setup>) =>
    queryClientBase(h.queryClient.getQueryData(protocolKeys.document('p1')));

  it('S. a read that arrived while a restore failed is adopted when the operation ends', async () => {
    const h = setup({[TITLE]: 'old'});
    server.use(
      http.post('*/api/v1/projects/p1/protocol/versions/3/restore', async () => {
        h.fake.externalWrite({[TITLE]: 'agent'});
        h.queryClient.setQueryData(protocolKeys.document('p1'), h.fake.read());
        await wait(30);
        return HttpResponse.error();
      }),
    );
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('failed');
    });
    expect(toast.error).toHaveBeenCalledWith('Could not restore this version');
    await waitFor(() => expect(h.result.current.title.value).toBe('agent'));
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
  });

  it('C1. an older answer to Load latest never overwrites a newer read already in the cache', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'v4'});
    const release = h.fake.holdGets();
    let load!: Promise<boolean>;
    act(() => {
      load = h.result.current.doc.loadLatest();
    });
    await readArrived(h);
    h.fake.externalWrite({[TITLE]: 'v5'});
    await act(async () => {
      h.queryClient.setQueryData(protocolKeys.document('p1'), h.fake.read());
      await wait(10);
    });
    server.use(...h.fake.handlers);
    await act(async () => {
      release();
      await load;
      await wait(30);
    });
    expect(cachedBase(h)).toBe(5);
    expect(h.result.current.title.value).toBe('v5');
    expect(h.result.current.doc.ledger.read.base_version).toBe(5);
  });

  it('C2. an answer with the same base as the cache replaces it', async () => {
    const h = setup();
    const same = protocolRead({labels: {population: 'Who'}});
    server.use(http.post('*/api/v1/projects/p1/protocol/versions/3/restore', () => HttpResponse.json({ok: true, data: same})));
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('restored');
    });
    expect(h.queryClient.getQueryData(protocolKeys.document('p1'))).toEqual(same);
  });

  it('C3. a throw inside Load latest says so in its own words', async () => {
    const h = setup();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: null})));
    await act(async () => {
      expect(await h.result.current.doc.loadLatest()).toBe(false);
    });
    expect(toast.error).toHaveBeenCalledWith('Could not load the latest text. Your edits are kept.');
    expect(toast.error).not.toHaveBeenCalledWith('Could not save the protocol');
    expect(h.result.current.doc.saving).toBe(false);
  });

  it('C4. a throw inside a restore says so in its own words', async () => {
    const h = setup();
    server.use(http.post('*/api/v1/projects/p1/protocol/versions/3/restore', () => HttpResponse.json({ok: true, data: null})));
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('failed');
    });
    expect(toast.error).toHaveBeenCalledWith('Could not restore this version');
    expect(toast.error).not.toHaveBeenCalledWith('Could not save the protocol');
    expect(h.result.current.doc.saving).toBe(false);
  });
});
