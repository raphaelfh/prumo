/** The page of a phase with the real queue, and a server that answers with what `held` has now. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation, useSearchParams} from 'react-router';
import {vi} from 'vitest';

import {RecordsPage} from '@/components/screening/title/RecordsPage';
import {TooltipProvider} from '@/components/ui/tooltip';
import {ProjectProvider} from '@/contexts/ProjectContext';
import type {DuplicateCheckRequest} from '@/hooks/screening/useDuplicates';
import {screeningPlace} from '@/lib/screening/place';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {
  ScreeningConfigRead,
  ScreeningPhase,
  ScreeningRecordRow,
  ScreeningRecordsRead,
} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

export const RECORDS_URL = '*/api/v1/projects/:projectId/screening/records';
export const CONFIG_URL = '*/api/v1/projects/:projectId/screening/config';
export const POLICY_URL = '*/api/v1/projects/:projectId/screening/policy';
export const DECISIONS_URL = '*/api/v1/screening/assignments/:assignmentId/decisions';
export const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
export const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';

export const ok = (data: unknown) => HttpResponse.json({ok: true, data});
export const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

export function config(overrides: Partial<ScreeningConfigRead> = {}): ScreeningConfigRead {
  return {
    can_arbitrate: false,
    can_manage: false,
    can_review: true,
    enrolled: 3,
    exclusion_reasons: ['Animal study'],
    reviewer_capable: 2,
    reviewer_count: 1,
    title_abstract_decides: 'one_person',
    full_text_decides: 'one_person',
    full_text_reviewer_count: null,
    full_text_enrolled: 0,
    ai: {title_abstract: {match: false, shows: 'after', checking: false, accepted: false}},
    ...overrides,
  };
}
export const MANAGER = {can_manage: true, can_review: true, can_arbitrate: true};
export const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false};

let next = 0;
/** The records are numbered from 1 again. */
export const restartRows = () => {
  next = 0;
};
export function row(overrides: Partial<ScreeningRecordRow> = {}): ScreeningRecordRow {
  next += 1;
  return {
    article_id: `art${next}`,
    assignment_id: `as${next}`,
    phase: 'title_abstract',
    doi: null,
    first_author: 'Barros, Ana',
    has_pdf: false,
    held_as_duplicate: false,
    form_answers: false,
    selected_elsewhere: false,
    ingestion_source: 'pubmed',
    journal_title: null,
    my_decision: null,
    my_answered_at: null,
    my_exclusion_reason: null,
    outcome: null,
    outcome_exclusion_reason: null,
    outcome_kind: null,
    ta_outcome: null,
    ta_outcome_kind: null,
    ta_reviewer_count: null,
    pmid: null,
    publication_year: 2022,
    queue_rank: next,
    status: 'to_screen',
    title: `Record ${next}`,
    ...overrides,
  };
}
export const answered = (day: number, overrides: Partial<ScreeningRecordRow> = {}) =>
  row({
    status: 'included',
    my_decision: 'include',
    my_answered_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
    ...overrides,
  });

export function read(rows: ScreeningRecordRow[], overrides: Partial<ScreeningRecordsRead> = {}): ScreeningRecordsRead {
  return {
    phase: 'title_abstract',
    rows,
    inclusion_criteria: ['Adults'],
    exclusion_reasons: ['Animal study'],
    removed_duplicate_ids: [],
    reviewer_count: 1,
    undoable: null,
    ...overrides,
  };
}

/** What the server holds now; the handlers read it at each request. */
export let held: {title: ScreeningRecordsRead; config: ScreeningConfigRead; reads: number; full?: ScreeningRecordsRead};

export function serve(rows: ScreeningRecordRow[], cfg = config(), overrides: Partial<ScreeningRecordsRead> = {}) {
  held = {title: read(rows, overrides), config: cfg, reads: 0};
  server.use(
    http.get(CONFIG_URL, () => ok(held.config)),
    http.get(RECORDS_URL, ({request}) => {
      if (new URL(request.url).searchParams.get('phase') === 'full_text') return ok(held.full ?? read([], {phase: 'full_text'}));
      held.reads += 1;
      return ok(held.title);
    }),
  );
}

export const onSetup = vi.fn();
export const onAiMatch = vi.fn();
export const request: DuplicateCheckRequest = {
  requesting: false,
  requestFailed: false,
  request: vi.fn(),
  stopped: false,
  retry: vi.fn(),
};

function LocationProbe() {
  return <output data-testid="address">{useLocation().search}</output>;
}
export const address = () => screen.getByTestId('address').textContent;
export let client: QueryClient;

export interface PageOptions {
  phase?: ScreeningPhase;
  check?: DuplicateCheckRead;
  stopped?: boolean;
  /** Stands beside the page, with the same client. */
  beside?: ReactNode;
  at?: string;
  /** What the browser holds already. */
  cache?: QueryClient;
}
interface PageProps {
  phase: ScreeningPhase;
  check?: DuplicateCheckRead;
  stopped: boolean;
}
function Page({phase, check, stopped}: PageProps) {
  const [params] = useSearchParams();
  return (
    <RecordsPage
      phase={phase}
      projectId="p1"
      config={held.config}
      show={screeningPlace(params, {canManage: false}).show}
      check={check}
      request={{...request, stopped}}
      onSetup={onSetup}
      onAiMatch={onAiMatch}
    />
  );
}

export function renderPage({phase = 'title_abstract', check, stopped = false, beside, at = '', cache}: PageOptions = {}) {
  client = cache ?? new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=${phase}${at}`]}>
        <ProjectProvider>
          <Page phase={phase} check={check} stopped={stopped} />
          {beside}
          <LocationProbe />
        </ProjectProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {user, client, ...view};
}
export const heading = (name: string | RegExp) => screen.findByRole('heading', {level: 2, name});
