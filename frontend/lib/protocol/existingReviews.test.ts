import {describe, expect, it} from 'vitest';

import {reviewLinks, searchTerms, withTodaysCheck, type ReviewLink} from './existingReviews';

const subject = (condition: string, ...keywords: string[]) => ({condition, keywords});

describe('searchTerms', () => {
  it.each([
    ['condition and two keywords', subject('heart failure', 'telemonitoring', 'remote care'), '"heart failure" AND ("telemonitoring" OR "remote care")'],
    ['one keyword without brackets', subject('heart failure', 'telemonitoring'), '"heart failure" AND "telemonitoring"'],
    ['keywords alone', subject('  ', 'telemonitoring', 'remote care'), '"telemonitoring" OR "remote care"'],
    ['the condition alone', subject('heart failure'), '"heart failure"'],
    [
      'duplicates of the condition and of each other, ignoring case',
      subject('Heart failure', 'heart FAILURE', 'Telemonitoring', 'telemonitoring'),
      '"Heart failure" AND "Telemonitoring"',
    ],
    ['the first eight keywords', subject('', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'), '"a" OR "b" OR "c" OR "d" OR "e" OR "f" OR "g" OR "h"'],
    ['quotes and white space', subject(' the  "heart"\n failure ', '“remote”   care'), '"the heart failure" AND "remote care"'],
    ['blank items', subject('""', ' ', '“”', 'care'), '"care"'],
    ['nothing', subject(' ', ''), ''],
  ])('builds the terms: %s', (_name, given, expected) => {
    expect(searchTerms(given)).toBe(expected);
  });
});

const link = (links: ReviewLink[], id: ReviewLink['id']) => links.find((entry) => entry.id === id) as ReviewLink;

describe('reviewLinks', () => {
  it('carries the terms encoded, and nothing in PROSPERO or Cochrane', () => {
    const given = subject('é & # % +\nfailure', 'care');
    const terms = searchTerms(given);
    const links = reviewLinks(given, {scoping: false});
    expect(links.map((entry) => [entry.id, entry.terms])).toEqual([
      ['pubmed', 'carried'],
      ['edReviews', 'carried'],
      ['prospero', 'copied'],
      ['cochrane', 'copied'],
    ]);
    const pubmed = new URL(link(links, 'pubmed').href);
    expect(pubmed.searchParams.get('term')).toBe(terms);
    expect(pubmed.searchParams.get('filter')).toBe('pubt.systematicreview');
    expect(new URL(link(links, 'edReviews').href).searchParams.get('query')).toBe(terms);
    expect(link(links, 'prospero').href).toBe('https://www.crd.york.ac.uk/PROSPERO/search');
    expect(link(links, 'cochrane').href).toBe('https://www.cochranelibrary.com/advanced-search');
  });

  it('OSF only for scoping, with one phrase', () => {
    const osf = link(reviewLinks(subject('heart failure', 'telemonitoring'), {scoping: true}), 'osf');
    const url = new URL(osf.href);
    expect(url.origin + url.pathname).toBe('https://osf.io/search');
    expect(url.searchParams.get('search')).toBe('"heart failure"');
    expect(url.searchParams.get('tab')).toBe('3');
    expect(osf.only).toBe('"heart failure"');
    const keywordsOnly = link(reviewLinks(subject('', 'remote care', 'telemonitoring'), {scoping: true}), 'osf');
    expect(keywordsOnly.only).toBe('"remote care"');
    // The one phrase is all the terms: nothing to say apart.
    expect(link(reviewLinks(subject('heart failure'), {scoping: true}), 'osf').only).toBeUndefined();
    expect(reviewLinks(subject('heart failure'), {scoping: false}).map((entry) => entry.id)).not.toContain('osf');
  });

  it('no terms, no links', () => {
    expect(reviewLinks(subject(' ', '""'), {scoping: true})).toEqual([]);
  });
});

describe("withTodaysCheck", () => {
  const TERMS = '"heart failure" AND "telemonitoring"';
  const TODAY = new Date(2026, 11, 24, 23, 30);
  const CHECK = `24 December 2026. Terms: ${TERMS}\nWhere I looked: \nWhat I found: `;

  it('the check says when and with which terms, and claims nothing', () => {
    const {text} = withTodaysCheck('', TERMS, TODAY);
    expect(text).toBe(CHECK);
    expect(text).not.toMatch(/checked|verified|no review|none found/i);
    expect(withTodaysCheck(' \n ', TERMS, TODAY).text).toBe(CHECK);
  });

  it('keeps the text before it and puts the cursor where the person writes', () => {
    for (const before of ['Smith 2020 differs.', 'Smith 2020 differs.\n\n\n']) {
      const {text, cursor} = withTodaysCheck(before, TERMS, TODAY);
      expect(text).toBe(`Smith 2020 differs.\n\n${CHECK}`);
      expect(text.slice(0, cursor).endsWith('Where I looked: ')).toBe(true);
      expect(text.slice(cursor)).toBe('\nWhat I found: ');
    }
  });

  // A textarea's selection counts its value with LF breaks only.
  it('a text stored with CRLF breaks: the cursor still lands where the person writes', () => {
    const {text, cursor} = withTodaysCheck('Smith 2020 differs.\r\nLee 2021 too.\rKim 2022.\r\n', TERMS, TODAY);
    expect(text).toBe(`Smith 2020 differs.\nLee 2021 too.\nKim 2022.\n\n${CHECK}`);
    expect(cursor).toBe(text.indexOf('\nWhat I found'));
  });
});
