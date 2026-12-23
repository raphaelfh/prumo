/** A fake of the two draft routes: what the state read answers now, and what a POST does. */
import {http, HttpResponse} from 'msw';

import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol/draft';

let drafts = 0;
/** A running draft of mine; every call has its own id, so a dismissal never leaks into another test. */
export function aDraft(over: Partial<ProtocolDraft> = {}): ProtocolDraft {
  drafts += 1;
  return {
    id: `00000000-0000-4000-8000-${String(drafts).padStart(12, '0')}`,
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
    ...over,
  };
}

export const draftState = (over: Partial<ProtocolDraftState> = {}): ProtocolDraftState => ({
  engine_problem: null,
  draft: null,
  kept: null,
  ...over,
});

export type PostAnswer = {status: number; code?: string} | 'offline';

export function serveDraft(initial: Partial<ProtocolDraftState> = {}) {
  const fake = {
    state: draftState(initial),
    /** The bodies of the POSTs, in order. */
    posts: [] as {text: string}[],
    reads: 0,
    /** The next reads fail. */
    failReads: false,
    /** Held: no read answers until it resolves. */
    hold: null as Promise<void> | null,
    /** What the next POST answers; by default 202 and a running draft of mine. */
    post: null as PostAnswer | null,
    /** Runs when a POST arrives, before it is answered. */
    onPost: null as (() => void) | null,
  };
  server.use(
    http.get(ROUTE, async () => {
      fake.reads += 1;
      if (fake.hold) await fake.hold;
      if (fake.failReads) return HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500});
      return HttpResponse.json({ok: true, data: fake.state});
    }),
    http.post(ROUTE, async ({request}) => {
      fake.posts.push((await request.json()) as {text: string});
      fake.onPost?.();
      if (fake.post === 'offline') return HttpResponse.error();
      if (fake.post) {
        const {status, code = 'REFUSED'} = fake.post;
        return HttpResponse.json({ok: false, error: {code, message: code}}, {status});
      }
      fake.state = {...fake.state, draft: aDraft(), kept: null};
      return HttpResponse.json({ok: true, data: fake.state}, {status: 202});
    }),
  );
  return fake;
}
