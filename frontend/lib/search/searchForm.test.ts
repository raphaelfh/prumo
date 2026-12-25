import {describe, expect, it} from 'vitest';

import {emptyLogValues, logSearchSchema, logValuesOf, toFileSearch, toSearchLog} from '@/lib/search/searchForm';
import {localToday} from '@/lib/search/sources';
import {searchRow} from '@/test/helpers/searchHarness';

const valid = {...emptyLogValues(), source: 'embase' as const, query: 'asthma', outcome: 'files' as const};

const errors = (values: unknown) => {
  const result = logSearchSchema.safeParse(values);
  return result.success ? {} : Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
};

describe('logSearchSchema', () => {
  it('starts at today with nothing chosen', () => {
    expect(emptyLogValues()).toMatchObject({source: '', date: localToday(), outcome: '', notKept: false});
  });

  it('asks for a source, an outcome and an answer about the query, all at once', () => {
    expect(errors(emptyLogValues())).toEqual({
      source: 'Choose the source.',
      outcome: 'Choose what came of the search.',
      query: 'Paste the query, or say that you did not keep it.',
    });
    expect(errors({...valid, query: '  '})).toHaveProperty('query');
    expect(errors({...valid, query: '', notKept: true})).toEqual({});
  });

  it('refuses a later date and an empty one', () => {
    expect(errors({...valid, date: '2999-01-01'})).toEqual({date: 'The date of the search cannot be in the future.'});
    expect(errors({...valid, date: ''})).toEqual({date: 'Pick the date of the search.'});
  });

  it('asks the name of an other source, and a reason for records left out', () => {
    expect(errors({...valid, source: 'other'})).toEqual({name: 'Write the name of the source.'});
    expect(errors({...valid, outcome: 'notImported'})).toEqual({reason: 'Write why the records are not imported.'});
  });

  it.each(['0', '-1', '1.5', 'abc', '2147483648'])('refuses %s as a count', (count) => {
    expect(errors({...valid, count})).toHaveProperty('count');
  });

  it('ignores the count of a search that found nothing', () => {
    expect(errors({...valid, outcome: 'zero', count: '0'})).toEqual({});
  });
});

describe('what is sent', () => {
  it('a search that found nothing has a count of 0 and no reason or origin', () => {
    const body = toSearchLog({...valid, outcome: 'zero', count: '5', reason: 'left over'});
    expect(body).toEqual({source: 'embase', searched_on: localToday(), query_text: 'asthma', reported_count: 0});
  });

  it('records left out carry the reason, and the count only when given', () => {
    const left = {...valid, outcome: 'notImported' as const, reason: ' no format ', notKept: true};
    expect(toSearchLog(left)).toEqual({source: 'embase', searched_on: localToday(), not_imported_reason: 'no format'});
    expect(toSearchLog({...left, count: '37'})).toHaveProperty('reported_count', 37);
  });

  it('files carry the draft and its count; an other source its name and kind', () => {
    const other = {...valid, source: 'other' as const, name: ' PsycINFO ', kind: 'register' as const, count: '812'};
    expect(toFileSearch(other)).toEqual({
      source: 'other',
      source_label: 'PsycINFO',
      kind: 'register',
      searched_on: localToday(),
      query_text: 'asthma',
      reported_count: 812,
    });
    expect(toFileSearch(valid)).not.toHaveProperty('reported_count');
  });

  it('a logged row gives its source, name, kind and text, with today', () => {
    const row = searchRow({source: 'other', source_label: 'PsycINFO', kind: 'register', query_text: 'x'});
    expect(logValuesOf(row)).toEqual({...emptyLogValues(), source: 'other', name: 'PsycINFO', kind: 'register', query: 'x'});
    expect(logValuesOf(searchRow({query_text: null}))).toMatchObject({query: '', notKept: true});
  });
});
