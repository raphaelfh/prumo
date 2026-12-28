import {afterEach, describe, expect, it} from 'vitest';

import {rangeOf} from '@/test/helpers/keyTerms';

import {selectedWords} from './selectedWords';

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
