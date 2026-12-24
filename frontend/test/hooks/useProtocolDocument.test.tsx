/**
 * The page's one state against a fake server that merges by the same rule as the real one
 * (`createProtocolServer`): a wrong base or a missing `keep` fails here, it is not answered by a canned reply.
 */
import {focusManager, onlineManager} from '@tanstack/react-query';
import {act, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {toast} from 'sonner';

import {projectsListKey} from '@/hooks/useProjectsQuery';
import {runsKeys} from '@/hooks/runs/types';
import {projectKeys} from '@/lib/query-keys';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {screeningKeys} from '@/lib/query-keys/screening';
import {COND, FUNDING, ROUTE, setup, TITLE, type} from '@/test/helpers/protocolHook';
import {server} from '../mocks/server';

describe('useProtocolDocument', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
  });
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  it('sends only the edited leaves with the base of the read', async () => {
    const h = setup();
    await type(h, 'title', 'New');
    expect(h.result.current.dirty).toBe(true);
    let outcome;
    await act(async () => {
      outcome = await h.result.current.doc.save('why');
    });
    expect(outcome).toBe('saved');
    expect(h.fake.saves()).toEqual([{base_version: 3, fields: {review_title: 'New'}, note: 'why', keep: []}]);
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.title.value).toBe('New');
  });

  it('names the clash, keeps every edit and does not toast', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'funding', 'my funding');
    let outcome;
    await act(async () => {
      outcome = await h.result.current.doc.save('why');
    });
    expect(outcome).toBe('clash');
    const {ledger} = h.result.current.doc;
    expect(ledger.clashes).toEqual([{key: TITLE, current: 'theirs'}]);
    expect(ledger.refused).toEqual({note: 'why'});
    expect(h.result.current.clashKeys).toBe(TITLE);
    expect(h.result.current.title.value).toBe('mine');
    expect(h.result.current.funding.value).toBe('my funding');
    expect(toast.error).not.toHaveBeenCalled();
    expect(h.fake.saves()[0]).toMatchObject({base_version: 3});
    // saving is off while a clash waits, and nothing more is sent
    await act(async () => {
      expect(await h.result.current.doc.save('again')).toBe('clash');
    });
    expect(h.fake.saves()).toHaveLength(1);
  });

  it('Keep mine resends the same fields with the original base, the note and the clashes seen', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'funding', 'my funding');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    let outcome;
    await act(async () => {
      outcome = await h.result.current.doc.keepMine();
    });
    expect(outcome).toBe('saved');
    const [first, second] = h.fake.saves();
    expect(second).toEqual({
      base_version: 3,
      fields: first.fields,
      note: 'why',
      keep: [{key: TITLE, current: 'theirs'}],
    });
    expect(h.fake.stored(TITLE)).toBe('mine');
    expect(h.fake.stored(FUNDING)).toBe('my funding');
  });

  it('the save note lives in the hook: kept through a refusal, cleared by Keep mine storing it', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    act(() => h.result.current.doc.setNote('typed'));
    expect(h.result.current.doc.note).toBe('typed');
    await act(async () => {
      expect(await h.result.current.doc.save('typed')).toBe('clash');
    });
    expect(h.result.current.doc.note).toBe('typed');
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('saved');
    });
    expect(h.result.current.doc.note).toBe('');
  });

  it('the save note is cleared by Discard and kept when a save fails', async () => {
    const h = setup();
    await type(h, 'title', 'mine');
    server.use(http.patch(ROUTE, () => HttpResponse.json({detail: 'boom'}, {status: 500})));
    act(() => h.result.current.doc.setNote('why'));
    await act(async () => {
      expect(await h.result.current.doc.save('why')).toBe('failed');
    });
    expect(h.result.current.doc.note).toBe('why');
    act(() => h.result.current.doc.discard());
    expect(h.result.current.doc.note).toBe('');
  });

  it('a second clash keeps the first answer', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'cond', 'my condition');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    h.fake.externalWrite({[COND]: 'their condition'});
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('clash');
    });
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: COND, current: 'their condition'}]);
    expect(h.result.current.doc.ledger.kept).toEqual([{key: TITLE, current: 'theirs'}]);
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('saved');
    });
    const keepKeys = h.fake.saves()[2].keep as {key: string}[];
    expect(keepKeys.map((entry) => entry.key).sort()).toEqual([COND, TITLE]);
    expect(h.fake.stored(TITLE)).toBe('mine');
    expect(h.fake.stored(COND)).toBe('my condition');
  });

  it('Keep mine on a clash the page found sends nothing until Save', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'funding', 'my funding');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    h.fake.externalWrite({[FUNDING]: 'their funding'});
    await act(async () => {
      expect(await h.result.current.doc.loadLatest()).toBe(true);
    });
    expect(h.result.current.title.value).toBe('theirs');
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: FUNDING, current: 'their funding'}]);
    expect(h.result.current.funding.value).toBe('my funding');
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('kept');
    });
    expect(h.fake.saves()).toHaveLength(1);
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.saves()[1]).toEqual({
      base_version: 5,
      fields: {protocol_metadata: {funding: 'my funding'}},
      note: null,
      keep: [{key: FUNDING, current: 'their funding'}],
    });
    expect(h.fake.stored(FUNDING)).toBe('my funding');
  });

  it('a kept choice is asked again when the stored value moved once more', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'funding', 'my funding');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    h.fake.externalWrite({[TITLE]: 'newer'});
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('clash');
    });
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: TITLE, current: 'newer'}]);
    expect(h.fake.stored(TITLE)).toBe('newer');
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('saved');
    });
    expect(h.fake.stored(TITLE)).toBe('mine');
    expect(h.fake.stored(FUNDING)).toBe('my funding');
  });

  it('puts the old text back over a colleague change that the page took, with the new base', async () => {
    const h = setup({[FUNDING]: 'old'});
    h.fake.externalWrite({[FUNDING]: 'theirs'});
    await type(h, 'title', 'a');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.result.current.funding.value).toBe('theirs');
    expect(h.result.current.dirty).toBe(false);
    await type(h, 'funding', 'old');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.saves()[1]).toMatchObject({base_version: 5, fields: {protocol_metadata: {funding: 'old'}}});
    expect(h.fake.stored(FUNDING)).toBe('old');
  });

  it('Load latest takes theirs for the clash, keeps the other edits, and the next save uses the new base', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await type(h, 'funding', 'my funding');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    let loaded;
    await act(async () => {
      loaded = await h.result.current.doc.loadLatest();
    });
    expect(loaded).toBe(true);
    expect(h.result.current.title.value).toBe('theirs');
    expect(h.result.current.funding.value).toBe('my funding');
    expect(h.result.current.doc.ledger.clashes).toEqual([]);
    expect(h.result.current.doc.ledger.refused).toBeNull();
    await act(async () => {
      await h.result.current.doc.save('');
    });
    const body = h.fake.saves()[1] as {base_version: number; fields: Record<string, unknown>};
    expect(body.base_version).toBe(4);
    expect(body.fields).toEqual({protocol_metadata: {funding: 'my funding'}});
  });

  it('a failed Load latest resolves false and leaves clashes, edits and base alone', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    const before = h.result.current.doc.ledger;
    server.use(http.get(ROUTE, () => HttpResponse.error()));
    await act(async () => {
      expect(await h.result.current.doc.loadLatest()).toBe(false);
    });
    expect(h.result.current.doc.ledger).toBe(before);
    expect(h.result.current.title.value).toBe('mine');
    expect(h.result.current.doc.ledger.read.base_version).toBe(3);
  });

  it('a refetch on focus never replaces unsaved edits or their base', async () => {
    const h = setup();
    await type(h, 'title', 'mine');
    h.fake.externalWrite({[TITLE]: 'theirs', [FUNDING]: 'their funding'});
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => {
      const data = h.queryClient.getQueryData<{base_version: number}>(protocolKeys.document('p1'));
      expect(data?.base_version).toBe(4);
    });
    expect(h.result.current.title.value).toBe('mine');
    expect(h.result.current.funding.value).toBe('');
    expect(h.result.current.doc.ledger.read.base_version).toBe(3);
    // the base stayed: saving over their change is refused, not written
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('clash');
    });
    expect(h.fake.stored(TITLE)).toBe('theirs');
  });

  it('a refetch on focus brings an agent write in when nothing is edited', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'by an agent'});
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(h.result.current.title.value).toBe('by an agent'));
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
  });

  it('a read that started before the save and answers after it changes nothing', async () => {
    const h = setup();
    const release = h.fake.holdGets();
    act(() => {
      void h.queryClient.refetchQueries({queryKey: protocolKeys.document('p1')});
    });
    await waitFor(() => expect(h.fake.requests.some((r) => r.method === 'GET')).toBe(true));
    await type(h, 'title', 'saved');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const cached = h.queryClient.getQueryData<{base_version: number; document: {review_title: string}}>(
      protocolKeys.document('p1'),
    );
    expect(cached?.base_version).toBe(4);
    expect(cached?.document.review_title).toBe('saved');
    expect(h.result.current.title.value).toBe('saved');
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
  });

  it('keeps text typed while the save was in flight', async () => {
    const h = setup();
    await type(h, 'title', 'a');
    h.fake.duringSave(() => h.result.current.doc.form.setValue(TITLE, 'ab'));
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.stored(TITLE)).toBe('a');
    expect(h.result.current.title.value).toBe('ab');
    expect(h.result.current.dirty).toBe(true);
    expect(h.result.current.doc.ledger.clashes).toEqual([]);
    h.fake.duringSave(null);
    await act(async () => {
      await h.result.current.doc.save('');
    });
    expect(h.fake.saves()[1]).toMatchObject({base_version: 4, fields: {review_title: 'ab'}});
  });

  it('after a save, a field someone else changed while it was in flight is a clash, not an overwrite', async () => {
    const h = setup();
    await type(h, 'title', 'a');
    h.fake.duringSave(() => {
      h.result.current.doc.form.setValue(FUNDING, 'my funding');
      h.fake.externalWrite({[FUNDING]: 'their funding'});
    });
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    h.fake.duringSave(null);
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: FUNDING, current: 'their funding'}]);
    expect(h.result.current.funding.value).toBe('my funding');
    expect(h.result.current.clashKeys).toBe(FUNDING);
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('clash');
    });
    expect(h.fake.saves()).toHaveLength(1);
    await act(async () => {
      expect(await h.result.current.doc.keepMine()).toBe('kept');
    });
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
    expect(h.fake.saves()[1]).toMatchObject({base_version: 5, keep: [{key: FUNDING, current: 'their funding'}]});
    expect(h.fake.stored(FUNDING)).toBe('my funding');
  });

  it('an over-long edit is refused before any request, on its field', async () => {
    const h = setup();
    await type(h, 'title', 'fine');
    await type(h, 'funding', 'x'.repeat(2001));
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('invalid');
    });
    expect(h.fake.saves()).toHaveLength(0);
    expect(h.result.current.funding.error).toBe('At most 2000 characters');
    expect(h.result.current.title.value).toBe('fine');
    expect(h.result.current.funding.value).toHaveLength(2001);
  });

  it('an over-long value stored long ago and not touched blocks nothing', async () => {
    const h = setup({[FUNDING]: 'x'.repeat(3000)});
    await type(h, 'title', 'fine');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
  });

  it('puts a refusal only the server knows on its field and keeps the edits', async () => {
    const h = setup();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'x',
              details: {errors: [{type: 'string_too_long', loc: ['body', 'fields', 'protocol_metadata', 'funding'], msg: 'Too long for the server'}]},
            },
          },
          {status: 422},
        ),
      ),
    );
    await type(h, 'funding', 'abc');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('invalid');
    });
    expect(h.result.current.funding.error).toBe('Too long for the server');
    expect(h.result.current.funding.value).toBe('abc');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a 422 with no field is a toast', async () => {
    const h = setup();
    server.use(
      http.patch(ROUTE, () =>
        HttpResponse.json(
          {ok: false, error: {code: 'VALIDATION_ERROR', message: 'x', details: {errors: [{loc: ['body'], msg: 'Bad body'}]}}},
          {status: 422},
        ),
      ),
    );
    await type(h, 'funding', 'abc');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('invalid');
    });
    expect(toast.error).toHaveBeenCalledWith('Bad body');
  });

  it('offline: fails, keeps the edits, invalidates nothing', async () => {
    const h = setup();
    h.fake.failSaves('network');
    await type(h, 'title', 'mine');
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('failed');
    });
    expect(h.result.current.title.value).toBe('mine');
    expect(h.result.current.dirty).toBe(true);
    expect(h.invalidate).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
    // the same save goes through once the network is back
    h.fake.failSaves(null);
    await act(async () => {
      expect(await h.result.current.doc.save('')).toBe('saved');
    });
  });

  it('a save and a restore refresh every view that shows the protocol', async () => {
    const h = setup();
    const keys = () => h.invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    await type(h, 'title', 'mine');
    await act(async () => {
      await h.result.current.doc.save('');
    });
    const expected = [
      protocolKeys.versions('p1'),
      runsKeys.all,
      screeningKeys.project('p1'),
      projectsListKey('u1'),
    ];
    for (const key of expected) expect(keys()).toContainEqual(key);
    expect(keys()).not.toContainEqual(projectKeys.all);
    h.invalidate.mockClear();
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('restored');
    });
    for (const key of expected) expect(keys()).toContainEqual(key);
    expect(keys()).not.toContainEqual(projectKeys.all);
    expect(h.fake.requests.at(-1)).toMatchObject({path: 'restore/3', body: {base_version: 4}});
  });

  it('a restore refused as stale reloads the page read', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'by an agent'});
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('stale');
    });
    expect(h.result.current.doc.ledger.read.base_version).toBe(4);
    expect(h.result.current.title.value).toBe('by an agent');
    expect(h.fake.stored(TITLE)).toBe('by an agent');
  });

  it('a field typed while a restore runs is asked about, not overwritten', async () => {
    const h = setup({[TITLE]: 'old title'});
    h.fake.externalWrite({[TITLE]: 'newer title'});
    await act(async () => {
      await h.result.current.doc.loadLatest();
    });
    h.fake.duringSave(() => h.result.current.doc.form.setValue(TITLE, 'typed'));
    await act(async () => {
      expect(await h.result.current.doc.restore(3, h.result.current.doc.ledger.read.base_version)).toBe('restored');
    });
    h.fake.duringSave(null);
    expect(h.result.current.title.value).toBe('typed');
    expect(h.result.current.doc.ledger.clashes).toEqual([{key: TITLE, current: 'old title'}]);
    expect(h.result.current.doc.ledger.read.base_version).toBe(5);
  });

  it('starts empty and puts the question in the review question', async () => {
    const h = setup();
    act(() => h.result.current.doc.start('Does X work?'));
    expect(h.result.current.doc.ledger.started).toBe(true);
    expect(h.result.current.doc.form.getValues('protocol_metadata.review_question')).toBe('Does X work?');
    expect(h.result.current.dirty).toBe(true);
  });

  it.each([
    ['confirmed', () => {}],
    ['changed', (h: ReturnType<typeof setup>) => h.fake.externalWrite({review_type: 'diagnostic'})],
    ['failed', (h: ReturnType<typeof setup>) => h.fake.failSaves('network')],
  ])('confirmType answers %s', async (expected, before) => {
    const h = setup({review_type: 'interventional'}, {chosen: false});
    before(h);
    await act(async () => {
      expect(await h.result.current.doc.confirmType()).toBe(expected);
    });
  });

  it('discard drops the edits and the choices', async () => {
    const h = setup();
    h.fake.externalWrite({[TITLE]: 'theirs'});
    await type(h, 'title', 'mine');
    await act(async () => {
      await h.result.current.doc.save('why');
    });
    act(() => h.result.current.doc.discard());
    expect(h.result.current.dirty).toBe(false);
    expect(h.result.current.title.value).toBe('');
    expect(h.result.current.doc.ledger.clashes).toEqual([]);
    expect(h.result.current.doc.ledger.refused).toBeNull();
  });
});
