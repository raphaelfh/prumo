import {describe, expect, it} from 'vitest';

import {tabsOf, type DatabaseQueries} from '@/lib/protocol/databaseQueries';
import {queryTabToOpen} from '@/lib/protocol/queryTabToOpen';

const entry = (query: string) => ({query, state: 'written' as const, base: ''});
const LIST = ['PubMed', 'Scopus', 'Embase', 'CINAHL'];
const open = (queries: DatabaseQueries, stored: DatabaseQueries, list = LIST) => queryTabToOpen(tabsOf(list, queries), queries, stored);

describe('queryTabToOpen', () => {
  it('the first that differs from what is stored, before one that only has a query', () => {
    expect(open({Scopus: entry('a'), Embase: entry('new')}, {Scopus: entry('a'), Embase: entry('old')})).toBe('embase');
  });
  it('a query that was taken out differs too, under another spelling as well', () => {
    expect(open({Scopus: entry('a')}, {Scopus: entry('a'), 'embase.com': entry('b')})).toBe('embase');
  });
  it('the first with an error, stored as it is or not', () => {
    const long = entry('x'.repeat(50_001));
    expect(open({Scopus: entry('a'), Embase: long}, {Scopus: entry('a'), Embase: long})).toBe('embase');
  });
  it('an error before a difference', () => {
    expect(open({Scopus: entry('new'), Embase: entry('x'.repeat(50_001))}, {Scopus: entry('old')})).toBe('embase');
  });
  it('else the first with a query, else the first', () => {
    expect(open({Embase: entry('a')}, {Embase: entry('a')})).toBe('embase');
    expect(open({}, {})).toBe('scopus');
  });
  it('null without a database tab', () => {
    expect(open({}, {Embase: entry('a')}, ['PubMed'])).toBeNull();
  });
});
