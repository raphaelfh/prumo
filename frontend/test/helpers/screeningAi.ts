/** A server that holds the AI match of a project; a test may change what it holds between requests. */
import {http, HttpResponse} from 'msw';

import type {
  ScreeningAiCheckRead,
  ScreeningAiDecisionsRead,
  ScreeningAiDifferenceRead,
  ScreeningAiFindingsRead,
  ScreeningAiLineRead,
  ScreeningAiMissedRead,
  ScreeningAiOffer,
  ScreeningAiOfferRead,
  ScreeningAiOrderRead,
  ScreeningAiProgressRead,
  ScreeningAiResultRead,
} from '@/services/screeningAiService';
import {server} from '@/test/mocks/server';

const AI = '*/api/v1/projects/:projectId/screening/ai';

export const OFFER: ScreeningAiOffer = {
  model: 'Claude Haiku 4.5',
  key_owner: 'user',
  price_level: '$$',
  records: 1648,
  no_abstract: 16,
  record_limit: 2472,
  tokens_in: 3_000_000,
  tokens_out: 1_000_000,
  identity: 'i1',
};
export const LINE: ScreeningAiLineRead = {value: 45, by_hand: false, suggested: 45, kept: 58, kept_above: 56};

export const progress = (over: Partial<ScreeningAiProgressRead> = {}): ScreeningAiProgressRead => ({
  state: 'done',
  why: null,
  model: 'Claude Haiku 4.5',
  total: 1664,
  read: 1648,
  no_abstract: 16,
  failed: 0,
  last_read_at: '2026-12-01T10:00:00Z',
  line: LINE,
  ...over,
});

/** A random check: open, unless said otherwise. */
export const checkRead = (over: Partial<ScreeningAiCheckRead> = {}): ScreeningAiCheckRead => ({
  state: 'open',
  check_id: 'c1',
  number: 1,
  ended_how: null,
  answered: 0,
  kept: 0,
  left_the_review: 0,
  waits_for_others: false,
  result: null,
  waiting_for_me: [],
  next: [],
  can_start: null,
  why_not: null,
  pool: null,
  earlier: [],
  ...over,
});

/** What the AI decided alone: all of it done, unless said otherwise. */
export const decisionsRead = (over: Partial<ScreeningAiDecisionsRead> = {}): ScreeningAiDecisionsRead => ({
  to_go: 0,
  paused: false,
  stalled: false,
  excluded: 1204,
  kept: 131,
  left_to_people: 142,
  not_covered: 0,
  take_back: {returned: 1310, answered: 22, read_at_full_text: 3},
  ...over,
});
const NOTHING_DECIDED = decisionsRead({
  excluded: 0, kept: 0, left_to_people: 0, take_back: {returned: 0, answered: 0, read_at_full_text: 0},
});

/** What the AI found in a record of `openedRecord`, whose abstract is "Adults walked every day." */
export const FOUND: ScreeningAiFindingsRead = {
  state: 'shown',
  why_not_scored: null,
  outdated_by: null,
  match: 71,
  place: {percent: 88, read: 1648},
  sentence: 'It is about adults.',
  model: 'Claude Haiku 4.5',
  read_at: '2026-12-01T10:00:00Z',
  settle: null,
  findings: [
    {kind: 'inclusion', text: 'Adults', verdict: 'met', speaks_against: false, quotes: [
      {source: 'abstract', text: 'Adults walked', start: 0, end: 13},
    ]},
    {kind: 'inclusion', text: 'Randomised trial', verdict: 'unclear', speaks_against: false, quotes: []},
    {kind: 'exclusion', text: 'Animal study', verdict: 'not_mentioned', speaks_against: false, quotes: []},
  ],
};

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
export const refused = (code: string, details?: Record<string, unknown>) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status: 409});

export function serveAi(
  first: Partial<ScreeningAiProgressRead> = {},
  offer: Partial<ScreeningAiOfferRead> = {},
) {
  const held = {
    progress: progress(first),
    offer: {offer: OFFER, outdated: 0, not_read: 0, ...offer} as ScreeningAiOfferRead,
    /** What the next request for the offer, or the next write, meets. */
    refuseOffer: null as (() => Response) | null,
    refuseWrite: null as (() => Response | null) | null,
    /** By assignment id; a record without one is `hidden`. */
    results: {} as Record<string, Partial<ScreeningAiResultRead>>,
    findings: {} as Record<string, ScreeningAiFindingsRead>,
    differences: [] as ScreeningAiDifferenceRead[],
    /** By match, under AI first; null: the request fails. */
    order: {line: 45, above: [], below: [], not_scored: []} as ScreeningAiOrderRead | null,
    holdOrder: null as Promise<void> | null,
    /** What the AI found waits for it. */
    hold: null as Promise<void> | null,
    /** The random check as each read gives it, what a write makes of it, and the missed records. */
    check: checkRead({state: 'none', check_id: null, number: null}),
    /** What a write of the check waits for. */
    holdWrite: null as Promise<void> | null,
    afterWrite: {} as Partial<Record<'start' | 'finish' | 'give_up' | 'accept', ScreeningAiCheckRead>>,
    /** What the AI decided alone, and what a write of it makes of it. */
    decisions: NOTHING_DECIDED,
    afterDecisions: {} as Partial<Record<'continue' | 'take_back', ScreeningAiDecisionsRead>>,
    missed: [] as ScreeningAiMissedRead[],
    /** The next request for what the AI found fails. */
    fails: false as boolean | 'findings',
    /** The records whose result, or findings, were asked for, in order; with `!` by Show now. */
    askedResults: [] as string[],
    askedFindings: [] as string[],
    /** Every request, in order. */
    asked: [] as string[],
    writes: [] as unknown[],
  };
  const write = async (name: string, request: Request) => {
    held.asked.push(name);
    held.writes.push(await request.json());
    return held.refuseWrite?.() ?? ok(held.progress);
  };
  const found = async (what: 'results' | 'differences' | 'findings', answer: () => unknown) => {
    if (held.hold) await held.hold;
    if (held.fails !== true && held.fails !== what) return ok(answer());
    held.fails = false;
    return HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500});
  };
  server.use(
    http.post(`${AI}/results`, async ({request}) => {
      const {assignment_ids: ids} = (await request.json()) as {assignment_ids: string[]};
      held.askedResults.push(...ids);
      return found('results', () => ids.map((id) => ({assignment_id: id, state: 'hidden', ...held.results[id]})));
    }),
    http.post(`${AI}/order`, async () => {
      held.asked.push('order');
      if (held.holdOrder) await held.holdOrder;
      if (held.order) return ok(held.order);
      return HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500});
    }),
    http.post(`${AI}/differences`, () => {
      held.asked.push('differences');
      return found('differences', () => held.differences);
    }),
    http.post('*/api/v1/screening/assignments/:assignmentId/ai-findings', async ({params, request}) => {
      const {show_now: showNow} = (await request.json()) as {show_now: boolean};
      const id = params.assignmentId as string;
      held.askedFindings.push(showNow ? `${id}!` : id);
      return found('findings', () => held.findings[id] ?? {state: 'hidden', findings: []});
    }),
    http.get(AI, () => {
      held.asked.push('progress');
      return ok(held.progress);
    }),
    http.get(`${AI}/offer`, () => {
      held.asked.push('offer');
      return held.refuseOffer?.() ?? ok(held.offer);
    }),
    http.get(`${AI}/check`, () => {
      held.asked.push('check');
      return ok(held.check);
    }),
    http.post(`${AI}/check`, async ({request}) => {
      const body = (await request.json()) as {action: 'start' | 'finish' | 'give_up'};
      held.writes.push(body);
      if (held.holdWrite) await held.holdWrite;
      const no = held.refuseWrite?.();
      if (no) return no;
      held.check = held.afterWrite[body.action] ?? held.check;
      return ok(held.check);
    }),
    http.post(`${AI}/check/missed`, () => {
      held.asked.push('missed');
      return ok(held.missed);
    }),
    http.post(`${AI}/check/accept`, async ({request}) => {
      held.writes.push(await request.json());
      const no = held.refuseWrite?.();
      if (no) return no;
      held.check = held.afterWrite.accept ?? held.check;
      return ok(held.check);
    }),
    http.get(`${AI}/decisions`, () => {
      held.asked.push('decisions');
      return ok(held.decisions);
    }),
    http.post(`${AI}/decisions`, async ({request}) => {
      const body = (await request.json()) as {action: 'continue' | 'take_back'};
      held.writes.push(body);
      const no = held.refuseWrite?.();
      if (no) return no;
      held.decisions = held.afterDecisions[body.action] ?? held.decisions;
      return ok(held.decisions);
    }),
    http.post(`${AI}/reading`, ({request}) => write('reading', request)),
    http.put(`${AI}/line`, ({request}) => write('line', request)),
  );
  return held;
}
