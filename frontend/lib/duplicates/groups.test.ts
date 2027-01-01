import {describe, expect, it} from 'vitest';

import {answerFor, answerNews, differingRows, isTicked, sameLabel, sourceLabel, whyAlike, whyUnticked} from '@/lib/duplicates/groups';
import {groupCopy, group} from '@/test/helpers/duplicateGroups';

const NONE = new Map<string, boolean>();
const removedNeighbour = {article_id: 'x', title: 'Old copy', removed: true};
const PAIR = group('k', ['a']);
const moved = groupCopy('c', {direct: false, joined_through: removedNeighbour});
// Kept k; a matches it, b was told apart, c is only joined through a.
const FOUR = group('k', [
  'a',
  groupCopy('b', {told_apart: {at: '2026-11-03T12:00:00Z', by_name: 'Ana'}}),
  groupCopy('c', {direct: false, joined_through: {article_id: 'a', title: 'Title a', removed: false}}),
]);

describe('differingRows', () => {
  it('names the fields that are not equal in all copies, ignoring case and spacing', () => {
    const rows = differingRows([
      groupCopy('k', {title: 'A  Trial', doi: '10.1/X', publication_year: 2020}),
      groupCopy('a', {title: 'a trial', doi: '10.1/x', publication_year: 2020}),
      groupCopy('b', {title: 'a trial', doi: '10.1/x', publication_year: 2021, has_pdf: true, authors: ['Lee']}),
    ]);
    expect(rows).toEqual(['authors', 'publication_year', 'has_pdf']);
  });
});

describe('answerFor', () => {
  const ids = {version: PAIR.version, kept_article_id: 'k'};

  it('S leaves an untouched unticked copy in neither list', () => {
    expect(answerFor(FOUR, NONE, 'same')).toEqual({version: FOUR.version, kept_article_id: 'k', same: ['a'], different: []});
  });

  it('S removes a copy ticked by hand', () => {
    expect(answerFor(FOUR, new Map([['c', true]]), 'same')).toMatchObject({same: ['a', 'c'], different: []});
  });

  it('S calls a copy unticked by hand different', () => {
    expect(answerFor(FOUR, new Map([['a', false], ['c', true]]), 'same')).toMatchObject({same: ['c'], different: ['a']});
  });

  it('D calls every copy sent different', () => {
    expect(answerFor(FOUR, NONE, 'different')).toMatchObject({same: [], different: ['a', 'b', 'c']});
  });

  it('a pair sends its one id, direct or not', () => {
    expect(answerFor(PAIR, NONE, 'same')).toEqual({...ids, same: ['a'], different: []});
    expect(answerFor(group('k', [moved]), NONE, 'same')).toMatchObject({same: ['c'], different: []});
    expect(answerFor(PAIR, NONE, 'different')).toEqual({...ids, same: [], different: ['a']});
  });
});

describe('isTicked', () => {
  it('starts ticked only for a direct copy nobody told apart', () => {
    expect(FOUR.copies.slice(1).map((c) => isTicked(c, NONE))).toEqual([true, false, false]);
  });
});

describe('sameLabel', () => {
  it('is plain for a pair', () => {
    expect(sameLabel(PAIR, NONE)).toBe('Same article');
  });

  it('counts what goes', () => {
    expect(sameLabel(group('k', ['a', 'b']), NONE)).toBe('Same article: remove 2');
  });

  it('counts what is asked next, the copies not sent included', () => {
    const three = group('k', ['a', 'b', groupCopy('c', {direct: false, joined_through: removedNeighbour})]);
    expect(sameLabel(three, NONE)).toBe('Same article: remove 2. 1 more to compare');
    expect(sameLabel({...three, more: 10}, NONE)).toBe('Same article: remove 2. 11 more to compare');
  });

  it('does not count a copy told apart whose look-alike goes: nothing asks about it again', () => {
    const apart = groupCopy('b', {
      direct: false,
      joined_through: {article_id: 'a', title: 'Title a', removed: false},
      told_apart: {at: '2026-11-03T12:00:00Z', by_name: 'Ana'},
    });
    const three = group('k', ['a', apart]);
    expect(sameLabel(three, NONE)).toBe('Same article: remove 1');
    expect(sameLabel(group('k', ['a', 'c', apart]), new Map([['a', false]]))).toBe(
      'Same article: remove 1. 1 more to compare',
    );
  });

  it('is plain with nothing ticked', () => {
    expect(sameLabel(group('k', ['a', 'b']), new Map([['a', false], ['b', false]]))).toBe('Same article');
  });
});

describe('whyUnticked', () => {
  const why = (id: string, me?: string) => whyUnticked(FOUR, FOUR.copies.find((c) => c.article_id === id)!, me);

  it('says nothing of a copy that starts ticked', () => {
    expect(why('a')).toBeNull();
  });

  it('names who told it apart, or says you', () => {
    expect(why('b')).toBe('Ana said different on 3 Nov');
    expect(why('b', 'Ana')).toBe('You said different on 3 Nov');
    const unnamed = groupCopy('b', {told_apart: {at: '2026-11-03T12:00:00Z', by_name: null}});
    expect(whyUnticked(FOUR, unnamed)).toBe('Marked different on 3 Nov');
  });

  it('names the copy it looks like', () => {
    expect(why('c')).toBe('Looks like copy 2, not like the kept one');
  });

  it('shows a title as it is written', () => {
    const odd = groupCopy('d', {direct: false, joined_through: {...removedNeighbour, title: "Cost in US$' and $&"}});
    expect(whyUnticked(FOUR, odd)).toContain("'Cost in US$' and $&'");
  });

  it('names a removed record it looks like, and one that was not sent', () => {
    expect(whyUnticked(FOUR, moved)).toBe("Looks like 'Old copy', already removed, not like the kept one");
    const unsent = groupCopy('d', {direct: false, joined_through: {article_id: 'z', title: 'Far copy', removed: false}});
    expect(whyUnticked(FOUR, unsent)).toBe("Looks like 'Far copy', not like the kept one");
  });
});

describe('whyAlike', () => {
  const why = (match_label: string | null | undefined) => whyAlike(groupCopy('a', {match_label}));

  it('says that a translated title matched, since the titles shown differ', () => {
    expect(why('translated_title')).toBe('The translated title is the same');
  });

  it.each(['pmid', 'doi_title', 'title', 'doi_only', 'similar_title'])('says nothing of %s, which the fields show', (label) => {
    expect(why(label)).toBeNull();
  });

  it('says nothing of the kept one, nor when an older server sends no label', () => {
    expect(why(null)).toBeNull();
    expect(why(undefined)).toBeNull();
  });

  it.each(['isbn', 'constructor'])('says a whole sentence of %s, a label it does not know', (label) => {
    expect(why(label)).toBe('This may be a copy of the kept one');
  });
});

describe('answerNews', () => {
  it('says what left and what is next', () => {
    expect(answerNews(2, group('k', ['a', 'b']))).toBe('2 removed. Next: Title k, 3 copies.');
    expect(answerNews(0, {...PAIR, more: 3})).toBe('Saved. Next: Title k, 5 copies.');
    expect(answerNews(1, undefined)).toBe('1 removed.');
  });
});

describe('sourceLabel', () => {
  it('names a study of the register, never Manual', () => {
    expect(sourceLabel('clinicaltrials')).toBe('ClinicalTrials.gov');
  });
});
