/** Shared fixtures of the screening suites. */
import {HttpResponse} from 'msw';

import type {
  ScreeningAssignmentRead,
  ScreeningConfigRead,
  ScreeningPhase,
  ScreeningRecordRow,
  ScreeningRecordsRead,
} from '@/services/screeningService';

export const RECORDS_URL = '*/api/v1/projects/:projectId/screening/records';
export const DECIDE_URL = '*/api/v1/screening/assignments/:assignmentId/decisions';
export const ARBITRATE_URL = '*/api/v1/screening/assignments/:assignmentId/arbitration';

export const ok = (data: unknown) => HttpResponse.json({ok: true, data});
export const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

export function row(overrides: Partial<ScreeningRecordRow> = {}): ScreeningRecordRow {
  return {
    article_id: 'art1',
    assignment_id: 'a1',
    phase: 'title_abstract',
    doi: null,
    first_author: 'Smith J',
    has_pdf: false,
    held_as_duplicate: false,
    form_answers: false,
    selected_elsewhere: false,
    ingestion_source: 'pubmed',
    journal_title: 'Lancet',
    my_decision: null,
    my_exclusion_reason: null,
    outcome: null,
    outcome_exclusion_reason: null,
    outcome_kind: null,
    ta_outcome: null,
    ta_outcome_kind: null,
    ta_reviewer_count: null,
    pmid: null,
    publication_year: 2021,
    queue_rank: 1,
    status: 'to_screen',
    title: 'Alpha trial',
    ...overrides,
  };
}

/** What the title/abstract step left on a report. */
export const FT = {phase: 'full_text', ta_outcome: 'include', ta_outcome_kind: 'consensus', ta_reviewer_count: 2} as const;
export const REVIEWER = {can_manage: false, can_review: true, can_arbitrate: false};
export const MANAGER = {can_manage: true, can_review: true, can_arbitrate: true};
export const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false};

const decidesOf = (count: number | null) => (count === null ? null : count > 1 ? 'two_people' : 'one_person');

/** Who decides follows the counts, as on the server. */
export function config(overrides: Partial<ScreeningConfigRead> = {}): ScreeningConfigRead {
  const {reviewer_count: titleAbstract = 2, full_text_reviewer_count: fullText = null} = overrides;
  return {
    ...REVIEWER,
    enrolled: 3,
    exclusion_reasons: [],
    reviewer_capable: 2,
    reviewer_count: 2,
    full_text_reviewer_count: null,
    full_text_enrolled: 0,
    title_abstract_decides: decidesOf(titleAbstract),
    full_text_decides: decidesOf(fullText) ?? (titleAbstract === null ? null : 'none'),
    ai: {title_abstract: {match: false, shows: 'after', checking: false, accepted: false}},
    ...overrides,
  };
}

/** Full text on, with kept records in it. */
export function ftConfig(overrides: Partial<ScreeningConfigRead> = {}): ScreeningConfigRead {
  return config({full_text_reviewer_count: 2, full_text_enrolled: 4, ...overrides});
}

export function records(rows: ScreeningRecordRow[], phase: ScreeningPhase = 'title_abstract'): ScreeningRecordsRead {
  return {exclusion_reasons: [], inclusion_criteria: [], phase, removed_duplicate_ids: [], reviewer_count: 2, rows};
}

export function assignmentFor(r: ScreeningRecordRow): ScreeningAssignmentRead {
  return {
    id: r.assignment_id ?? 'none',
    project_id: 'p1',
    status: 'awaiting_me',
    can_answer: true,
    exclusion_reasons: [],
    article: {
      id: r.article_id,
      title: r.title,
      abstract: 'An abstract.',
      authors: ['Smith J'],
      doi: null,
      journal_title: 'Lancet',
      pmid: null,
      publication_year: 2021,
      mesh_terms: null,
      keywords: null,
      article_type: null,
      language: null,
    },
    my_decision: null,
    outcome: null,
    peer_decisions: [],
    can_change: false,
    can_resolve: false,
    copies_differ: false,
  };
}
