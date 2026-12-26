/** A fake of the two draft routes: what the state read answers now, and what a POST does. */
import {http, HttpResponse} from 'msw';

import type {ProtocolDraft, ProtocolDraftStart, ProtocolDraftState} from '@/services/protocolDraftService';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol/draft';

let drafts = 0;
/** A running draft of mine; every call has its own ids, so a dismissal never leaks into another test. */
export function aDraft(over: Partial<ProtocolDraft> = {}): ProtocolDraft {
  drafts += 1;
  return {
    id: `00000000-0000-4000-8000-${String(drafts).padStart(12, '0')}`,
    request_id: over.mine === false ? null : crypto.randomUUID(),
    status: 'running',
    source: 'idea',
    mine: true,
    author_name: 'Ana Souza',
    created_at: '2026-12-22T12:00:00Z',
    error_code: null,
    version: null,
    filled: [],
    skipped: [],
    input_text: null,
    kind: 'ask',
    reading: false,
    ask: null,
    replaces: false,
    kept_fields: [],
    ...over,
  };
}

/** What a caller who may try another question is offered. */
export const anAgain = (over: Partial<NonNullable<ProtocolDraftState['again']>> = {}): NonNullable<ProtocolDraftState['again']> => ({
  draft_id: '00000000-0000-4000-8000-0000000000bb',
  version: 3,
  idea: 'Do statins help?',
  ask: null,
  questions_until: null,
  ...over,
});

export const draftState = (over: Partial<ProtocolDraftState> = {}): ProtocolDraftState => ({
  asks: true,
  engine_problem: null,
  engine: {model: 'Claude Sonnet 5.6', daily_limit: 5},
  limit_until: null,
  draft: null,
  kept: null,
  again: null,
  ...over,
});

/** A draft as the previous API sends it. */
function previousDraft(draft: ProtocolDraft | null): ProtocolDraft | null {
  if (!draft) return null;
  const {kind: _kind, reading: _reading, ask: _ask, replaces: _replaces, kept_fields: _kept, ...rest} = draft;
  return rest;
}

/** The state of the previous API: no key of the questions. */
export function previousDraftState(over: Partial<ProtocolDraftState> = {}): ProtocolDraftState {
  const {asks: _asks, again: _again, ...state} = draftState(over);
  return {...state, draft: previousDraft(state.draft), kept: previousDraft(state.kept)};
}

export type PostAnswer = {status: number; code?: string; details?: Record<string, unknown>} | 'offline';

export function serveDraft(initial: Partial<ProtocolDraftState> = {}) {
  const fake = {
    state: draftState(initial),
    /** The bodies of the POSTs, in order. */
    posts: [] as ProtocolDraftStart[],
    reads: 0,
    /** The next reads fail. */
    failReads: false,
    /** Held: no read answers until it resolves. */
    hold: null as Promise<void> | null,
    /** What the next POST answers; by default 202 and a running draft of mine, one per request id. */
    post: null as PostAnswer | null,
    /** Runs when a POST arrives, before it is answered. */
    onPost: null as ((body: ProtocolDraftStart) => void) | null,
  };
  server.use(
    http.get(ROUTE, async () => {
      fake.reads += 1;
      if (fake.hold) await fake.hold;
      if (fake.failReads) return HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500});
      return HttpResponse.json({ok: true, data: fake.state});
    }),
    http.post(ROUTE, async ({request}) => {
      const body = (await request.json()) as ProtocolDraftStart;
      fake.posts.push(body);
      fake.onPost?.(body);
      if (fake.post === 'offline') return HttpResponse.error();
      if (fake.post) {
        const {status, code = 'REFUSED', details} = fake.post;
        return HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});
      }
      const known = [fake.state.draft, fake.state.kept].some((draft) => draft?.request_id === body.request_id);
      if (!known) {
        const made = aDraft({request_id: body.request_id, kind: body.kind ?? 'draft'});
        fake.state = {...fake.state, draft: fake.state.asks ? made : previousDraft(made), kept: null};
      }
      return HttpResponse.json({ok: true, data: fake.state}, {status: 202});
    }),
  );
  return fake;
}
