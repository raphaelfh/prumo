import {beforeEach, describe, expect, it} from 'vitest';

import {
  hasFullTextStep,
  homeCounts,
  isNewRecords,
  lastRecord,
  nextStep,
  rememberDone,
  whoDecides,
} from '@/lib/screening/home';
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

describe('nextStep', () => {
  const none = {title_abstract: 0, full_text: 0, second_look: 0, duplicates: 0};
  it.each([
    ['what is to resolve first', 'title_abstract', {...none, second_look: 1, full_text: 2, duplicates: 3}, 'second_look'],
    ['never the page one is on', 'second_look', {...none, second_look: 1, full_text: 2}, 'full_text'],
    ['the duplicates last', 'full_text', {...none, full_text: 1, duplicates: 3}, 'duplicates'],
    ['nothing waits', 'duplicates', none, null],
  ] as const)('%s', (_, here, waits, step) => {
    expect(nextStep(here, waits)).toBe(step);
  });
});

describe('homeCounts', () => {
  it('counts what is left for me and what waits for a colleague', () => {
    const numbers = homeCounts([row({status: 'waiting', my_decision: 'include'}), row()]);
    expect(numbers).toMatchObject({total: 2, decided: 0, left: 1, waiting: 1});
  });

  it('counts a record that others are answering neither as decided nor as waiting', () => {
    expect(homeCounts([row(), row({status: 'in_review'})])).toMatchObject({total: 2, decided: 0, left: 1, waiting: 0});
  });

  it('counts an outcome as decided, a difference not', () => {
    const rows = [row({status: 'included'}), row({status: 'conflict'}), row({status: 'maybe'}), row()];
    expect(homeCounts(rows).decided).toBe(2);
  });

  it('counts the decisions of the AI apart from those of people', () => {
    const byAi = {status: 'excluded', outcome: 'exclude', outcome_kind: 'ai'} as const;
    const rows = [row(byAi), row({...byAi, status: 'included', outcome: 'include'}), row({status: 'excluded', outcome_kind: 'solo'}), row()];
    expect(homeCounts(rows)).toMatchObject({total: 4, decided: 1, decidedByAi: 2, left: 1});
  });

  it('leaves out records selected elsewhere, also from those that wait', () => {
    const rows = [
      row({status: 'waiting', my_decision: 'include', selected_elsewhere: true}),
      row({status: 'to_screen', selected_elsewhere: true, held_as_duplicate: true}),
      row(),
    ];
    expect(homeCounts(rows)).toMatchObject({total: 1, decided: 0, waiting: 0, held: []});
  });

  it('names the records kept out as possible duplicates', () => {
    const held = row({held_as_duplicate: true});
    expect(homeCounts([held, row()])).toMatchObject({held: [held.article_id], left: 1});
  });
});

describe('my last answer', () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`;

  it('takes the record Undo would take back as the last one', () => {
    const older = row({my_decision: 'exclude', my_answered_at: at(1)});
    const newer = row({my_decision: 'include', my_answered_at: at(2)});
    expect(lastRecord([older, newer], {assignment_id: older.assignment_id, decision_id: 'd', leaves_included: false})).toEqual({
      row: older,
      undo: true,
    });
    expect(lastRecord([older, newer], null)).toEqual({row: newer, undo: false});
    expect(lastRecord([row()], null)).toBeNull();
  });
});

describe('new records after finishing', () => {
  it('is new only with a memory of finishing and no released duplicate among them', () => {
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a'], 9)).toBe(false);
    rememberDone('u1', 'p1', 'title_abstract', {held: ['dup'], total: 5});
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a'], 6)).toBe(true);
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a', 'dup'], 7)).toBe(false);
    expect(isNewRecords('u2', 'p1', 'title_abstract', ['a'], 6)).toBe(false);
  });

  it('is not new when more are left than arrived: some answers were taken back', () => {
    rememberDone('u1', 'p1', 'title_abstract', {held: [], total: 5});
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a'], 5)).toBe(false);
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a', 'b'], 6)).toBe(false);
  });

  it('finished at title/abstract is not finished at full text, nor the reverse', () => {
    rememberDone('u1', 'p1', 'title_abstract', {held: [], total: 5});
    expect(isNewRecords('u1', 'p1', 'full_text', ['a'], 6)).toBe(false);
    localStorage.clear();
    rememberDone('u1', 'p1', 'full_text', {held: [], total: 5});
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a'], 6)).toBe(false);
    expect(isNewRecords('u1', 'p1', 'full_text', ['a'], 6)).toBe(true);
  });

  it('keeps the title/abstract memory under its old key', () => {
    localStorage.setItem('prumo:screening-done:u1:p1', JSON.stringify({held: [], total: 5}));
    expect(isNewRecords('u1', 'p1', 'title_abstract', ['a'], 6)).toBe(true);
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

  it('says whether there is a full-text step, with or without the new fields', () => {
    expect(hasFullTextStep(config({full_text_decides: 'two_people'}))).toBe(true);
    expect(hasFullTextStep(config({reviewer_count: 1, full_text_reviewer_count: 1}))).toBe(true);
    expect(hasFullTextStep(config({reviewer_count: 1, full_text_decides: 'none'}))).toBe(false);
    expect(hasFullTextStep(config({reviewer_count: 1}))).toBe(false);
    expect(hasFullTextStep(config({}))).toBe(false);
  });
});
