import {describe, expect, it} from 'vitest';
import {answerText} from './answerText';

describe('answerText', () => {
  it('prints a yes/no answer in words', () => {
    expect(answerText(true, {fieldType: 'boolean'})).toBe('Yes');
    expect(answerText(false, {fieldType: 'boolean'})).toBe('No');
  });
  it('prints option labels, one or several', () => {
    const allowedValues = ['Y', 'PY', 'PN', 'N'];
    expect(answerText('PY', {fieldType: 'select', allowedValues})).toBe('Probably yes');
    expect(answerText(['Y', 'N'], {fieldType: 'multiselect', allowedValues})).toBe('Yes, No');
  });
  it('prints an "Other" answer as the text the person wrote', () => {
    const allowedValues = [{value: 'rct', label: 'Randomised trial'}];
    expect(answerText({selected: 'other', other_text: 'Registry'}, {fieldType: 'select', allowedValues})).toBe('Registry');
    expect(answerText({selected: ['rct'], other_texts: ['Registry']}, {fieldType: 'multiselect', allowedValues}))
      .toBe('Randomised trial, Registry');
  });
  it('prints a number with its unit, zero included', () => {
    expect(answerText({value: 0, unit: 'months'}, {fieldType: 'number'})).toBe('0 months');
    expect(answerText(0, {fieldType: 'number'})).toBe('0');
  });
  it('leaves a letter that is free text alone', () => {
    expect(answerText('Y', {fieldType: 'text'})).toBe('Y');
  });
});
