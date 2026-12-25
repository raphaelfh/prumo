import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {
  useImportRun,
  useImportRunTracker,
  useSearchImportTracker,
  useStartPubmedImport,
  useTrackedImportRunId,
} from '@/hooks/articles/usePubmedImport';
import {screeningKeys} from '@/lib/query-keys/screening';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {server} from '@/test/mocks/server';

const RUN_URL = '*/api/v1/projects/:projectId/imports/:syncRunId';

function runBody(status: string) {
  return {
    ok: true,
    data: {
      completed_at: null,
      error_code: null,
      failed: 0,
      fetch_failed: 0,
      not_found: 0,
      persisted: 1,
      skipped: 0,
      source: 'pubmed',
      started_at: '2026-10-23T00:00:00Z',
      status,
      sync_run_id: 's1',
      total_received: 1,
      unchanged: 0,
      updated: 0,
    },
  };
}

/** Serves each status in turn; the last repeats. */
function serveRuns(statuses: string[]) {
  let reads = 0;
  server.use(
    http.get(RUN_URL, () => {
      const status = statuses[Math.min(reads, statuses.length - 1)];
      reads += 1;
      return HttpResponse.json(runBody(status));
    }),
  );
}

/** Serves each answer in turn, a number as that error status; the last repeats. Returns the read count. */
function serveAnswers(answers: readonly (string | number)[]) {
  let reads = 0;
  server.use(
    http.get(RUN_URL, () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      if (typeof answer === 'string') return HttpResponse.json(runBody(answer));
      return HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'down'}}, {status: answer});
    }),
  );
  return () => reads;
}

function setup() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}}});
  client.setQueryData(screeningKeys.config('p1'), {stub: 'config'});
  client.setQueryData([...screeningKeys.project('p1'), 'probe'], {stub: 'probe'});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {client, invalidate, wrapper};
}

describe('useImportRunTracker', () => {
  beforeEach(() => {
    usePubmedImportRuns.setState({runs: {p1: {runId: 's1', settled: false}}});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes the screening family and reports once when the run completes', async () => {
    serveRuns(['running', 'completed']);
    const onFinished = vi.fn();
    const {client, wrapper} = setup();
    const {rerender} = renderHook(() => useImportRunTracker('p1', onFinished), {wrapper});

    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1), {timeout: 4000});
    expect(client.getQueryState(screeningKeys.config('p1'))?.isInvalidated).toBe(true);
    expect(client.getQueryState([...screeningKeys.project('p1'), 'probe'])?.isInvalidated).toBe(true);
    expect(usePubmedImportRuns.getState().runs.p1).toEqual({runId: 's1', settled: true});
    rerender();
    expect(onFinished).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('reports a failed run too: its partial import is kept', async () => {
    serveRuns(['failed']);
    const onFinished = vi.fn();
    const {client, wrapper} = setup();
    renderHook(() => useImportRunTracker('p1', onFinished), {wrapper});
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(client.getQueryState(screeningKeys.config('p1'))?.isInvalidated).toBe(true);
  });

  it('reports a run that completes after its reads failed past the retry', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const reads = serveAnswers(['running', 500, 500, 'completed']);
    const onFinished = vi.fn();
    const {wrapper} = setup();
    renderHook(() => useImportRunTracker('p1', onFinished), {wrapper});
    await vi.waitFor(() => expect(reads()).toBe(1));
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
  });

  it('does not report a settled run again after a remount', async () => {
    usePubmedImportRuns.setState({runs: {p1: {runId: 's1', settled: true}}});
    serveRuns(['completed']);
    const onFinished = vi.fn();
    const {wrapper} = setup();
    const {result} = renderHook(() => {
      useImportRunTracker('p1', onFinished);
      return useImportRun('p1', 's1');
    }, {wrapper});
    await waitFor(() => expect(result.current.data?.status).toBe('completed'));
    expect(onFinished).not.toHaveBeenCalled();
  });
});

describe('useSearchImportTracker', () => {
  beforeEach(() => {
    usePubmedImportRuns.setState({runs: {}, searchRuns: {}});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Each run answers what `statuses` holds for it now; 404 for a run it does not hold. */
  function serveById(statuses: Record<string, string>) {
    const reads: Record<string, number> = {};
    server.use(
      http.get(RUN_URL, ({params}) => {
        const id = String(params.syncRunId);
        reads[id] = (reads[id] ?? 0) + 1;
        const status = statuses[id];
        if (!status) {
          return HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'gone'}}, {status: 404});
        }
        return HttpResponse.json(runBody(status));
      }),
    );
    return reads;
  }

  const searchRuns = () => usePubmedImportRuns.getState().searchRuns.p1;
  const track = (runId: string) => act(() => usePubmedImportRuns.getState().trackSearch('p1', runId));
  const projectRefreshes = (invalidate: ReturnType<typeof setup>['invalidate']) =>
    invalidate.mock.calls.filter(
      ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(screeningKeys.project('p1')),
    ).length;

  function mount() {
    const onFinished = vi.fn();
    const {invalidate, wrapper} = setup();
    renderHook(() => useSearchImportTracker('p1', onFinished), {wrapper});
    return {onFinished, invalidate};
  }

  it('two search imports, the second ends first: both refresh the project', async () => {
    const statuses = {s1: 'running', s2: 'running'};
    const reads = serveById(statuses);
    const {onFinished, invalidate} = mount();
    track('s1');
    track('s2');
    track('s2');
    expect(searchRuns()).toEqual(['s1', 's2']);
    await waitFor(() => expect(reads.s2).toBe(1));

    statuses.s2 = 'completed';
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1), {timeout: 4000});
    expect(projectRefreshes(invalidate)).toBe(1);
    expect(searchRuns()).toEqual(['s1']);
    const polled = reads.s1;
    await waitFor(() => expect(reads.s1).toBeGreaterThan(polled), {timeout: 4000});
    expect(onFinished).toHaveBeenCalledTimes(1);

    statuses.s1 = 'completed';
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(2), {timeout: 4000});
    expect(projectRefreshes(invalidate)).toBe(2);
    expect(searchRuns()).toEqual([]);
  }, 20_000);

  it('a retried import is tracked like a run', async () => {
    serveById({s1: 'failed', s2: 'completed'});
    const {onFinished, invalidate} = mount();
    track('s1');
    await waitFor(() => expect(searchRuns()).toEqual([]));
    track('s2');
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(2));
    expect(projectRefreshes(invalidate)).toBe(2);
    expect(searchRuns()).toEqual([]);
  });

  it('a failed import refreshes too', async () => {
    serveById({s1: 'failed'});
    const {onFinished, invalidate} = mount();
    track('s1');
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(projectRefreshes(invalidate)).toBe(1);
  });

  it('a run that answers 404 leaves the set, refreshes the project and reports', async () => {
    serveById({});
    const {onFinished, invalidate} = mount();
    track('gone');
    await waitFor(() => expect(searchRuns()).toEqual([]));
    expect(projectRefreshes(invalidate)).toBe(1);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['after it was running', ['running', 500, 500, 'completed']],
    ['from its first read', [500, 500, 'completed']],
  ] as const)('keeps polling a run that fails past the retry %s, after a longer wait', async (_name, answers) => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const reads = serveAnswers(answers);
    const {onFinished, invalidate} = mount();
    track('s1');
    const failed = answers.length - 1;
    await vi.waitFor(() => expect(reads()).toBe(1));
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(reads()).toBe(failed));
    // Several live runs share the read limit: no read at the normal interval.
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads()).toBe(failed);
    expect(searchRuns()).toEqual(['s1']);

    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(searchRuns()).toEqual([]));
    expect(projectRefreshes(invalidate)).toBe(1);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("a search's import does not appear in the dialog", () => {
    const {wrapper} = setup();
    const {result} = renderHook(() => useTrackedImportRunId('p1'), {wrapper});
    track('s1');
    expect(result.current).toBeNull();
  });

  it('a dialog run and a search run refresh the project once each', async () => {
    serveById({d1: 'completed', s1: 'completed'});
    usePubmedImportRuns.setState({
      runs: {p1: {runId: 'd1', settled: false}},
      searchRuns: {p1: ['s1']},
    });
    const onFinished = vi.fn();
    const {invalidate, wrapper} = setup();
    renderHook(() => {
      useImportRunTracker('p1', onFinished);
      useSearchImportTracker('p1', onFinished);
    }, {wrapper});
    await waitFor(() => expect(searchRuns()).toEqual([]));
    await waitFor(() => expect(usePubmedImportRuns.getState().runs.p1.settled).toBe(true));
    expect(onFinished).toHaveBeenCalledTimes(2);
    expect(projectRefreshes(invalidate)).toBe(2);
  });
});

describe('useImportRun', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops polling a run that errors after it was running', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    let reads = 0;
    server.use(
      http.get(RUN_URL, () => {
        reads += 1;
        if (reads === 1) return HttpResponse.json(runBody('running'));
        return HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'gone'}}, {status: 404});
      }),
    );
    const {wrapper} = setup();
    renderHook(() => useImportRun('p1', 's1'), {wrapper});

    await vi.waitFor(() => expect(reads).toBe(1));
    // First poll: the run is gone (404). The query keeps its last `running` data.
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads).toBe(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(2);
  });

  it('does not fetch without a run id', async () => {
    const reads = vi.fn();
    server.use(
      http.get(RUN_URL, () => {
        reads();
        return HttpResponse.json(runBody('running'));
      }),
    );
    const {wrapper} = setup();
    const {result} = renderHook(() => useImportRun('p1', null), {wrapper});
    expect(result.current.fetchStatus).toBe('idle');
    expect(reads).not.toHaveBeenCalled();
  });
});

describe('useStartPubmedImport', () => {
  const search = {source: 'pubmed', searched_on: '2026-12-01'} as const;

  it.each([
    ['with a search', search, {pmids: ['1'], dry_run: false, search}],
    ['without one', null, {pmids: ['1'], dry_run: false}],
  ])('starts an import %s', async (_name, sent, expected) => {
    let body: unknown = null;
    server.use(
      http.post('*/api/v1/projects/:projectId/imports/pubmed', async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: {kind: 'started', status: 'pending', sync_run_id: 's2'}});
      }),
    );
    const {wrapper} = setup();
    const {result} = renderHook(() => useStartPubmedImport('p1'), {wrapper});
    await act(() => result.current.mutateAsync({pmids: ['1'], search: sent}));
    expect(body).toStrictEqual(expected);
  });
});
