import {describe, expect, it} from 'vitest';

import {formatZoteroItemTypeForDisplay, itemTypeOf, ZOTERO_ITEM_TYPES} from '@/lib/zoteroItemTypes';

describe('the type of an article, as people read it', () => {
  it.each(['JOUR', 'EJOUR', 'journalArticle', 'Journal Article', ' journal article '])('%s is a journal article', (stored) => {
    expect(formatZoteroItemTypeForDisplay(stored)).toBe('Journal article');
  });

  it.each([
    ['CONF', 'Conference paper'],
    ['CHAP', 'Book section'],
    ['THES', 'Thesis'],
    ['RPRT', 'Report'],
    ['BOOK', 'Book'],
  ])('the code %s of a RIS file reads %s', (code, label) => {
    expect(formatZoteroItemTypeForDisplay(code)).toBe(label);
  });

  it.each(['Randomized Controlled Trial', 'ABST', 'constructor'])('a type of no kind known here stays as it is: %s', (stored) => {
    expect(itemTypeOf(stored)).toBeNull();
    expect(formatZoteroItemTypeForDisplay(stored)).toBe(stored);
  });

  it('knows each of its own values', () => {
    for (const {value, label} of ZOTERO_ITEM_TYPES) {
      expect(itemTypeOf(value)).toBe(value);
      expect(formatZoteroItemTypeForDisplay(value)).toBe(label);
    }
  });
});
