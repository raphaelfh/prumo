import {describe, expect, it} from 'vitest';

import {answeredFirst, placesByMatch, rankInQueue, recordsOf} from './listOrder';
import type {ScreeningRecordRow} from '@/services/screeningService';

const row = (id: string, rank: number, over: Partial<ScreeningRecordRow> = {}) =>
  ({
    assignment_id: id,
    queue_rank: rank,
    status: 'to_screen',
    held_as_duplicate: false,
    selected_elsewhere: false,
    my_decision: null,
    my_answered_at: null,
    ...over,
  }) as ScreeningRecordRow;
const ids = (rows: ScreeningRecordRow[]) => rows.map((one) => one.assignment_id);
const answered = (id: string, rank: number, at: string | null) =>
  row(id, rank, {status: 'included', my_decision: 'include', my_answered_at: at});

describe('rankInQueue', () => {
  it('is the starting order, or the place the person’s own sorting gave', () => {
    expect(rankInQueue(row('a', 7), {isOwn: true, places: null})).toBe(7);
    expect(rankInQueue(row('a', 7, {my_place: 2}), {isOwn: true, places: null})).toBe(2);
  });

  it('under AI first it is the place by match, never the own one; a record the order does not know comes last', () => {
    const places = placesByMatch({line: 45, above: ['b'], below: ['c'], not_scored: ['d']});
    const of = (one: ScreeningRecordRow) => rankInQueue(one, {isOwn: false, places});
    expect([row('b', 9), row('c', 8), row('d', 7)].map(of)).toEqual([0, 1, 2]);
    expect(of(row('new', 1))).toBeGreaterThan(2);
    expect(rankInQueue(row('a', 7, {my_place: 2}), {isOwn: false, places: null})).toBe(7);
  });
});

describe('recordsOf', () => {
  const rows = [
    row('late', 5),
    answered('older', 1, '2026-12-01T10:00:00Z'),
    row('first', 2),
    answered('newer', 4, '2026-12-02T10:00:00.5+00:00'),
    row('held', 3, {held_as_duplicate: true}),
    row('elsewhere', 6, {selected_elsewhere: true}),
  ];
  const place = {isOwn: true, places: null};

  it('To screen has what the queue has, in its order', () => {
    expect(ids(recordsOf(rows, 'to_screen', place))).toEqual(['first', 'late']);
    expect(ids(recordsOf([row('a', 1, {my_place: 9}), row('b', 2, {my_place: 1})], 'to_screen', place))).toEqual(['b', 'a']);
  });

  it('Answered has my answers, newest first; one without a date comes last', () => {
    expect(ids(recordsOf([...rows, answered('undated', 9, null)], 'answered', place))).toEqual(['newer', 'older', 'undated']);
    expect(ids(answeredFirst(rows))).toEqual(['newer', 'older']);
  });

  it('Excluded by AI has what the AI excluded, in the starting order, and Answered has none of it', () => {
    const by = (id: string, rank: number, outcome: 'include' | 'exclude', outcome_kind: 'ai' | 'solo') =>
      row(id, rank, {status: outcome === 'include' ? 'included' : 'excluded', outcome, outcome_kind, my_place: 9 - rank});
    const decided = [by('second', 8, 'exclude', 'ai'), by('kept', 7, 'include', 'ai'), by('first', 5, 'exclude', 'ai'), by('person', 9, 'exclude', 'solo')];
    expect(ids(recordsOf(decided, 'ai_excluded', place))).toEqual(['first', 'second']);
    expect(recordsOf(decided, 'answered', place)).toEqual([]);
    expect(recordsOf(decided, 'to_screen', place)).toEqual([]);
  });

  it('All has every record, in the starting order whatever the queue goes by', () => {
    const places = placesByMatch({line: null, above: ['elsewhere'], below: [], not_scored: []});
    expect(ids(recordsOf(rows, 'all', {isOwn: false, places}))).toEqual([
      'older', 'first', 'held', 'newer', 'late', 'elsewhere',
    ]);
  });
});
