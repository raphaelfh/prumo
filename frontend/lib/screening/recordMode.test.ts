/** What Look again offers on a record, and why it offers nothing: only from what the caller already sees. */
import {describe, expect, it} from 'vitest';

import {assignmentFor, config, MANAGER, row, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {hasMainPdf, recordMode, recordStatus} from '@/lib/screening/recordMode';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';

type Outcome = NonNullable<ScreeningAssignmentRead['outcome']>;
const answer = (id: string, decision: Outcome['decision']) => ({
  id,
  decision,
  exclusion_reason: null,
  rationale: null,
  created_at: '2026-01-01T00:00:00Z',
});
const peer = (id: string, decision: Outcome['decision']) => ({...answer(id, decision), reviewer_id: `u-${id}`, reviewer_name: 'Ana'});
const outcome = (kind: Outcome['kind'], decision: Outcome['decision'] = 'exclude'): Outcome => ({
  kind,
  decision,
  exclusion_reason: null,
  reasons_differ: false,
  settled_by_me: false,
});
const read = (overrides: Partial<ScreeningAssignmentRead>): ScreeningAssignmentRead => ({...assignmentFor(row()), ...overrides});

const ONE = config({title_abstract_decides: 'one_person', reviewer_count: 1, full_text_reviewer_count: 1});
const TWO = config({title_abstract_decides: 'two_people', reviewer_count: 2, full_text_reviewer_count: 1});
const mine = answer('d1', 'exclude');

describe('recordMode', () => {
  it('answers what awaits me', () => {
    expect(recordMode(read({status: 'awaiting_me'}), ONE)).toEqual({is: 'answer'});
  });

  const byAi = read({status: 'decided', outcome: outcome('ai'), can_answer: true});
  const ONLY = config({title_abstract_decides: 'ai_only', reviewer_count: 1, full_text_reviewer_count: 1});

  it('answers over a decision of the AI, which is no answer that could be kept', () => {
    expect(recordMode(byAi, ONLY)).toEqual({is: 'answer'});
  });

  it('a decision of the AI whose record has a full-text answer takes none, and says why; a viewer is told nothing', () => {
    const closed = {...byAi, can_answer: false};
    expect(recordMode(closed, ONLY)).toEqual({is: 'read_only', sentence: 'This article already has a full-text answer.'});
    expect(recordMode(closed, {...ONLY, ...VIEWER})).toEqual({is: 'read_only', sentence: null});
  });

  it('under AI only my answer closed by full text says so', () => {
    const solo = read({status: 'decided', my_decision: mine, outcome: outcome('solo')});
    expect(recordMode(solo, ONLY)).toEqual({is: 'read_only', sentence: 'This article already has a full-text answer.'});
  });

  it('changes my answer where I may, and keeps the one that stands', () => {
    const changeable = read({status: 'decided', my_decision: mine, can_change: true, outcome: outcome('solo')});
    expect(recordMode(changeable, ONE)).toEqual({is: 'change', keep: 'exclude'});
  });

  it('my own Maybe is answered again, not ruled on, also when I may rule', () => {
    const maybe = read({status: 'conflict', my_decision: answer('d1', 'maybe'), can_change: true, can_resolve: true});
    expect(recordMode(maybe, config({full_text_reviewer_count: null}))).toEqual({is: 'change', keep: 'maybe'});
  });

  const looked = read({status: 'decided', my_decision: mine, can_change: true, outcome: outcome('solo')});
  const agreed = read({
    status: 'decided', my_decision: mine, peer_decisions: [peer('d2', 'exclude')], outcome: outcome('consensus'), ruling_id: null,
  });

  it('through the door of an answer, Keep names the answer it keeps', () => {
    const door = {by: 'answer', confirms_decision_id: 'd1'} as const;
    expect(recordMode(looked, ONE, undefined, door)).toEqual({is: 'change', keep: 'exclude', confirms: 'd1'});
  });

  it('through the door of a ruling, takes one on the answers that agreed', () => {
    expect(recordMode(agreed, TWO)).toMatchObject({is: 'read_only'});
    expect(recordMode(agreed, TWO, undefined, {by: 'ruling', seen_ruling_id: null})).toEqual({
      is: 'settle',
      keep: 'exclude',
      offered: ['exclude', 'maybe', 'include'],
      on: {ruledOn: ['d1', 'd2'], seen: null, door: true},
    });
  });

  it('a door that was served before the record changed is no door', () => {
    expect(recordMode(looked, ONE, undefined, {by: 'answer', confirms_decision_id: 'd0'})).toEqual({is: 'change', keep: 'exclude'});
    expect(recordMode(agreed, TWO, undefined, {by: 'ruling', seen_ruling_id: 'r0'})).toMatchObject({is: 'read_only'});
  });

  it('settles on exactly the answers shown', () => {
    const differ = read({status: 'conflict', my_decision: mine, peer_decisions: [peer('d2', 'include')], can_resolve: true, ruling_id: null});
    expect(recordMode(differ, TWO)).toEqual({
      is: 'settle',
      keep: undefined,
      offered: ['exclude', 'maybe', 'include'],
      on: {ruledOn: ['d1', 'd2'], seen: null},
    });
  });

  it('keeps what was agreed, and offers no Maybe without a full-text step', () => {
    const settled = read({
      status: 'decided',
      my_decision: mine,
      peer_decisions: [peer('d2', 'include')],
      can_resolve: true,
      ruling_id: 'r1',
      outcome: outcome('arbitrated', 'include'),
    });
    expect(recordMode(settled, config({...MANAGER, full_text_reviewer_count: null}))).toEqual({
      is: 'settle',
      keep: 'include',
      offered: ['exclude', 'include'],
      on: {ruledOn: ['d1', 'd2'], seen: 'r1'},
    });
  });

  const TWO_PEOPLE = 'Two people decide, so only your last answer can be taken back.';
  const FULL_TEXT = 'This article already has a full-text answer.';
  const CLOSED = 'This answer can no longer be changed.';

  it.each<[string, Partial<ScreeningAssignmentRead>, ScreeningConfigRead, string | null]>([
    ['two people, the colleague has not answered', {status: 'awaiting_others', my_decision: mine}, TWO, TWO_PEOPLE],
    [
      'two people, the colleague has answered',
      {status: 'decided', my_decision: mine, peer_decisions: [peer('d2', 'exclude')], outcome: outcome('consensus')},
      TWO,
      TWO_PEOPLE,
    ],
    ['one person, my outcome', {status: 'decided', my_decision: mine, outcome: outcome('solo')}, ONE, FULL_TEXT],
    ['one person, it was agreed', {status: 'decided', my_decision: mine, outcome: outcome('arbitrated')}, ONE, FULL_TEXT],
    ['one person, two had agreed before', {status: 'decided', my_decision: mine, outcome: outcome('consensus')}, ONE, CLOSED],
    ['one person, still held', {status: 'awaiting_others', my_decision: mine}, ONE, CLOSED],
    [
      'I may not screen any more',
      {status: 'decided', my_decision: mine, outcome: outcome('solo')},
      {...ONE, ...VIEWER},
      CLOSED,
    ],
    ['decided by a colleague', {status: 'decided', peer_decisions: [peer('d2', 'exclude')], outcome: outcome('solo')}, ONE, null],
    ['in review', {status: 'awaiting_others'}, TWO, null],
    ['a viewer', {status: 'awaiting_me'}, {...ONE, ...VIEWER}, null],
  ])('read only: %s', (_case, overrides, cfg, sentence) => {
    expect(recordMode(read(overrides), cfg)).toEqual({is: 'read_only', sentence});
  });

  it('reads the old counts where the API does not say who decides', () => {
    const old = config({reviewer_count: 2});
    expect(recordMode(read({status: 'awaiting_others', my_decision: mine}), old)).toMatchObject({sentence: TWO_PEOPLE});
  });
});

const PDF = {hasPdf: true};
const NO_PDF = {hasPdf: false};

describe('hasMainPdf', () => {
  const main = [{fileRole: 'MAIN'}];
  const supplement = [{fileRole: 'SUPPLEMENT'}];
  it.each<[string, {fileRole: string}[] | undefined, boolean, boolean]>([
    ['a PDF, whatever the row says', main, false, true],
    ['no file, though the row still says yes', [], true, false],
    ['no main file, though the row says yes', supplement, true, false],
    ['the files still being read, or failed: the row says yes', undefined, true, true],
    ['the files still being read, or failed: the row says no', undefined, false, false],
  ])('%s', (_case, files, inRow, has) => {
    expect(hasMainPdf(files, {has_pdf: inRow})).toBe(has);
  });
});

describe('recordMode at full text', () => {
  const answered = (decision: Outcome['decision'], reason: string | null = null) =>
    read({
      status: 'decided',
      my_decision: {...answer('d1', decision), exclusion_reason: reason},
      can_change: true,
      outcome: outcome('solo', decision),
    });

  it('offers Exclude and Include with a PDF, and only Not retrieved without', () => {
    const awaiting = read({status: 'awaiting_me'});
    expect(recordMode(awaiting, ONE, PDF)).toEqual({is: 'answer', offered: ['exclude', 'include']});
    expect(recordMode(awaiting, ONE, NO_PDF)).toEqual({is: 'answer', offered: ['not_retrieved']});
  });

  it.each<[Outcome['decision'], {hasPdf: boolean}, string[]]>([
    ['exclude', PDF, ['exclude', 'include']],
    // The other answer waits for a PDF.
    ['exclude', NO_PDF, ['exclude', 'not_retrieved']],
    ['include', NO_PDF, ['not_retrieved', 'include']],
    ['not_retrieved', NO_PDF, ['not_retrieved']],
    // A PDF has arrived: Exclude and Include, and Not retrieved only as what stands.
    ['not_retrieved', PDF, ['exclude', 'not_retrieved', 'include']],
  ])('my %s, %o, offers %o and keeps what stands', (decision, pdf, offered) => {
    expect(recordMode(answered(decision), ONE, pdf)).toMatchObject({is: 'change', keep: decision, offered});
  });

  it('keeps an Exclude with its reason, also without a PDF', () => {
    expect(recordMode(answered('exclude', 'Wrong outcome'), ONE, NO_PDF)).toMatchObject({
      keep: 'exclude',
      reason: 'Wrong outcome',
    });
  });

  it.each([PDF, NO_PDF])('settling offers Exclude, Not retrieved and Include, %o', (pdf) => {
    const differ = read({status: 'conflict', my_decision: mine, peer_decisions: [peer('d2', 'include')], can_resolve: true, ruling_id: null});
    expect(recordMode(differ, TWO, pdf)).toEqual({
      is: 'settle',
      keep: undefined,
      offered: ['exclude', 'not_retrieved', 'include'],
      on: {ruledOn: ['d1', 'd2'], seen: null},
    });
  });

  it.each<[Outcome['decision'], string | null]>([
    ['exclude', 'Wrong outcome'],
    ['not_retrieved', null],
  ])('a new settling keeps what was agreed: %s', (decision, reason) => {
    const settled = read({
      status: 'decided',
      can_resolve: true,
      ruling_id: 'r1',
      outcome: {...outcome('arbitrated', decision), exclusion_reason: reason},
    });
    expect(recordMode(settled, config(MANAGER), PDF)).toMatchObject({
      is: 'settle',
      keep: decision,
      ...(reason === null ? {} : {reason}),
    });
  });

  it('offers no Maybe anywhere', () => {
    const reads = [
      read({status: 'awaiting_me'}),
      answered('exclude'),
      answered('include'),
      answered('not_retrieved'),
      read({status: 'conflict', my_decision: mine, can_resolve: true}),
    ];
    for (const each of reads) {
      for (const pdf of [PDF, NO_PDF]) {
        const mode = recordMode(each, ONE, pdf);
        expect(mode).toHaveProperty('offered');
        expect('offered' in mode && mode.offered).not.toContain('maybe');
      }
    }
  });

  const AGREED = 'Two people agreed, so this article is closed.';
  const OTHERS = 'Other reviewers screen this article.';

  it.each<[string, Partial<ScreeningAssignmentRead>, ScreeningConfigRead, string]>([
    ['two people agreed', {status: 'decided', my_decision: mine, outcome: outcome('consensus')}, TWO, AGREED],
    ['two other people agreed', {status: 'decided', outcome: outcome('consensus')}, TWO, AGREED],
    ["a colleague's turn", {status: 'awaiting_others'}, TWO, OTHERS],
    ['decided by a colleague', {status: 'decided', outcome: outcome('solo')}, ONE, OTHERS],
    [
      'two people at full text, my answer waits',
      {status: 'awaiting_others', my_decision: mine},
      {...TWO, full_text_decides: 'two_people'},
      'Two people decide, so only your last answer can be taken back.',
    ],
    ['one person, still held', {status: 'awaiting_others', my_decision: mine}, ONE, 'This answer can no longer be changed.'],
    ['a viewer', {status: 'awaiting_me'}, {...ONE, ...VIEWER}, 'Only reviewers can answer.'],
  ])('closed, and says why: %s', (_case, overrides, cfg, sentence) => {
    expect(recordMode(read(overrides), cfg, PDF)).toEqual({is: 'read_only', sentence});
  });
});

describe('recordStatus', () => {
  it.each<[Partial<ScreeningAssignmentRead>, string]>([
    [{status: 'awaiting_me'}, 'to_screen'],
    [{status: 'awaiting_others'}, 'in_review'],
    [{status: 'awaiting_others', my_decision: mine}, 'waiting'],
    [{status: 'conflict'}, 'conflict'],
    [{status: 'decided', outcome: outcome('solo', 'include')}, 'included'],
  ])('%o is %s', (overrides, status) => {
    expect(recordStatus(read(overrides))).toBe(status);
  });
});
