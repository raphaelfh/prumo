/**
 * Moving a criterion between elements, over the real hook and a fake server that merges as the real
 * one does: whatever a colleague saves meanwhile, the criterion stays in a list of its side.
 */
import {act, waitFor} from '@testing-library/react';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {applyMove} from '@/hooks/protocol/applyMove';
import type {ColumnId} from '@/lib/protocol/criteria';
import {readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {removesExclusion} from '@/lib/protocol/changes';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {setup, TITLE, type Hook} from '@/test/helpers/protocolHook';

const POP: ProtocolFieldKey = 'picots.population.inclusion';
const OUT: ProtocolFieldKey = 'picots.outcomes.inclusion';
const BOTH = {[POP]: ['Adults', 'Stroke'], [OUT]: ['AUROC']};
const BOTH_KEYS = [POP, OUT];
const PUT_BACK = '“Stroke” was put back in population: Include: no other Include list stores it now.';

const doc = (h: Hook) => h.result.current.doc;
const inForm = (h: Hook, key: ProtocolFieldKey) => readValue(doc(h).form.getValues(), key);
function move(h: Hook, from: ProtocolFieldKey, index: number, to: ColumnId) {
  let result: ReturnType<typeof applyMove> = null;
  act(() => {
    result = applyMove(doc(h), from, index, to);
  });
  return result as ReturnType<typeof applyMove>;
}
const set = (h: Hook, key: ProtocolFieldKey, value: string[]) => act(() => doc(h).form.setValue(key, value as never));
const save = (h: Hook) => act(() => doc(h).save(''));
const loadLatest = (h: Hook) => act(() => doc(h).loadLatest());

describe('a move', () => {
  it('is two edits of one save, and one PATCH carries both lists', async () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    await save(h);
    expect(h.fake.saves()).toHaveLength(1);
    expect(h.fake.saves()[0].fields).toEqual({picots: {population: {inclusion: ['Adults']}, outcomes: {inclusion: ['AUROC', 'Stroke']}}});
    expect(h.fake.stored(POP)).toEqual(['Adults']);
    expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
  });

  it('moved back leaves nothing to save', () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    expect(h.result.current.dirty).toBe(true);
    move(h, OUT, 1, 'population');
    expect(h.result.current.dirty).toBe(false);
  });

  it('merges with a colleague changing another field', async () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    h.fake.externalWrite({[TITLE]: 'Theirs'});
    await save(h);
    expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
    expect(h.fake.stored(TITLE)).toBe('Theirs');
    expect(h.result.current.clashKeys).toBe('');
  });

  it('whose destination a colleague changed: Load latest keeps the criterion where it was', async () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    h.fake.externalWrite({[OUT]: ['AUROC', 'Calibration']});
    await save(h);
    vi.mocked(toast.info).mockClear();
    await loadLatest(h);
    expect(vi.mocked(toast.info).mock.calls).toEqual([[PUT_BACK]]);
    expect(inForm(h, POP)).toEqual(['Adults', 'Stroke']);
    expect(inForm(h, OUT)).toEqual(['AUROC', 'Calibration']);
    expect(h.result.current.dirty).toBe(false);
  });

  it('whose source a colleague changed: Load latest shows it in both, and loses neither', async () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    h.fake.externalWrite({[POP]: ['Adults', 'Stroke', 'Men']});
    await save(h);
    vi.mocked(toast.info).mockClear();
    await loadLatest(h);
    expect(vi.mocked(toast.info).mock.calls).toEqual([['“Stroke” is now in population: Include and outcomes: Include.']]);
    expect(inForm(h, POP)).toEqual(['Adults', 'Stroke', 'Men']);
    expect(inForm(h, OUT)).toEqual(['AUROC', 'Stroke']);
    await save(h);
    expect(h.fake.stored(POP)).toEqual(['Adults', 'Stroke', 'Men']);
    expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
  });

  it.each(['load', 'keep'] as const)('with both lists changed is refused once naming both, then %s holds', async (choice) => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    h.fake.externalWrite({[POP]: ['Adults', 'Stroke', 'Men'], [OUT]: ['AUROC', 'Calibration']});
    await save(h);
    expect(h.result.current.clashKeys.split(/[\s,|]+/).sort()).toEqual([...BOTH_KEYS].sort());
    if (choice === 'load') {
      await loadLatest(h);
      expect(inForm(h, POP)).toEqual(['Adults', 'Stroke', 'Men']);
      expect(inForm(h, OUT)).toEqual(['AUROC', 'Calibration']);
    } else {
      await act(() => doc(h).keepMine());
      expect(h.fake.saves().at(-1)?.keep).toHaveLength(2);
      expect(h.fake.stored(POP)).toEqual(['Adults']);
      expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
    }
  });

  it('onto a list that holds it does nothing, so a colleague removing the other copy leaves it', async () => {
    const h = setup({[POP]: ['Adults', 'Stroke'], [OUT]: ['Stroke']});
    expect(move(h, POP, 1, 'outcomes')).toEqual({already: OUT, text: 'Stroke'});
    expect(h.result.current.dirty).toBe(false);
    act(() => {
      h.result.current.title.setValue('Mine');
    });
    h.fake.externalWrite({[OUT]: []});
    await save(h);
    expect(h.fake.stored(POP)).toEqual(['Adults', 'Stroke']);
    expect(h.result.current.clashKeys).toBe('');
  });

  it('that a colleague made too ends in one copy, with no question', async () => {
    const h = setup(BOTH);
    move(h, POP, 1, 'outcomes');
    h.fake.externalWrite({[POP]: ['Adults'], [OUT]: ['AUROC', 'Stroke']});
    await save(h);
    expect(h.result.current.clashKeys).toBe('');
    expect(h.fake.stored(POP)).toEqual(['Adults']);
    expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
  });

  it('of an exclusion removes none; moved and reworded, it does', () => {
    const h = setup({'picots.population.exclusion': ['Children']});
    move(h, 'picots.population.exclusion', 0, 'outcomes');
    expect(removesExclusion(doc(h).ledger.read.document, doc(h).form.getValues())).toBe(false);
    set(h, 'picots.outcomes.exclusion', ['Under 12']);
    expect(removesExclusion(doc(h).ledger.read.document, doc(h).form.getValues())).toBe(true);
  });

  it('into a full list says so on that list at once', async () => {
    const full = Array.from({length: 50}, (_, n) => `c${n}`);
    const h = setup({[POP]: ['Stroke'], [OUT]: full});
    move(h, POP, 0, 'outcomes');
    await waitFor(() => expect(doc(h).form.getFieldState(OUT).error?.message).toContain('50'));
    expect(inForm(h, OUT)).toEqual([...full, 'Stroke']);
  });

  /**
   * Both lists store the criterion and one copy was removed here: putting it back leaves the
   * destination equal to what is stored. A newer read must not slip in between the two writes, or the
   * second one lands, unseen, over the colleague's list.
   */
  it('that ends one list equal to the stored one takes no newer read halfway', async () => {
    const h = setup({[POP]: ['Adults', 'Stroke'], [OUT]: ['AUROC', 'Stroke']});
    set(h, OUT, ['AUROC']);
    h.fake.externalWrite({[POP]: ['Adults', 'Stroke', 'Men']});
    await act(() => h.queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    move(h, POP, 1, 'outcomes');
    expect(inForm(h, OUT)).toEqual(['AUROC', 'Stroke']);
    await save(h);
    await waitFor(() => expect(h.result.current.doc.saving).toBe(false));
    // The colleague changed the list the move took from: that is a question, never an overwrite.
    expect(h.result.current.clashKeys).toBe(POP);
    expect(h.fake.stored(POP)).toEqual(['Adults', 'Stroke', 'Men']);
    expect(h.fake.stored(OUT)).toEqual(['AUROC', 'Stroke']);
  });
});

const TIM: ProtocolFieldKey = 'picots.timing.inclusion';
/** The requests one save makes before its PATCH, and the PATCHes. */
async function savedWith(h: Hook) {
  const from = h.fake.requests.length;
  await save(h);
  const made = h.fake.requests.slice(from).map((request) => request.method);
  const patch = made.indexOf('PATCH');
  return {before: patch < 0 ? made : made.slice(0, patch), patches: made.filter((method) => method === 'PATCH').length};
}

/** A save must not take a criterion out of one list on the strength of a copy it does not carry. */
describe('a save that would lose a criterion', () => {
  it('both move Stroke to Timing, I move it back, Keep mine: it is still in a list (seed 72361)', async () => {
    const h = setup({[OUT]: ['Stroke'], [TIM]: ['Onset']});
    move(h, OUT, 0, 'timing');
    set(h, TIM, ['Onset', 'Stroke', 'Mine']);
    h.fake.externalWrite({[OUT]: [], [TIM]: ['Onset', 'Stroke', 'Late']});
    await save(h);
    expect(h.result.current.clashKeys).toBe(TIM);
    move(h, TIM, 1, 'outcomes');
    await act(() => doc(h).keepMine());
    expect(h.fake.stored(TIM)).toEqual(['Onset', 'Stroke', 'Mine']);
    expect(h.fake.stored(OUT)).toEqual([]);
    expect(inForm(h, TIM)).toEqual(['Onset', 'Stroke', 'Mine']);
  });

  it.each([true, false])('two lists store it, one copy removed and the other moved there (colleague removes it: %s)', async (removed) => {
    const h = setup({[POP]: ['Adults', 'Stroke'], [OUT]: ['Stroke']});
    set(h, OUT, []);
    move(h, POP, 1, 'outcomes');
    vi.clearAllMocks();
    if (removed) h.fake.externalWrite({[OUT]: []});
    const {before, patches} = await savedWith(h);
    expect(h.fake.stored(POP)).toEqual(removed ? ['Adults', 'Stroke'] : ['Adults']);
    expect(h.fake.stored(OUT)).toEqual(removed ? [] : ['Stroke']);
    expect(before).toEqual(['GET']);
    expect(patches).toBe(removed ? 0 : 1);
    expect(h.result.current.dirty).toBe(false);
    // Put back: the page says which and where, never that nothing has changed.
    expect(vi.mocked(toast.info).mock.calls).toEqual(
      removed ? [['“Stroke” was put back in population: Include: no other Include list stores it now.']] : [],
    );
    expect(toast.success).not.toHaveBeenCalledWith('Nothing has changed.');
  });

  it.each([
    ['a move', (h: Hook) => void move(h, POP, 1, 'outcomes')],
    ['a removal', (h: Hook) => void set(h, POP, ['Adults'])],
    ['a reworded criterion', (h: Hook) => void set(h, POP, ['Adults', 'Ischaemic stroke'])],
  ])('costs a normal save no extra request: %s', async (_name, edit) => {
    const h = setup(BOTH);
    edit(h);
    expect(await savedWith(h)).toEqual({before: [], patches: 1});
  });
});

describe('a save that lands and puts a criterion back', () => {
  it('says so, also while the other side still holds the text', async () => {
    const EXCLUDE: ProtocolFieldKey = 'picots.population.exclusion';
    const h = setup({[POP]: ['Adults', 'Stroke'], [OUT]: ['Stroke'], [EXCLUDE]: ['Stroke']});
    act(() => h.result.current.title.setValue('Mine'));
    // While the title is being saved: a colleague removes one copy, and here the other is removed.
    h.fake.duringSave(() => {
      h.fake.externalWrite({[OUT]: []});
      doc(h).form.setValue(POP, ['Adults'] as never);
    });
    vi.mocked(toast.info).mockClear();
    await save(h);
    expect(inForm(h, POP)).toEqual(['Adults', 'Stroke']);
    expect(vi.mocked(toast.info).mock.calls).toEqual([[PUT_BACK]]);
  });
});
