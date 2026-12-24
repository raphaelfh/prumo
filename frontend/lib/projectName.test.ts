import {describe, expect, it} from 'vitest';

import {projectInitial, projectNameOf} from './projectName';

const HEART = 'In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?';
const FAMILY = '👨‍👩‍👧';

describe('projectNameOf', () => {
  it.each([
    ['a short line', 'Do statins help?', 'Do statins help?'],
    ['a long line, cut at a word', HEART, 'In adults with heart failure, do machine-learning models predict 30-day'],
    ['exactly 80', `${'a'.repeat(39)} ${'b'.repeat(40)}`, `${'a'.repeat(39)} ${'b'.repeat(40)}`],
    ['a cut that falls right after a word', `${'a'.repeat(40)} ${'b'.repeat(39)} more`, `${'a'.repeat(40)} ${'b'.repeat(39)}`],
    ['one long word', 'x'.repeat(200), 'x'.repeat(80)],
    ['a tiny word before a long one', `A ${'x'.repeat(200)}`, `A ${'x'.repeat(78)}`],
    ['several lines, blank ones first', '\r\n  \n Sepsis  in\tchildren \r\nBackground: …', 'Sepsis in children'],
    ['Unicode line separators', '\u2028Sepsis\u2029Background', 'Sepsis'],
    ['NUL and other control characters', 'Sep\u0000sis\u0007 care', 'Sep sis care'],
    ['nothing', '', 'Untitled review'],
    ['blank', ' \n\t', 'Untitled review'],
    ['two characters', 'AI', 'Untitled review'],
    ['three', 'ICU', 'ICU'],
    ['one family emoji is one character', FAMILY, 'Untitled review'],
  ])('%s', (_case, text, name) => {
    expect(projectNameOf(text)).toBe(name);
  });

  it('never cuts an emoji or an accent in two', () => {
    expect(projectNameOf(`${'x'.repeat(75)}${FAMILY}${'y'.repeat(20)}`)).toBe('x'.repeat(75));
    expect(projectNameOf(`${'x'.repeat(79)}e\u0301yyy`)).toBe('x'.repeat(79));
  });

  it('is quick on a single line of 60,000 characters', () => {
    expect(projectNameOf('word '.repeat(12_000)).length).toBeLessThanOrEqual(80);
  });
});

describe('projectInitial', () => {
  it.each([
    ['Alpha', 'A'],
    ['🫀 heart', '🫀'],
    ['', 'P'],
    [undefined, 'P'],
  ])('the initial of %j is %s', (name, initial) => {
    expect(projectInitial(name)).toBe(initial);
  });
});
