/** `useRunSession`: opening the form of an article, the same for extraction and quality assessment. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/api', () => ({
  apiClient: vi.fn(),
}));

import { apiClient } from '@/integrations/api';
import { ApiError } from '@/integrations/api/client';
import { useRunSession } from '@/hooks/runs/useRunSession';
import { runsKeys, type RunViewResponse } from '@/hooks/runs/types';

const apiClientMock = apiClient as unknown as ReturnType<typeof vi.fn>;

function createWrapper(): {
  wrapper: (props: { children: ReactNode }) => ReactElement;
  queryClient: QueryClient;
} {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { wrapper, queryClient };
}

const OPEN_RESPONSE = {
  run_id: 'run-1',
  kind: 'extraction',
  project_template_id: 'tpl-1',
  instances_by_entity_type: {
    'et-aaa': 'inst-aaa',
    'et-bbb': 'inst-bbb',
  },
  run_view: null,
};

/** Minimal RunViewResponse fixture that satisfies the TS type. */
const RUN_VIEW_FIXTURE: RunViewResponse = {
  run: {
    id: 'run-1',
    project_id: 'proj-1',
    article_id: 'art-1',
    template_id: 'tpl-1',
    kind: 'extraction',
    version_id: 'ver-1',
    stage: 'extract',
    status: 'active',
    hitl_config_snapshot: {},
    parameters: {},
    results: {},
    created_at: '2026-01-01T00:00:00Z',
  },
  proposals: [],
  decisions: [],
  consensus_decisions: [],
  published_states: [],
  entity_types: [],
  current_values: [],
  instances: [],
  review_question: null,
  review_question_revision: null,
  project_protocol_revision: null,
  review_question_drift: false,
};

beforeEach(() => {
  apiClientMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe.each(['extraction', 'quality_assessment'] as const)('useRunSession (%s)', (kind) => {
  it('POSTs to /api/v1/hitl/sessions with the kind and the project template', async () => {
    const { wrapper } = createWrapper();
    apiClientMock.mockResolvedValueOnce(OPEN_RESPONSE);

    const { result } = renderHook(
      () =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId: 'art-1',
          projectTemplateId: 'tpl-1',
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.session).not.toBeNull());

    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(apiClientMock).toHaveBeenCalledWith('/api/v1/hitl/sessions', {
      method: 'POST',
      body: {
        kind,
        project_id: 'proj-1',
        article_id: 'art-1',
        project_template_id: 'tpl-1',
      },
    });
    expect(result.current.session).toEqual({
      runId: 'run-1',
      projectTemplateId: 'tpl-1',
      instancesByEntityType: { 'et-aaa': 'inst-aaa', 'et-bbb': 'inst-bbb' },
    });
    expect(result.current.error).toBeNull();
  });

  it('does not call the API while inputs are missing', async () => {
    const { wrapper } = createWrapper();

    const { result } = renderHook(
      () =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId: undefined,
          projectTemplateId: 'tpl-1',
        }),
      { wrapper },
    );

    // Give the effect a tick to run
    await new Promise((r) => setTimeout(r, 0));
    expect(apiClientMock).not.toHaveBeenCalled();
    expect(result.current.session).toBeNull();
  });

  it('surfaces error message when the open call fails', async () => {
    const { wrapper } = createWrapper();
    apiClientMock.mockRejectedValueOnce(new Error('boom'));

    const { result } = renderHook(
      () =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId: 'art-1',
          projectTemplateId: 'tpl-1',
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.error).toBe('boom'));
    expect(result.current.session).toBeNull();
  });

  it.each(['RUN_NOT_STARTED', 'ARTICLE_REMOVED_DUPLICATE', 'ARTICLE_NOT_IN_PROJECT'])('%s: no form to show is no error, so none is logged', async (code) => {
    const { wrapper } = createWrapper();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    apiClientMock.mockRejectedValueOnce(new ApiError(code, 'From the server', 404));
    const { result } = renderHook(
      () => useRunSession({ kind, projectId: 'proj-1', articleId: 'art-1', projectTemplateId: 'tpl-1' }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.noForm).not.toBeNull());
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('refetch re-opens the session on demand', async () => {
    const { wrapper } = createWrapper();
    apiClientMock.mockResolvedValue(OPEN_RESPONSE);

    const { result } = renderHook(
      () =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId: 'art-1',
          projectTemplateId: 'tpl-1',
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.session).not.toBeNull());
    await result.current.refetch();
    expect(apiClientMock).toHaveBeenCalledTimes(2);
  });

  it('discards a stale in-flight response when the article changes mid-fetch (#23)', async () => {
    const { wrapper } = createWrapper();
    // Article A's open() will hang until we release it. Article B fires
    // straight away and resolves with its own response. Without the
    // generation guard, A's later-resolving response would overwrite
    // B's session and route subsequent autosave to A's run.
    let releaseA!: (v: typeof OPEN_RESPONSE) => void;
    apiClientMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseA = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ...OPEN_RESPONSE,
        run_id: 'run-B',
        project_template_id: 'tpl-B',
      });

    const { result, rerender } = renderHook(
      ({ articleId, projectTemplateId }) =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId,
          projectTemplateId,
        }),
      {
        wrapper,
        initialProps: { articleId: 'art-A', projectTemplateId: 'tpl-A' },
      },
    );

    // Switch to article B while A is still pending.
    rerender({ articleId: 'art-B', projectTemplateId: 'tpl-B' });

    // Now release A's response — it should be silently discarded.
    releaseA({
      ...OPEN_RESPONSE,
      run_id: 'run-A',
      project_template_id: 'tpl-A',
    });

    await waitFor(() => expect(result.current.session?.runId).toBe('run-B'));
    // Allow a microtask flush so A's stale handler has a chance to run.
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.session?.runId).toBe('run-B');
    expect(result.current.session?.projectTemplateId).toBe('tpl-B');
  });

  it('opened again, it replaces the run view read the first time', async () => {
    const { wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(runsKeys.detail('run-1'), { ...RUN_VIEW_FIXTURE, reviewer_count: 1 });
    apiClientMock.mockResolvedValueOnce({ ...OPEN_RESPONSE, run_view: RUN_VIEW_FIXTURE });
    const { result } = renderHook(
      () => useRunSession({ kind, projectId: 'proj-1', articleId: 'art-1', projectTemplateId: 'tpl-1' }), { wrapper });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    expect(queryClient.getQueryData(runsKeys.detail('run-1'))).toEqual(RUN_VIEW_FIXTURE);
  });

  it('opens a global template that the project has no copy of yet', async () => {
    apiClientMock.mockResolvedValueOnce(OPEN_RESPONSE);
    const { result } = renderHook(
      () => useRunSession({ kind, projectId: 'proj-1', articleId: 'art-1', globalTemplateId: 'glob' }), { wrapper: createWrapper().wrapper });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    expect(apiClientMock).toHaveBeenCalledWith('/api/v1/hitl/sessions', expect.objectContaining({
      body: { kind, project_id: 'proj-1', article_id: 'art-1', global_template_id: 'glob' } }));
  });

  it('drops the previous article\'s session the moment articleId changes', () => {
    // The article pagers navigate in place, so this hook survives the change.
    // Keeping the resolved session would leave `activeRunId` — and every read
    // keyed on it — addressing the PREVIOUS article's run until the new open()
    // commits, and on a FAILED open it never commits at all (the page then
    // rendered the previous article's form with the error swallowed). The
    // session must go null synchronously, before the new response lands.
    const { wrapper } = createWrapper();
    apiClientMock.mockResolvedValue(OPEN_RESPONSE);

    const { result, rerender } = renderHook(
      ({ articleId }: { articleId: string }) =>
        useRunSession({
          kind,
          projectId: 'proj-1',
          articleId,
          projectTemplateId: 'tpl-1',
        }),
      { wrapper, initialProps: { articleId: 'art-1' } },
    );

    return waitFor(() => expect(result.current.session).not.toBeNull()).then(() => {
      // Hold the next open() open so nothing can re-populate the session.
      apiClientMock.mockReturnValue(new Promise(() => {}));
      rerender({ articleId: 'art-2' });
      expect(result.current.session).toBeNull();
    });
  });

  it('tells an article nobody has started, and one removed as a duplicate, apart from a failed open', async () => {
    const open = () => renderHook(
      () => useRunSession({kind, projectId: 'proj-1', articleId: 'art-1', projectTemplateId: 'tpl-1'}),
      {wrapper: createWrapper().wrapper},
    );
    apiClientMock.mockRejectedValue(new ApiError('RUN_NOT_STARTED', 'Nobody has started.', 404));
    const reader = open();
    await waitFor(() => expect(reader.result.current.noForm).toBe('not-started'));
    reader.unmount();

    apiClientMock.mockRejectedValue(new ApiError('ARTICLE_REMOVED_DUPLICATE', 'Removed.', 409));
    const removed = open();
    await waitFor(() => expect(removed.result.current.noForm).toBe('removed'));
    removed.unmount();

    apiClientMock.mockRejectedValue(new ApiError('HTTP_ERROR', 'Gone', 404));
    const failed = open();
    await waitFor(() => expect(failed.result.current.error).toBe('Gone'));
    expect(failed.result.current.noForm).toBeNull();
  });
});
