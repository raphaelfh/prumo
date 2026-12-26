import {beforeEach, describe, expect, it} from 'vitest';

import {homeNumbers, isNewRecords, lastAnswers, lastRecord, rememberDone, whoDecides} from '@/lib/screening/home';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

let next = 0;
function row(overrides: Partial<ScreeningRecordRow> = {}): ScreeningRecordRow {
  next += 1;
  return {
    article_id: `art${next}`,
    assignment_id: `as${next}`,
    phase: 'title_abstract',
    title: `Record ${next}`,
    queue_rank: next,
    status: 'to_screen',
    my_decision: null,
    my_answered_at: null,
    held_as_duplicate: false,
    selected_elsewhere: false,
    ...overrides,
  } as ScreeningRecordRow;
}

beforeEach(() => localStorage.clear());

describe('homeNumbers', () => {
  it('counts my answers while nothing is decided', () => {
    const numbers = homeNumbers([row({status: 'waiting', my_decision: 'include'}), row()]);
    expect(numbers).toMatchObject({total: 2, answered: 1, left: 1, waiting: 1});
  });

  it("is not moved by a colleague's answer that still waits", () => {
    const before = homeNumbers([row(), row()]);
    const after = homeNumbers([row(), row({status: 'in_review'})]);
    expect(after.answered).toBe(before.answered);
  });

  it('counts an outcome or a difference I may see', () => {
    const rows = [row({status: 'included'}), row({status: 'conflict'}), row({status: 'maybe'}), row()];
    expect(homeNumbers(rows).answered).toBe(3);
    expect(homeNumbers(rows).decided).toBe(2);
  });

  it('leaves out records selected elsewhere, also from those that wait', () => {
    const rows = [
      row({status: 'waiting', my_decision: 'include', selected_elsewhere: true}),
      row({status: 'to_screen', selected_elsewhere: true, held_as_duplicate: true}),
      row(),
    ];
    expect(homeNumbers(rows)).toMatchObject({total: 1, answered: 0, waiting: 0, held: []});
  });

  it('names the records kept out as possible duplicates', () => {
    const held = row({held_as_duplicate: true});
    expect(homeNumbers([held, row()])).toMatchObject({held: [held.article_id], left: 1});
  });
});

describe('the last answers', () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`;

  it('lists the newest ten, newest first', () => {
    const rows = Array.from({length: 12}, (_, i) => row({my_decision: 'include', my_answered_at: at(i + 1)}));
    const list = lastAnswers([...rows, row()]);
    expect(list).toHaveLength(10);
    expect(list[0].my_answered_at).toBe(at(12));
  });

  it('takes the record Undo would take back as the last one', () => {
    const older = row({my_decision: 'exclude', my_answered_at: at(1)});
    const newer = row({my_decision: 'include', my_answered_at: at(2)});
    expect(lastRecord([older, newer], {assignment_id: older.assignment_id, decision_id: 'd'})).toEqual({
      row: older,
      undo: true,
    });
    expect(lastRecord([older, newer], null)).toEqual({row: newer, undo: false});
    expect(lastRecord([row()], null)).toBeNull();
  });
});

describe('new records after finishing', () => {
  it('is new only with a memory of finishing and no released duplicate among them', () => {
    expect(isNewRecords('u1', 'p1', ['a'], 9)).toBe(false);
    rememberDone('u1', 'p1', {held: ['dup'], total: 5});
    expect(isNewRecords('u1', 'p1', ['a'], 6)).toBe(true);
    expect(isNewRecords('u1', 'p1', ['a', 'dup'], 7)).toBe(false);
    expect(isNewRecords('u2', 'p1', ['a'], 6)).toBe(false);
  });

  it('is not new when more are left than arrived: some answers were taken back', () => {
    rememberDone('u1', 'p1', {held: [], total: 5});
    expect(isNewRecords('u1', 'p1', ['a'], 5)).toBe(false);
    expect(isNewRecords('u1', 'p1', ['a', 'b'], 6)).toBe(false);
  });
});

describe('whoDecides', () => {
  const config = (overrides: Partial<ScreeningConfigRead>) =>
    ({reviewer_count: null, full_text_reviewer_count: null, ...overrides}) as ScreeningConfigRead;

  it('reads the new fields', () => {
    expect(
      whoDecides(config({reviewer_count: 2, title_abstract_decides: 'two_people', full_text_decides: 'none'})),
    ).toEqual({title_abstract: 'two_people', full_text: 'none'});
  });

  it('reads the counts where the new fields are missing', () => {
    expect(whoDecides(config({reviewer_count: 1, full_text_reviewer_count: 2}))).toEqual({
      title_abstract: 'one_person',
      full_text: 'two_people',
    });
    expect(whoDecides(config({reviewer_count: 2}))).toEqual({title_abstract: 'two_people', full_text: 'none'});
    expect(whoDecides(config({}))).toEqual({title_abstract: null, full_text: null});
  });
});
