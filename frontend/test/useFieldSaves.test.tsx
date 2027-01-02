/**
 * useFieldSaves — the one write path of a question's details: in order, kept
 * on screen until the list shows it, and never dropped when refused.
 */
import {act, renderHook, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const updateField = vi.fn();
vi.mock('@/services/extractionFieldService', () => ({
  updateField: (...args: unknown[]) => updateField(...args),
}));

const invalidateStructure = vi.fn();
vi.mock('@/hooks/extraction/useTemplateRepublish', () => ({
  useTemplateConfigCaches: () => ({invalidateStructure, confirmStructure: async () => {}, isListed: () => true}),
}));

vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));

import {toast} from 'sonner';

import {useFieldSaves} from '@/hooks/extraction/useFieldSaves';
import {clearAllTemplateSaves, useTemplateSaving, withFieldSaves} from '@/stores/templateSaves';

const AGE = {rowId: 'f1', label: 'Age'};
const ROWS = [{id: 'f1', label: 'Age', is_required: false, description: null as string | null}];
const ok = {ok: true, data: {id: 'f1'}};
const refused = (message: string) => ({ok: false, error: {message}});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return {promise, resolve};
}

const mount = () =>
  renderHook(() => ({
    ...useFieldSaves('p1', 't1'),
    saving: useTemplateSaving('t1'),
  }));

beforeEach(() => {
  vi.clearAllMocks();
  clearAllTemplateSaves();
  invalidateStructure.mockResolvedValue(undefined);
  updateField.mockResolvedValue(ok);
});

describe('useFieldSaves', () => {
  it('writes, reads the list again, and says nothing on success', async () => {
    const {result} = mount();
    let landed: unknown;
    await act(async () => {
      landed = await result.current.save([{...AGE, updates: {label: 'Age at entry'}}]);
    });

    expect(landed).toBe(true);
    expect(updateField).toHaveBeenCalledWith('p1', 't1', 'f1', {label: 'Age at entry'});
    await waitFor(() => expect(result.current.saves).toEqual([]));
    expect(invalidateStructure).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('shows the new value until the list was read again, and says a save is under way', async () => {
    const write = deferred<typeof ok>();
    const read = deferred<void>();
    updateField.mockReturnValue(write.promise);
    invalidateStructure.mockReturnValue(read.promise);
    const {result} = mount();

    act(() => void result.current.save([{...AGE, updates: {label: 'Age at entry'}}]));
    expect(result.current.saving).toBe(true);
    expect(withFieldSaves(ROWS, result.current.saves)[0].label).toBe('Age at entry');

    await act(async () => write.resolve(ok));
    expect(result.current.saving).toBe(false);
    expect(withFieldSaves(ROWS, result.current.saves)[0].label).toBe('Age at entry');

    await act(async () => read.resolve());
    expect(result.current.saves).toEqual([]);
  });

  it('sends the edits in the order they were made', async () => {
    const first = deferred<typeof ok>();
    updateField.mockReturnValueOnce(first.promise);
    const {result} = mount();

    act(() => {
      void result.current.save([{...AGE, updates: {label: 'One'}}]);
      void result.current.save([{...AGE, updates: {label: 'Two'}}]);
    });
    await act(async () => {});
    expect(updateField).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve(ok));
    await waitFor(() => expect(updateField).toHaveBeenCalledTimes(2));
    expect(updateField.mock.calls[1][3]).toEqual({label: 'Two'});
  });

  it('keeps a refused edit on screen, names it, and sends it again on request', async () => {
    updateField.mockResolvedValueOnce(refused('No connection.'));
    const {result} = mount();
    await act(async () => {
      expect(await result.current.save([{...AGE, updates: {description: 'In years'}}])).toBe(false);
    });

    expect(result.current.saves).toMatchObject([{status: 'failed', reason: 'No connection.'}]);
    expect(withFieldSaves(ROWS, result.current.saves)[0].description).toBe('In years');
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('“Age”');

    await act(async () => result.current.retry(result.current.saves[0]));
    await waitFor(() => expect(result.current.saves).toEqual([]));
    expect(updateField).toHaveBeenLastCalledWith('p1', 't1', 'f1', {description: 'In years'});
  });

  it('gives a refused edit up on request', async () => {
    updateField.mockResolvedValueOnce(refused('No connection.'));
    const {result} = mount();
    await act(async () => void (await result.current.save([{...AGE, updates: {description: 'In years'}}])));
    act(() => result.current.undo(result.current.saves[0]));
    expect(result.current.saves).toEqual([]);
  });

  it('drops only the part of a refused edit that is written over', async () => {
    updateField.mockResolvedValueOnce(refused('No connection.'));
    const {result} = mount();
    await act(
      async () => void (await result.current.save([{...AGE, updates: {description: 'In years', is_required: true}}])),
    );
    await act(async () => void (await result.current.save([{...AGE, updates: {description: 'In months'}}])));

    await waitFor(() => expect(result.current.saves).toHaveLength(1));
    expect(result.current.saves[0]).toMatchObject({status: 'failed', updates: {is_required: true}});
  });

  it('drops a refused change of type whole when the type is changed again', async () => {
    updateField.mockResolvedValueOnce(refused('No connection.'));
    const {result} = mount();
    await act(
      async () =>
        void (await result.current.save([{...AGE, updates: {field_type: 'text', allowed_values: null}}])),
    );
    await act(async () => void (await result.current.save([{...AGE, updates: {field_type: 'select'}}])));
    await waitFor(() => expect(result.current.saves).toEqual([]));
  });
});
