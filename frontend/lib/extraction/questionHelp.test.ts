import {describe, expect, it} from 'vitest';
import {questionHelp} from './questionHelp';

describe('questionHelp', () => {
  it('drops a description that repeats the question', () => {
    expect(questionHelp('Were data appropriate?', 'were data  appropriate ')).toBeNull();
    expect(questionHelp('Outcome', null)).toBeNull();
  });
  it('keeps one that adds something', () => {
    expect(questionHelp('Outcome', 'Outcome as defined in the methods')).toBe('Outcome as defined in the methods');
  });
});
