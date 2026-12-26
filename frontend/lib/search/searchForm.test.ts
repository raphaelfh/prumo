import {describe, expect, it} from 'vitest';

import {
  correctSearchSchema,
  correctValuesOf,
  emptyLogValues,
  logSearchSchema,
  logValuesOf,
  toFileSearch,
  toSearchCorrection,
  toSearchLog,
} from '@/lib/search/searchForm';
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

describe('a correction', () => {
  const row = searchRow({platform: 'Ovid', limits_note: 'English', query_text: 'asthma'});
  const values = correctValuesOf(row);
  const problems = (over: object) => {
    const result = correctSearchSchema(values).safeParse({...values, ...over});
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
  };

  it('starts from what the row kept', () => {
    expect(values).toEqual({
      source: 'embase', name: '', kind: 'database', platform: 'Ovid', date: '2026-12-01',
      query: 'asthma', limits: 'English', count: '812',
    });
    expect(correctValuesOf(searchRow({reported_count: null}))).toMatchObject({platform: '', query: '', count: ''});
  });

  it('takes an empty count and 0, and refuses what is no count', () => {
    expect(problems({count: ''})).toEqual([]);
    expect(problems({count: '0'})).toEqual([]);
    for (const count of ['-1', '1.5', 'abc', '2147483648']) expect(problems({count})).toEqual(['count']);
  });

  it('asks the name of an other source, a source and a date', () => {
    expect(problems({source: 'other'})).toEqual(['name']);
    expect(problems({source: '', date: ''})).toEqual(['source', 'date']);
  });

  it('checks the date only when it was changed', () => {
    // Dated by someone whose day had already begun.
    const ahead = correctValuesOf(searchRow({searched_on: '2999-01-01'}));
    const dated = (date: string) => correctSearchSchema(ahead).safeParse({...ahead, date}).success;
    expect(dated('2999-01-01')).toBe(true);
    expect(dated('2999-01-02')).toBe(false);
    expect(dated('')).toBe(false);
    expect(problems({date: '2999-01-01'})).toEqual(['date']);
  });

  it('sends only the changed fields, and null for an emptied one', () => {
    expect(toSearchCorrection(values, values)).toEqual({});
    expect(toSearchCorrection({...values, date: '2026-11-30'}, values)).toEqual({searched_on: '2026-11-30'});
    expect(toSearchCorrection({...values, platform: ' ', limits: '', query: '  ', count: ''}, values)).toEqual({
      platform: null, limits_note: null, query_text: null, reported_count: null,
    });
    expect(toSearchCorrection({...values, count: '0'}, values)).toEqual({reported_count: 0});
  });

  it('a space around a value, or 0812 for 812, is no change', () => {
    const same = {...values, platform: 'Ovid ', limits: ' English', query: 'asthma\n', count: ' 0812 '};
    expect(toSearchCorrection(same, values)).toEqual({});
    const other = {...values, source: 'other' as const, name: 'PsycINFO'};
    expect(toSearchCorrection({...other, name: 'PsycINFO '}, other)).toEqual({});
    // A changed query is sent as it was pasted.
    expect(toSearchCorrection({...values, query: 'asthma AND child\n'}, values)).toEqual({
      query_text: 'asthma AND child\n',
    });
  });

  it('sends name and kind on entering other, only what changed while in it, and neither on leaving', () => {
    const entered = {...values, source: 'other' as const, name: ' PsycINFO '};
    expect(toSearchCorrection(entered, values)).toEqual({
      source: 'other', source_label: 'PsycINFO', kind: 'database',
    });
    expect(toSearchCorrection({...entered, kind: 'register'}, entered)).toEqual({kind: 'register'});
    expect(toSearchCorrection({...entered, source: 'central', name: 'x', kind: 'register'}, entered)).toEqual({
      source: 'central',
    });
  });
});
