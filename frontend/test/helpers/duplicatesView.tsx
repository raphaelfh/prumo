/**
 * The Duplicates screen under test: its API, the page around it, and what a test reads and presses.
 * Each test file stops the answer clock, settles its requests, and mocks the session, the user and the members.
 */
import {render, screen, fireEvent} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation, type InitialEntry} from 'react-router';
import {afterEach, beforeEach, vi} from 'vitest';

import {SidePanelSlot} from '@/components/layout/SidePanel';
import {config, MANAGER} from '@/components/screening/__tests__/screening.fixtures';
import {DuplicatesView} from '@/components/screening/duplicates/DuplicatesView';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import type {DuplicateCheck} from '@/hooks/screening/useDuplicates';
import type {DuplicateAnswerCreate, DuplicateCheckRead, DuplicateGroupRead} from '@/services/duplicateGroupsService';
import {quiet} from '@/test/helpers/answerClock';
import {group, groupCopy} from '@/test/helpers/duplicateGroups';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

export const BASE = '*/api/v1/projects/:projectId/duplicates';
export const ok = (data: unknown) => HttpResponse.json({ok: true, data});
export const fail = (status: number, code: string, details?: unknown) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

export const PAIR = group('k1', [groupCopy('a1', {doi: '10.1/x', ingestion_source: 'RIS'})]);
const THROUGH = {article_id: 'b2', title: 'Title b2', removed: false};
export const THREE = group('k2', ['b2', groupCopy('c2', {title: 'Another title', direct: false, joined_through: THROUGH})]);
export const LAST = group('k3', ['a3']);

/** Serves the articles whose source a search names. */
export const serveSources = (sources: {source: string; label: string | null; article_ids: string[]}[] = []) =>
  server.use(http.get('*/api/v1/projects/:projectId/record-sources', () => ok({sources})));

type Sent = DuplicateAnswerCreate & {confirmed?: string[]};

export function serve(groups: DuplicateGroupRead[]) {
  const api = {
    groups,
    reads: 0,
    answers: [] as Sent[],
    undos: [] as string[][],
    /** What the next answers get, in order; past the end, the group leaves the list. */
    replies: [] as (() => Response | Promise<Response>)[],
  };
  serveSources();
  server.use(
    http.get(`${BASE}/groups`, ({request}) => {
      api.reads += 1;
      const article = new URL(request.url).searchParams.get('article');
      const at = article ? api.groups.findIndex((g) => g.copies.some((c) => c.article_id === article)) : 0;
      const offset = Math.max(at, 0);
      return ok({total: api.groups.length, offset, groups: api.groups.slice(offset)});
    }),
    http.post(`${BASE}/answers`, async ({request}) => {
      const body = (await request.json()) as Sent;
      api.answers.push(body);
      const reply = api.replies.shift();
      if (reply) return reply();
      api.groups = api.groups.filter((g) => g.version !== body.version);
      return ok({verdict_ids: ['v1'], removed: body.same.length, remaining: []});
    }),
    http.post(`${BASE}/undo`, async ({request}) => {
      api.undos.push(((await request.json()) as {verdict_ids: string[]}).verdict_ids);
      return ok({written: 1});
    }),
  );
  return api;
}

const DONE: DuplicateCheckRead = {status: 'done', finished_at: '2026-10-01T10:00:00Z', records: 8, outdated: false};
export function check(read: Partial<DuplicateCheckRead> | null = {}, over: Partial<DuplicateCheck> = {}): DuplicateCheck {
  return {
    status: read ? {check: {...DONE, ...read}, groups: 1, removed: 0} : undefined,
    requesting: false,
    requestFailed: false,
    stopped: false,
    request: vi.fn(),
    retry: vi.fn(),
    isFresh: true,
    ...over,
  };
}

const Toggle = () => <>{usePanelToggle()}</>;
const Address = () => <span data-testid="address">{useLocation().search}</span>;

export function show(checked = check(), path: InitialEntry = '/projects/p1') {
  const {wrapper: Query, queryClient} = createQueryWrapper();
  const tree = (now: DuplicateCheck): ReactNode => (
    <Query>
      <TooltipProvider>
        <SidebarProvider>
          <MemoryRouter initialEntries={[path]}>
            <HeaderActionsProvider>
              <div>
                <Toggle />
                <main>
                  <DuplicatesView projectId="p1" config={config({...MANAGER})} check={now} />
                </main>
                <SidePanelSlot />
              </div>
              <Address />
            </HeaderActionsProvider>
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </Query>
  );
  const view = render(tree(checked));
  return {queryClient, rerender: (now: DuplicateCheck) => view.rerender(tree(now))};
}

export const press = (key: string, init: object = {}) => fireEvent.keyDown(window, {key, ...init});
export const place = () => screen.findByRole('heading', {level: 2, name: /^Group/});
export const onGroup = (n: number, of: number) => screen.findByRole('heading', {level: 2, name: `Group ${n} of ${of}`});
export const button = (name: string | RegExp) => screen.getByRole('button', {name});
export const said = () => screen.getByRole('status').textContent;
export const tick = (n: number) => screen.getByRole('checkbox', {name: `Same as the kept one, copy ${n}`});
const matchMedia = window.matchMedia;
const COVER = '(max-width: 799px), (max-height: 500px) and (pointer: coarse)';
export const cover = () => {
  window.matchMedia = (query) => ({...matchMedia(query), matches: query === COVER}) as MediaQueryList;
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.matchMedia = matchMedia;
});

/** A screen at rest on its first group. */
export async function start(groups: DuplicateGroupRead[], path?: string) {
  const api = serve(groups);
  const view = show(check(), path);
  await place();
  quiet();
  return {api, ...view};
}
