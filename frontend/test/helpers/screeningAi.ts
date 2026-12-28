/** A server that holds the AI match of a project; a test may change what it holds between requests. */
import {http, HttpResponse} from 'msw';

import type {
  ScreeningAiLineRead,
  ScreeningAiOffer,
  ScreeningAiOfferRead,
  ScreeningAiProgressRead,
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
    refuseWrite: null as (() => Response) | null,
    /** Every request, in order. */
    asked: [] as string[],
    writes: [] as unknown[],
  };
  const write = async (name: string, request: Request) => {
    held.asked.push(name);
    held.writes.push(await request.json());
    return held.refuseWrite?.() ?? ok(held.progress);
  };
  server.use(
    http.get(AI, () => {
      held.asked.push('progress');
      return ok(held.progress);
    }),
    http.get(`${AI}/offer`, () => {
      held.asked.push('offer');
      return held.refuseOffer?.() ?? ok(held.offer);
    }),
    http.post(`${AI}/reading`, ({request}) => write('reading', request)),
    http.put(`${AI}/line`, ({request}) => write('line', request)),
  );
  return held;
}
