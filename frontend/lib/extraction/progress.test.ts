import { describe, expect, it } from 'vitest';

import type { ExtractionField } from '@/types/extraction';

import { computeProgress, computeRowProgress, type ProgressEntityProjection } from './progress';

// Only id + is_required are read by the formula.
const field = (id: string, is_required: boolean) => ({ id, is_required }) as ExtractionField;
const et = (id: string, fields: ExtractionField[], is_required = false): ProgressEntityProjection => ({ id, fields, is_required });
const entries = (byType: Record<string, string[]>) => new Map(Object.entries(byType).map(([id, ids]) => [id, new Set(ids)]));

describe('computeProgress', () => {
  it('a section with required questions counts those only', () => {
    const sections = [et('e1', [field('f1', true), field('f2', true), field('note', false)])];
    expect(computeProgress({ i1_f1: 'x', i1_note: 'y' }, sections, entries({ e1: ['i1'] })))
      .toEqual({ completed: 1, total: 2, percentage: 50, requiredTotal: 2, requiredLeft: 1 });
  });

  it('a section without any counts all its questions, and owes nothing', () => {
    const sections = [et('e1', [field('f1', false), field('f2', false)])];
    expect(computeProgress({ i1_f1: 'x' }, sections, entries({ e1: ['i1'] })))
      .toEqual({ completed: 1, total: 2, percentage: 50, requiredTotal: 0, requiredLeft: 0 });
  });

  it('a form adds its sections up, each by its own rule', () => {
    const sections = [et('study', [field('must', true), field('note', false)]), et('outcomes', [field('o1', false), field('o2', false)])];
    expect(computeProgress({ o_o1: 'x', o_o2: 'y' }, sections, entries({ study: ['s'], outcomes: ['o'] })))
      .toEqual({ completed: 2, total: 3, percentage: 67, requiredTotal: 1, requiredLeft: 1 });
  });

  it('counts a question once per entry, those of empty entries too', () => {
    expect(computeProgress({ m1_f1: 'filled' }, [et('models', [field('f1', true)])], entries({ models: ['m1', 'm2'] })))
      .toMatchObject({ completed: 1, total: 2, percentage: 50 });
  });

  it('a value of an entry that is not measured counts on neither side', () => {
    const sections = [et('models', [field('f1', true)])];
    expect(computeProgress({ m1_f1: 'other entry' }, sections, entries({ models: ['m2'] }))).toMatchObject({ completed: 0, total: 1 });
    expect(computeProgress({ m1_f1: 'other entry', m2_f1: 'this one' }, sections, entries({ models: ['m2'] })))
      .toMatchObject({ completed: 1, total: 1 });
  });

  it('a section without an entry counts nothing, unless the template requires it: then it owes one', () => {
    const model = [field('m1', true), field('m2', true)];
    const only = entries({ study: ['s'] });
    const values = { s_s1: 'a', gone_m1: 'left from an entry that was removed' };
    const study = et('study', [field('s1', true)]);
    expect(computeProgress(values, [study, et('models', model)], only)).toMatchObject({ completed: 1, total: 1, requiredLeft: 0 });
    expect(computeProgress(values, [study, et('models', model, true)], only)).toMatchObject({ completed: 1, total: 3, requiredLeft: 2 });
  });

  it.each([
    ['an empty text', '', 0],
    ['null', null, 0],
    ['undefined', undefined, 0],
    ['a unit without a number', { value: '', unit: 'mg' }, 0],
    ['a number with its unit', { value: '5', unit: 'mg' }, 1],
    ['a number and its unit as the server sends it', { value: { value: '5', unit: 'mg' } }, 1],
    ['"no information"', { value: null, absent_reason: 'no_information' }, 1],
  ])('%s: filled as the finalize gate reads it', (_name, value, completed) => {
    expect(computeProgress({ i1_n: value }, [et('e1', [field('n', true)])], entries({ e1: ['i1'] })).completed).toBe(completed);
  });

  it('a form with nothing to count is at 0 and never NaN', () => {
    expect(computeProgress({}, [], new Map())).toEqual({ completed: 0, total: 0, percentage: 0, requiredTotal: 0, requiredLeft: 0 });
  });
});

describe('computeRowProgress', () => {
  it('gives the percentage of the same form from the rows the server sends', () => {
    const sections = [et('e1', [field('f1', true), field('f2', true)]), et('models', [field('m1', true)])];
    const rows = [{ id: 'i1', entity_type_id: 'e1' }];
    const val = (field_id: string, value: unknown) => ({ instance_id: 'i1', field_id, value });
    expect(computeRowProgress(rows, [val('f1', { value: 'x' })], sections)).toBe(50);
    expect(computeRowProgress(rows, [val('f1', { value: 'x' }), val('f2', { value: 'y' })], sections)).toBe(100);
    expect(computeRowProgress([], [], sections)).toBe(0);
  });
});
