import { describe, expect, it } from 'vitest';
import { answerText } from './answerText';

const COHORT = { allowed_values: [{ value: 'coh', label: 'Cohort' }, { value: 'rct', label: 'Trial' }] };

describe('answerText', () => {
  it.each([
    ['plain text', 'abc', undefined, 'abc'],
    ['an enveloped scalar', { value: 'abc' }, undefined, 'abc'],
    ['zero', 0, undefined, '0'],
    ['a code', 'coh', COHORT, 'Cohort'],
    ['an enveloped code', { value: 'coh' }, COHORT, 'Cohort'],
    ['several codes', ['coh', 'rct'], COHORT, 'Cohort, Trial'],
    ['a number with its unit, as the form holds it', { value: 5, unit: 'mg' }, undefined, '5 mg'],
    ['a number with its unit, as it is stored', { value: { value: 5, unit: 'mg' } }, undefined, '5 mg'],
    ['a number whose unit is not chosen', { value: 5, unit: null }, undefined, '5'],
    ['another option', { selected: 'other', other_text: 'Registry' }, COHORT, 'Registry'],
    ['several with another', { selected: ['coh'], other_texts: ['Registry'] }, COHORT, 'Cohort, Registry'],
    ['yes', true, undefined, 'Yes'],
    ['no', { value: false }, undefined, 'No'],
    ['a disposition', { value: null, absent_reason: 'no_information' }, undefined, 'Not reported'],
    ['an unlabeled signaling answer', 'PY', { allowed_values: ['Y', 'PY', 'PN', 'N'] }, 'Probably yes'],
    ['a letter that is free text', 'Y', { field_type: 'text', allowed_values: ['Y', 'N'] }, 'Y'],
  ])('reads %s', (_what, value, field, text) => expect(answerText(value, field)).toBe(text));

  it.each([null, undefined, '', { value: null }, [], { value: '', unit: 'mg' }, { selected: [], other_texts: [] }])(
    'is null when there is no answer: %j', (value) => expect(answerText(value)).toBeNull());
});
