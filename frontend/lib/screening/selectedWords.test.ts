import {afterEach, describe, expect, it} from 'vitest';

import {rangeOf} from '@/test/helpers/keyTerms';

import {bareWords, selectedWords} from './selectedWords';
import {findTerms} from './termMatch';

afterEach(() => document.body.replaceChildren());

function page() {
  const main = document.createElement('main');
  main.innerHTML = `
    <h2><span data-key-term-text>Home <span data-key-term>care</span> at night</span></h2>
    <p>Journal of care</p>
    <p><span data-key-term-text>(Adults), aged 18 to 65; one two three four five six seven eight nine. x</span></p>`;
  document.body.append(main);
}
const words = (from: string, to?: string) => {
  page();
  return selectedWords(rangeOf(from, to));
};

describe('bareWords', () => {
  it('cuts signs, and a mark that lost its letter, at the ends', () => {
    expect(bareWords(' (2.5  mg) ')).toBe('2.5 mg');
    expect(bareWords('+/-')).toBe('');
    expect(bareWords('\u0e34ดเชื้อ')).toBe('ดเชื้อ');
  });
  it('makes no space of a byte-order mark inside a word, which would then mark nothing', () => {
    const word = bareWords('the pla\ufeffcebo ');
    expect(word).toBe('the placebo');
    expect(findTerms('the pla\ufeffcebo', [word])).toHaveLength(1);
  });
  it('reads a very long run of signs once', () => {
    const word = `a${'.'.repeat(100_000)}b`;
    expect(bareWords(`(${word})`)).toBe(word);
  });
});

describe('selectedWords', () => {
  it('gives the words without what stands around them, across a mark', () => {
    expect(words('Home', 'care')).toEqual({text: 'Home care', isTooMuch: false});
  });
  it('cuts spaces and punctuation at the ends', () => {
    expect(words('(Adults), ')).toEqual({text: 'Adults', isTooMuch: false});
  });
  it('takes 8 words and refuses 9', () => {
    expect(words('one', 'eight')).toMatchObject({text: 'one two three four five six seven eight', isTooMuch: false});
    document.body.replaceChildren();
    expect(words('one', 'nine')).toMatchObject({isTooMuch: true});
  });
  it('refuses words of two paragraphs', () => {
    expect(words('night', 'Adults')).toMatchObject({isTooMuch: true});
  });
  it('refuses words of two paragraphs that are one text', () => {
    page();
    const text = document.querySelector('main > p:last-child > span')!;
    text.textContent = 'Care at home.\nNurses came.';
    expect(selectedWords(rangeOf('home', 'Nurses'))).toMatchObject({isTooMuch: true});
    // A triple press takes the end of its line too.
    expect(selectedWords(rangeOf('Care', '.\n'))).toEqual({text: 'Care at home', isTooMuch: false});
  });
  it('takes the whole of a word that was caught in part, which alone would mark nothing', () => {
    expect(words('dults')).toEqual({text: 'Adults', isTooMuch: false});
    document.body.replaceChildren();
    // Across a mark, and with a letter of the next word.
    expect(words('ome ca', 're a')).toEqual({text: 'Home care at', isTooMuch: false});
    document.body.replaceChildren();
    expect(words('ged 1', '8')).toEqual({text: 'aged 18', isTooMuch: false});
  });
  it('takes the letters as they are where a script has no spaces', () => {
    page();
    document.querySelector('main > p:last-child > span')!.textContent = '高血圧の患者';
    expect(selectedWords(rangeOf('血圧'))).toEqual({text: '血圧', isTooMuch: false});
  });
  it('keeps the punctuation between the words, and what it gives is found at that very place', () => {
    const line = 'Of 2.5 mg/day (n=40), 1,5% had «CD4+ cells»; diabetes, type 2 & COVID-19/SARS. Heart ❤️ use\u200e, ผู้ป่วย!';
    page();
    document.querySelector('main > p:last-child > span')!.textContent = line;
    const node = document.querySelector('main > p:last-child > span')!.firstChild!;
    const range = document.createRange();
    const missed: string[] = [];
    let accepted = 0;
    for (let start = 0; start < line.length; start += 1) {
      for (let end = start + 1; end <= line.length; end += 1) {
        range.setStart(node, start);
        range.setEnd(node, end);
        const words = selectedWords(range);
        if (!words || words.isTooMuch) continue;
        accepted += 1;
        const isThere = findTerms(line, [words.text]).some((mark) => mark.start < end && mark.end > start);
        if (!isThere) missed.push(words.text);
      }
    }
    expect(missed).toEqual([]);
    expect(accepted).toBeGreaterThan(1000);
    expect(selectedWords(rangeOf('2.5 mg'))).toEqual({text: '2.5 mg', isTooMuch: false});
    expect(selectedWords(rangeOf('diabetes, type 2 '))).toEqual({text: 'diabetes, type 2', isTooMuch: false});
  });
  it('is nothing for spaces, one letter, or text that is not of the record', () => {
    page();
    expect(selectedWords(rangeOf(' ', ' ', document.querySelector('[data-key-term-text]')!))).toBeNull();
    expect(selectedWords(rangeOf('x', 'x', document.querySelector('main > p:last-child')!))).toBeNull();
    expect(selectedWords(rangeOf('Journal'))).toBeNull();
  });
  it('leaves out what was selected beside the text', () => {
    expect(words('night', 'Journal')).toEqual({text: 'night', isTooMuch: false});
  });
});
