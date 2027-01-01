import {describe, expect, it} from 'vitest';

import {projectInitial, projectNameOf} from './projectName';

const HEART = 'In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?';
const FAMILY = '👨‍👩‍👧';

describe('projectNameOf', () => {
  it.each([
    ['a short line', 'Do statins help?', 'Do statins help?'],
    ['a long line, cut at a word', HEART, 'In adults with heart failure, do machine-learning models predict 30-day readmission better than the…'],
    ['exactly 100', `${'a'.repeat(39)} ${'b'.repeat(60)}`, `${'a'.repeat(39)} ${'b'.repeat(60)}`],
    ['a cut that falls right after a word', `${'a'.repeat(40)} ${'b'.repeat(58)} more`, `${'a'.repeat(40)} ${'b'.repeat(58)}…`],
    ['one long word', 'x'.repeat(200), `${'x'.repeat(99)}…`],
    ['a tiny word before a long one', `A ${'x'.repeat(200)}`, `A ${'x'.repeat(97)}…`],
    ['several lines, blank ones first', '\r\n  \n Sepsis  in\tchildren \r\nBackground: …', 'Sepsis in children'],
    ['Unicode line separators', '\u2028Sepsis\u2029Background', 'Sepsis'],
    ['NUL and other control characters', 'Sep\u0000sis\u0007 care', 'Sep sis care'],
    ['a first line of only invisible format characters', '\u200B\u200E\u200F\u00AD\u2060\nSepsis care', 'Sepsis care'],
    ['a first line of only direction controls', '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\uFEFF\nSepsis care', 'Sepsis care'],
    ['format characters inside a word', '\uFEFFSep\u00ADsis\u200B \u2067care\u2069', 'Sepsis care'],
    ['the joiners stay: emoji and non-joining scripts', `${FAMILY} می\u200Cشود`, `${FAMILY} می\u200Cشود`],
    ['nothing', '', 'Untitled review'],
    ['blank', ' \n\t', 'Untitled review'],
    ['two characters', 'AI', 'Untitled review'],
    ['three', 'ICU', 'ICU'],
    ['one family emoji is one character', FAMILY, 'Untitled review'],
  ])('%s', (_case, text, name) => {
    expect(projectNameOf(text)).toBe(name);
  });

  it('never cuts an emoji or an accent in two', () => {
    expect(projectNameOf(`${'x'.repeat(95)}${FAMILY}${'y'.repeat(20)}`)).toBe(`${'x'.repeat(95)}…`);
    expect(projectNameOf(`${'x'.repeat(98)}e\u0301yyy`)).toBe(`${'x'.repeat(98)}…`);
  });

  it('is quick on a single line of 60,000 characters', () => {
    expect(projectNameOf('word '.repeat(12_000)).length).toBeLessThanOrEqual(100);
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
