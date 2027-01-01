import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useConsensusDrafts } from './useConsensusDrafts';

const FIELD = { id: 'f1', label: 'Dose', field_type: 'number', allowed_units: ['mg', 'g'] };

describe('useConsensusDrafts — what counts as written', () => {
  it.each([
    ['a box emptied again', '', { value: '', unit: 'mg' }, []],
    ['the same number typed again', { value: 5, unit: 'mg' }, { value: '5', unit: 'mg' }, []],
    ['another number', { value: 5, unit: 'mg' }, { value: '6', unit: 'mg' }, ['k']],
    ['another unit', { value: 5, unit: 'mg' }, { value: 5, unit: 'g' }, ['k']],
    ['an answer that was cleared', { value: 5, unit: 'mg' }, { value: '', unit: 'mg' }, ['k']],
    ['that there is no information', '', { value: null, absent_reason: 'no_information' }, ['k']],
  ])('%s', (_what, from, value, typed) => {
    const { result } = renderHook(() => useConsensusDrafts());
    act(() => result.current.start('k', 'Dose', FIELD, { value: from, rationale: '', seen: null }));
    act(() => result.current.change('k', { value }));
    expect(result.current.typed).toEqual(typed);
  });
});
