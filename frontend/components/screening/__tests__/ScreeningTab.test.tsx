/**
 * ScreeningTab — the sub-view router: the config read gates everything
 * (loading, error), then the managerOnly redirect and the first-run landing
 * on Settings, the "no records" and "not set up" states, and
 * the workspace once configured. Real English copy.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useSearchParams} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => {
  const toast = Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn()});
  return {toast};
});

vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));

import {toast} from 'sonner';

import {ScreeningTab} from '@/components/screening/ScreeningTab';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead as ConfigRead} from '@/services/screeningService';
import type {components} from '@/types/api/schema';
import {server} from '@/test/mocks/server';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

type Row = components['schemas']['ScreeningRecordRow'];

const CONFIG_URL = '*/api/v1/projects/:projectId/screening/config';
const POLICY_URL = '*/api/v1/projects/:projectId/screening/policy';
const RECORDS_URL = '*/api/v1/projects/:projectId/screening/records';
const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const GROUPS_URL = '*/api/v1/projects/:projectId/duplicates/groups';
// The status read (GET) and the request for a check (POST) share the path.
const CHECK_URL = '*/api/v1/projects/:projectId/duplicates/check';
const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';
const AI_RUN_URL = '*/api/v1/projects/:projectId/screening/ai-run';

function config(overrides: Partial<ConfigRead> = {}): ConfigRead {
  return {
    can_arbitrate: false,
    can_manage: false,
    can_review: true,
    enrolled: 0,
    exclusion_reasons: [],
    reviewer_capable: 2,
    reviewer_count: null,
    full_text_reviewer_count: null,
    full_text_enrolled: 0,
    ...overrides,
  };
}

const MANAGER = {can_manage: true, can_review: true, can_arbitrate: true};
const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false};

const ROW: Row = {
  article_id: 'art1',
  assignment_id: 'as1',
  phase: 'title_abstract',
  doi: null,
  first_author: null,
  has_pdf: false,
  held_as_duplicate: false,
  selected_elsewhere: false,
  ingestion_source: null,
  journal_title: null,
  my_decision: null,
  my_exclusion_reason: null,
  outcome: null,
  outcome_exclusion_reason: null,
  outcome_kind: null,
  ta_outcome: null,
  ta_outcome_kind: null,
  ta_reviewer_count: null,
  pmid: null,
  publication_year: null,
  queue_rank: 1,
  status: 'to_screen',
  title: 'Deep learning for sepsis',
};

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const checkRead = (over: Partial<DuplicateCheckRead> = {}): DuplicateCheckRead => ({
  status: 'done',
  finished_at: '2026-10-01T10:00:00Z',
  records: 2,
  outdated: false,
  ...over,
});

const checkStatus = (over: Partial<DuplicateCheckRead> = {}) => ok({check: checkRead(over), groups: 0, removed: 0});

function serveConfig(read: ConfigRead) {
  server.use(http.get(CONFIG_URL, () => ok(read)));
}

function serveRecords(rows: Row[] = [ROW]) {
  server.use(
    http.get(RECORDS_URL, () =>
      ok({exclusion_reasons: [], inclusion_criteria: [], phase: 'title_abstract', removed_duplicate_ids: [], reviewer_count: 2, rows}),
    ),
  );
}

function LocationProbe() {
  const location = useLocation();
  const [, setSearchParams] = useSearchParams();
  const switchTab = (value: string) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('screeningTab', value);
        return next;
      },
      {replace: true},
    );
  return (
    <>
      <output data-testid="location">{location.search}</output>
      <button type="button" onClick={() => switchTab('duplicates')}>
        probe: go to duplicates
      </button>
      <button type="button" onClick={() => switchTab('title_abstract')}>
        probe: title_abstract
      </button>
      <button type="button" onClick={() => switchTab('full_text')}>
        probe: full_text
      </button>
    </>
  );
}
const HeaderSlot = () => <div data-testid="header-actions">{useHeaderActions()}</div>;
const setupButton = () => within(screen.getByTestId('header-actions')).getByRole('button', {name: 'Setup'});
const params = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

let client: QueryClient;

function renderTab(path = '/projects/p1?tab=screening') {
  client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <SidebarProvider>
          <MemoryRouter initialEntries={[path]}>
            <HeaderActionsProvider>
              <HeaderSlot />
              <ScreeningTab projectId="p1" />
              <LocationProbe />
            </HeaderActionsProvider>
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  // A manager's tab reads the duplicate check whatever the sub-view.
  server.use(
    http.get(GROUPS_URL, () => ok({total: 0, offset: 0, groups: []})),
    http.get(CHECK_URL, () => checkStatus()),
  );
  // Settings reads who decides; nothing is stored, so it previews the defaults.
  server.use(
    http.get(POLICY_URL, () =>
      ok({title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true}),
    ),
    http.post(`${POLICY_URL}/preview`, () => {
      const nothing = {decided_stay: 0, reopen: 0, stop_waiting: 0};
      return ok({title_abstract: nothing, full_text: nothing, affected: 0, affected_titles: []});
    }),
  );
});

describe('ScreeningTab', () => {
  it('shows the loading state while the config loads', async () => {
    server.use(http.get(CONFIG_URL, () => new Promise<never>(() => {})));
    renderTab();
    const region = await screen.findByRole('region', {name: 'Loading screening…'});
    expect(region).toHaveAttribute('aria-busy', 'true');
  });

  it('never redirects while the config read is pending', async () => {
    let reads = 0;
    server.use(
      http.get(CONFIG_URL, () => {
        reads += 1;
        return new Promise<never>(() => {});
      }),
    );
    renderTab('/projects/p1?tab=screening&screeningTab=settings');
    await screen.findByRole('region', {name: 'Loading screening…'});
    await waitFor(() => expect(reads).toBe(1));
    expect(params().get('screeningTab')).toBe('settings');
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('redirects a member deep-linked to settings only after the config resolves', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    renderTab('/projects/p1?tab=screening&screeningTab=settings');
    await waitFor(() => expect(params().get('screeningTab')).toBe('title_abstract'));
    expect(params().get('tab')).toBe('screening');
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("never bounces a manager's settings deep link", async () => {
    serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1}));
    renderTab('/projects/p1?tab=screening&screeningTab=settings');
    expect(
      await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'}),
    ).toBeInTheDocument();
    expect(params().get('screeningTab')).toBe('settings');
  });

  it('redirects a member deep-linked to duplicates only after the config resolves', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    renderTab('/projects/p1?tab=screening&screeningTab=duplicates');
    await waitFor(() => expect(params().get('screeningTab')).toBe('title_abstract'));
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
  });

  it("never bounces a manager's duplicates deep link", async () => {
    serveConfig(config({...MANAGER, reviewer_count: null}));
    renderTab('/projects/p1?tab=screening&screeningTab=duplicates');
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
    expect(screen.queryByText('Screening is not set up')).toBeNull();
    expect(params().get('screeningTab')).toBe('duplicates');
  });

  it('renders the Duplicates sub-view for a manager', async () => {
    serveConfig(config({...MANAGER, reviewer_count: null}));
    renderTab('/projects/p1?tab=screening&screeningTab=duplicates');
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(screen.queryByText('Screening is not set up')).toBeNull();
  });

  it('renders the Calibration sub-view for a manager', async () => {
    serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 7}));
    server.use(
      http.get(AI_RUN_URL, () => ok({ai_visible: false, ai_visible_since: null, run: null})),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 0, keys: []})),
    );
    renderTab('/projects/p1?tab=screening&screeningTab=calibration');
    expect(await screen.findByText('No AI pre-screen has been run yet.')).toBeInTheDocument();
    expect(params().get('screeningTab')).toBe('calibration');
  });

  it('redirects a member deep-linked to calibration only after the config resolves', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    renderTab('/projects/p1?tab=screening&screeningTab=calibration');
    await waitFor(() => expect(params().get('screeningTab')).toBe('title_abstract'));
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
  });

  it('keeps the record a link names when it changes the view', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1, full_text_reviewer_count: 2, full_text_enrolled: 1}));
    serveRecords();
    renderTab('/projects/p1?tab=screening&screeningTab=title_abstract&article=art1&status=all');
    await screen.findByText('Deep learning for sepsis');

    await userEvent.setup().click(screen.getByRole('button', {name: 'probe: full_text'}));

    await waitFor(() => expect(params().get('screeningTab')).toBe('full_text'));
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
    expect(params().get('article')).toBe('art1');
    expect(params().get('status')).toBe('all');
  });

  it('Setup in the header opens the settings without the open record, and leaves them', async () => {
    serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1}));
    serveRecords();
    const user = userEvent.setup();
    renderTab('/projects/p1?tab=screening&screeningTab=title_abstract&article=art1&status=all');
    await screen.findByText('Deep learning for sepsis');
    expect(setupButton()).toHaveAttribute('aria-pressed', 'false');

    await user.click(setupButton());
    expect(await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('?tab=screening&screeningTab=settings');
    expect(setupButton()).toHaveAttribute('aria-pressed', 'true');

    await user.click(setupButton());
    await waitFor(() => expect(params().get('screeningTab')).toBe('title_abstract'));
  });

  it.each(['duplicates', 'full_text', 'calibration', 'second_look'])('Setup is in the header on %s', async (view) => {
    serveConfig(config({...MANAGER, reviewer_count: null}));
    renderTab(`/projects/p1?tab=screening&screeningTab=${view}`);
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
    expect(setupButton()).toBeInTheDocument();
  });

  it('lands a manager with no config on Settings', async () => {
    serveConfig(config({...MANAGER, reviewer_count: null}));
    renderTab();
    await waitFor(() => expect(params().get('screeningTab')).toBe('settings'));
    expect(
      await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'}),
    ).toBeInTheDocument();
  });

  it('shows "not set up" with Open Settings to a manager on Title/abstract', async () => {
    serveConfig(config({...MANAGER, reviewer_count: null, enrolled: 3}));
    const user = userEvent.setup();
    renderTab('/projects/p1?tab=screening&screeningTab=title_abstract');
    expect(await screen.findByText('Screening is not set up')).toBeInTheDocument();
    expect(params().get('screeningTab')).toBe('title_abstract');

    await user.click(screen.getByRole('button', {name: 'Open Settings'}));
    await waitFor(() => expect(params().get('screeningTab')).toBe('settings'));
    expect(
      await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'}),
    ).toBeInTheDocument();
  });

  it('shows the member "not set up" notice, with no import link once there are records', async () => {
    serveConfig(config({reviewer_count: null, enrolled: 3}));
    renderTab();
    expect(await screen.findByText('Screening is not set up yet')).toBeInTheDocument();
    expect(
      screen.getByText('A project manager chooses who decides on each record.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Open Settings'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'Import records'})).toBeNull();
    expect(params().get('screeningTab')).toBeNull();
  });

  it('shows the config error with retry', async () => {
    let calls = 0;
    server.use(
      http.get(CONFIG_URL, () => {
        calls += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
    );
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(calls).toBe(1);

    await user.click(screen.getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(calls).toBe(2));
  });

  it('never redirects or lands on Settings after the config read errors', async () => {
    server.use(http.get(CONFIG_URL, () => fail(500, 'INTERNAL_ERROR')));
    const member = renderTab('/projects/p1?tab=screening&screeningTab=settings');
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(params().get('screeningTab')).toBe('settings');
    member.unmount();

    renderTab();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(params().has('screeningTab')).toBe(false);
  });

  it.each([
    ['reviewer', {}],
    ['manager', MANAGER],
  ])('links a %s to Articles instead of "not set up" when there are no records', async (_who, roles) => {
    serveConfig(config({...roles, reviewer_count: null}));
    renderTab('/projects/p1?tab=screening&screeningTab=title_abstract');
    expect(await screen.findByRole('heading', {name: 'No records yet'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Import records'})).toHaveAttribute('href', '/projects/p1?tab=articles');
    expect(screen.queryByText(/Screening is not set up/)).toBeNull();
  });

  it('shows a viewer of a project with no records no link', async () => {
    serveConfig(config({...VIEWER, reviewer_count: null}));
    renderTab();
    expect(await screen.findByRole('heading', {name: 'No records yet'})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Import records'})).toBeNull();
  });

  it('renders the workspace once configured', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    renderTab();
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
    expect(screen.getByRole('tablist', {name: 'Status views'})).toBeInTheDocument();
  });

  it('ignores and strips ?assignment=', async () => {
    serveConfig(config({reviewer_count: 2, enrolled: 1}));
    serveRecords();
    let assignmentReads = 0;
    server.use(
      http.get(ASSIGNMENT_URL, () => {
        assignmentReads += 1;
        return ok({});
      }),
    );
    renderTab('/projects/p1?tab=screening&assignment=as1');
    expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
    await waitFor(() => expect(params().has('assignment')).toBe(false));
    expect(params().has('article')).toBe(false);
    expect(assignmentReads).toBe(0);
  });

  describe('the duplicate check', () => {
    function serveCheck(first: DuplicateCheckRead['status']) {
      const calls = {reads: 0, posts: 0, records: 0};
      const state = {status: first};
      server.use(
        http.get(CHECK_URL, () => {
          calls.reads += 1;
          return checkStatus({status: state.status, finished_at: state.status === 'done' ? '2026-10-02T10:00:00Z' : null});
        }),
        http.post(CHECK_URL, () => {
          calls.posts += 1;
          return HttpResponse.json({ok: true, data: checkRead({status: 'pending', finished_at: null})}, {status: 202});
        }),
        http.get(RECORDS_URL, () => {
          calls.records += 1;
          return ok({exclusion_reasons: [], inclusion_criteria: [], phase: 'title_abstract', removed_duplicate_ids: [], reviewer_count: 2, rows: [ROW]});
        }),
      );
      return {calls, state};
    }

    // A read still on its way would be counted by the next test's handler.
    afterEach(() =>
      waitFor(() => {
        expect(client.isMutating()).toBe(0);
        expect(client.isFetching()).toBe(0);
      }),
    );

    it("a manager's opening asks for the first check once, whatever the sub-view, and the queue follows it", async () => {
      serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1}));
      const {calls, state} = serveCheck('never');
      renderTab('/projects/p1?tab=screening&screeningTab=title_abstract');
      await waitFor(() => expect(calls.posts).toBe(1));
      // The worker was quicker than the refetch: the check already reads done.
      state.status = 'done';
      await waitFor(() => expect(calls.records).toBeGreaterThan(1));
      expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
      expect(calls.posts).toBe(1);
    });

    it('a member neither reads the duplicates nor asks for a check', async () => {
      serveConfig(config({reviewer_count: 2, enrolled: 1}));
      const {calls} = serveCheck('never');
      renderTab();
      expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(calls.reads).toBe(0);
      expect(calls.posts).toBe(0);
    });

    it('Retry on the Duplicates view asks again, and a refusal is said', async () => {
      serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1}));
      serveCheck('failed');
      let posts = 0;
      server.use(
        http.post(CHECK_URL, () => {
          posts += 1;
          return fail(500, 'INTERNAL_ERROR');
        }),
      );
      const user = userEvent.setup();
      renderTab('/projects/p1?tab=screening&screeningTab=duplicates');
      const retry = await screen.findByRole('button', {name: 'Retry'});
      expect(posts).toBe(0);
      await user.click(retry);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Something went wrong. Try again.'));
      expect(posts).toBe(1);
      // The line says it, and the one live region reads it.
      const said = await screen.findAllByText('The duplicate check did not finish.');
      expect(said.filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
      expect(said).toHaveLength(2);
    });
  });

  describe('full text', () => {
    function countRecordReads() {
      const reads = {count: 0};
      server.use(
        http.get(RECORDS_URL, () => {
          reads.count += 1;
          return ok({exclusion_reasons: [], inclusion_criteria: [], phase: 'full_text', reviewer_count: 2, rows: []});
        }),
      );
      return reads;
    }

    it('shows "Full-text screening is off" with Open Settings to a manager', async () => {
      serveConfig(config({...MANAGER, reviewer_count: 2, enrolled: 1, full_text_reviewer_count: null}));
      const reads = countRecordReads();
      const user = userEvent.setup();
      renderTab('/projects/p1?tab=screening&screeningTab=full_text');
      expect(await screen.findByRole('heading', {name: 'Full-text screening is off'})).toBeInTheDocument();
      expect(screen.getByText('Turn it on in Settings.')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: /to full text/})).toBeNull();
      expect(reads.count).toBe(0);

      await user.click(screen.getByRole('button', {name: 'Open Settings'}));
      await waitFor(() => expect(params().get('screeningTab')).toBe('settings'));
    });

    it('shows the member "Full-text screening is off" notice', async () => {
      serveConfig(config({reviewer_count: 2, enrolled: 1, full_text_reviewer_count: null}));
      const reads = countRecordReads();
      renderTab('/projects/p1?tab=screening&screeningTab=full_text');
      expect(await screen.findByRole('heading', {name: 'Full-text screening is off'})).toBeInTheDocument();
      expect(screen.getByText('A manager turns it on in Settings.')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: 'Open Settings'})).toBeNull();
      expect(screen.queryByRole('button', {name: /to full text/})).toBeNull();
      expect(reads.count).toBe(0);
    });

    it('renders the full-text workspace once full text is on', async () => {
      serveConfig(config({reviewer_count: 2, enrolled: 1, full_text_reviewer_count: 2, full_text_enrolled: 1}));
      let phase: string | null = null;
      server.use(
        http.get(RECORDS_URL, ({request}) => {
          phase = new URL(request.url).searchParams.get('phase');
          return ok({exclusion_reasons: [], inclusion_criteria: [], phase: 'full_text', reviewer_count: 2, rows: [ROW]});
        }),
      );
      renderTab('/projects/p1?tab=screening&screeningTab=full_text');
      expect(await screen.findByText('Deep learning for sepsis')).toBeInTheDocument();
      expect(phase).toBe('full_text');
      expect(screen.getByRole('tab', {name: /^Not retrieved/})).toBeInTheDocument();
    });

    it('shows a record a colleague kept while the tab was open, and counts it on the way back', async () => {
      const cfg = config({reviewer_count: 2, enrolled: 1, full_text_reviewer_count: 2, full_text_enrolled: 0});
      serveConfig(cfg);
      serveRecords();
      const user = userEvent.setup();
      renderTab('/projects/p1?tab=screening&screeningTab=title_abstract');
      await screen.findByText('Deep learning for sepsis');
      expect(screen.queryByRole('button', {name: /in full text/})).toBeNull();

      // The colleague's answer reaches the server only.
      serveConfig({...cfg, full_text_enrolled: 1});
      serveRecords([{...ROW, assignment_id: 'as2', phase: 'full_text', title: 'Kept by a colleague'}]);
      await user.click(screen.getByRole('button', {name: 'probe: full_text'}));
      expect(await screen.findByText('Kept by a colleague')).toBeInTheDocument();
      expect(screen.queryByRole('heading', {name: 'No records in full text yet'})).toBeNull();

      serveRecords();
      await user.click(screen.getByRole('button', {name: 'probe: title_abstract'}));
      expect(await screen.findByRole('button', {name: /1 in full text/})).toBeInTheDocument();
    });
  });
});
