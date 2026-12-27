/** What Look again offers on a record, and why it offers nothing: only from what the caller already sees. */
import {describe, expect, it} from 'vitest';

import {assignmentFor, config, MANAGER, row, VIEWER} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {recordMode, recordStatus} from '@/lib/screening/recordMode';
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

  it('changes my answer where I may, and keeps the one that stands', () => {
    const changeable = read({status: 'decided', my_decision: mine, can_change: true, outcome: outcome('solo')});
    expect(recordMode(changeable, ONE)).toEqual({is: 'change', keep: 'exclude'});
  });

  it('my own Maybe is answered again, not ruled on, also when I may rule', () => {
    const maybe = read({status: 'conflict', my_decision: answer('d1', 'maybe'), can_change: true, can_resolve: true});
    expect(recordMode(maybe, config({full_text_reviewer_count: null}))).toEqual({is: 'change', keep: 'maybe'});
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
  const FULL_TEXT = 'This record already has a full-text answer.';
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
