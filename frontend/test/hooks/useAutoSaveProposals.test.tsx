/**
 * Tests for the ``useAutoSaveProposals`` queue (``useRunValues``' autosave).
 *
 * Coverage:
 *   - Diff-aware POSTs (only changed coords)
 *   - State machine transitions (idle → dirty → saving → saved | error)
 *   - Survivability: flush on unmount, ``pagehide`` triggers save, all
 *     POSTs carry ``keepalive: true``
 *   - Mutex on concurrent ``saveNow``
 *   - ``saveNow`` cancels the debounce timer
 *   - ``hasUnsavedChanges`` reflects the diff against last-saved
 *   - One shared write path (D8): every write is an ``edit`` decision on
 *     ``/runs/{id}/decisions`` for BOTH run kinds; autosave only writes in
 *     the ``extract`` stage
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/api', () => ({
  apiClient: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
}));

import { toast } from 'sonner';
import { apiClient } from '@/integrations/api';
import { useAutoSaveProposals } from '@/hooks/runs/useAutoSaveProposals';
import type { WriteProposalParams } from '@/services/extractionRunService';

const apiClientMock = apiClient as unknown as ReturnType<typeof vi.fn>;

/**
 * The queue's injected writer, as a plain ``edit`` decision POST: the queue is
 * under test here, not the guarded writer ``useRunValues`` supplies (its own
 * suite covers that one).
 */
const postEdit = async (p: WriteProposalParams): Promise<string | null> => {
  await apiClient(`/api/v1/runs/${p.runId}/decisions`, {
    method: 'POST',
    keepalive: true,
    body: {
      instance_id: p.instanceId,
      field_id: p.fieldId,
      decision: 'edit',
      value: p.absentReason ? { value: p.normalizedValue, absent_reason: p.absentReason } : { value: p.normalizedValue },
    },
  });
  return null;
};

/** The queue's props as these tests vary them; the writer is always ``postEdit``. */
type QueueProps = Omit<Parameters<typeof useAutoSaveProposals>[0], 'writeValue'>;
const useQueue = (props: QueueProps) => useAutoSaveProposals({ ...props, writeValue: postEdit });

const DECISION_RESPONSE = {
  id: 'd-1',
  run_id: 'run-1',
  instance_id: 'inst-1',
  field_id: 'field-1',
  decision: 'edit',
  proposal_record_id: null,
  value: { value: 'hello' },
  rationale: null,
  created_at: '2026-04-28T00:00:00Z',
};

beforeEach(() => {
  apiClientMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useAutoSaveProposals — basic write semantics', () => {
  it("writes an 'edit' decision per changed coord on saveNow()", async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'hello' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });

    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/runs/run-1/decisions',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        body: {
          instance_id: 'inst-1',
          field_id: 'field-1',
          decision: 'edit',
          value: { value: 'hello' },
        },
      }),
    );
    expect(result.current.lastSavedAt).not.toBeNull();
    expect(result.current.saveState).toBe('saved');
  });

  it('skips coords whose value did not change since the last save', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
        }),
      {
        initialProps: {
          values: { 'inst-1_field-1': 'a' } as Record<string, unknown>,
        },
      },
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    rerender({ values: { 'inst-1_field-1': 'a' } });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    rerender({ values: { 'inst-1_field-1': 'b' } });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(2);
  });

  // The reported PROBAST+AI failure, at the hook level: a reviewer clears a
  // domain judgment and then re-enters what it held on page load. The hydration
  // baseline still says "no_information", but the server holds the clear — so
  // the re-entry MUST be written. It used to be swallowed, leaving the computed
  // overall dashed however often the reviewer re-entered the judgment.
  it('writes a value re-entered after a clear, even though it equals the mount baseline', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);
    const marker = { value: null, absent_reason: 'no_information' };
    const baselineValues = { 'inst-1_field-1': marker } as Record<string, unknown>;

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
          baselineValues,
        }),
      { initialProps: { values: baselineValues } },
    );

    // Mount: hydrated value equals the baseline — nothing to write.
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(0);

    // The reviewer clears the judgment.
    rerender({ values: { 'inst-1_field-1': null } });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    // …then re-enters exactly what was there before.
    rerender({ values: { 'inst-1_field-1': marker } });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(2);
  });

  it('is a no-op when runId is missing', async () => {
    const { result } = renderHook(() =>
      useQueue({
        runId: null,
        stage: 'extract',
        values: { 'inst-1_field-1': 'hello' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).not.toHaveBeenCalled();
    expect(result.current.saveState).toBe('idle');
  });

  it('skips only undefined; null and empty-string are persisted as clears (#25)', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: {
          'inst-1_field-empty': '',
          'inst-1_field-null': null,
          'inst-1_field-undef': undefined,
          'inst-1_field-real': 'hello',
        },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(3);
    const fieldIds = apiClientMock.mock.calls.map(
      (c) => (c[1] as { body: { field_id: string } }).body.field_id,
    );
    expect(fieldIds).toEqual(
      expect.arrayContaining(['field-empty', 'field-null', 'field-real']),
    );
    expect(fieldIds).not.toContain('field-undef');
    const clearCall = apiClientMock.mock.calls.find(
      (c) => (c[1] as { body: { field_id: string } }).body.field_id === 'field-empty',
    );
    expect(
      (clearCall![1] as { body: { value: unknown } }).body.value,
    ).toEqual({ value: null });
  });

  it('saveNow is a no-op when enabled=false (#51)', async () => {
    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'hello' },
        enabled: false,
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).not.toHaveBeenCalled();
  });
});

describe('useAutoSaveProposals — what reaches the writer (D8)', () => {
  // The writer is injected (useRunValues' guarded decision writer; its suite
  // owns the request contract). The queue owns what it hands over: clears as
  // null, and nothing at all outside ``extract``.

  it("preserves null/empty as deliberate clears (decision='edit' with value=null)", async () => {
    apiClientMock.mockResolvedValue({ ok: true });

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': '' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });

    expect(apiClientMock).toHaveBeenCalledTimes(1);
    const [, opts] = apiClientMock.mock.calls[0];
    expect((opts as { body: { value: unknown } }).body.value).toEqual({
      value: null,
    });
  });

  it('does not write when stage is undefined (stage-based guard, D8)', async () => {
    // Pre-D8 a stage-less caller fell back to human /proposals writes (the
    // legacy QA flow). Both QA and extraction now pass the run stage; a
    // stage-less invocation writes nothing rather than something wrong.
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        values: { 'inst-1_field-1': 'hello' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });

    expect(apiClientMock).not.toHaveBeenCalled();
    expect(result.current.saveState).toBe('idle');
  });

});

describe('useAutoSaveProposals — non-writable stages are inert', () => {
  // Regression: opening a run parked at ``consensus`` (or ``finalized``)
  // fired a doomed POST on load, which the backend rejects (HTTP 400 "run
  // stage is consensus, not in ['extract']") and the UI surfaced as a
  // spurious "Error saving data automatically" toast. Only the editable
  // ``extract`` stage writes — /decisions for both kinds (D8).
  it.each(['consensus', 'finalized', 'pending'])(
    'does NOT POST and stays idle when stage=%s',
    async (stage) => {
      apiClientMock.mockResolvedValue(DECISION_RESPONSE);

      const { result } = renderHook(() =>
        useQueue({
          runId: 'run-1',
          stage,
          values: { 'inst-1_field-1': 'hello' },
        }),
      );

      await act(async () => {
        await result.current.saveNow();
      });

      expect(apiClientMock).not.toHaveBeenCalled();
      expect(result.current.saveState).toBe('idle');
    },
  );
});

describe('useAutoSaveProposals — mutex + error handling', () => {
  it('concurrent saveNow invocations do not double-write unchanged values', async () => {
    let release!: () => void;
    const block = new Promise<void>((resolve) => {
      release = resolve;
    });
    apiClientMock.mockImplementation(async () => {
      await block;
      return DECISION_RESPONSE;
    });

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'hello' },
      }),
    );

    await act(async () => {
      const first = result.current.saveNow();
      const second = result.current.saveNow();
      release();
      await Promise.all([first, second]);
    });

    expect(apiClientMock).toHaveBeenCalledTimes(1);
  });

  it('queues a trailing save when values change during an in-flight save', async () => {
    let releaseFirst!: () => void;
    const firstRequest = new Promise<typeof DECISION_RESPONSE>((resolve) => {
      releaseFirst = () => resolve(DECISION_RESPONSE);
    });
    apiClientMock
      .mockReturnValueOnce(firstRequest)
      .mockResolvedValueOnce(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
        }),
      {
        initialProps: {
          values: { 'inst-1_field-1': 'first' } as Record<string, unknown>,
        },
      },
    );

    let firstSave!: Promise<void>;
    await act(async () => {
      firstSave = result.current.saveNow();
      await Promise.resolve();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    rerender({ values: { 'inst-1_field-1': 'second' } });

    let trailingSave!: Promise<void>;
    await act(async () => {
      trailingSave = result.current.saveNow();
      await Promise.resolve();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseFirst();
      await Promise.all([firstSave, trailingSave]);
    });

    expect(apiClientMock).toHaveBeenCalledTimes(2);
    expect(apiClientMock).toHaveBeenLastCalledWith(
      '/api/v1/runs/run-1/decisions',
      expect.objectContaining({
        body: expect.objectContaining({
          value: { value: 'second' },
        }),
      }),
    );
  });

  it('surfaces partial failures and retries only the failed coord', async () => {
    apiClientMock
      .mockResolvedValueOnce(DECISION_RESPONSE)
      .mockRejectedValueOnce(new Error('network drop'))
      .mockResolvedValueOnce(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
        }),
      {
        initialProps: {
          values: {
            'inst-1_a': '1',
            'inst-1_b': '2',
            'inst-1_c': '3',
          } as Record<string, unknown>,
        },
      },
    );

    await act(async () => {
      // The failed coord makes saveNow reject so a caller can gate run-advance
      // on a successful flush; saveState still reflects the partial failure.
      await expect(result.current.saveNow()).rejects.toThrow();
    });

    expect(apiClientMock).toHaveBeenCalledTimes(3);
    expect(result.current.saveState).toBe('error');
    expect(result.current.error).not.toBeNull();

    apiClientMock.mockClear();
    apiClientMock.mockResolvedValueOnce(DECISION_RESPONSE);
    rerender({
      values: { 'inst-1_a': '1', 'inst-1_b': '2', 'inst-1_c': '3' },
    });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect((apiClientMock.mock.calls[0][1] as { body: { field_id: string } }).body.field_id)
      .toBe('b');
    expect(result.current.saveState).toBe('saved');
  });

  it('advances the save clock when SOME writes landed, so derived reads refresh', async () => {
    // `Promise.allSettled` commits the successful writes, so the server HAS
    // moved. The QA overall banner refreshes off `lastSavedAt`; leaving it
    // parked on a partial failure meant a domain judgment that reached the
    // server never showed up in the computed overall. The error surface is
    // unaffected — SaveStatusBadge returns on `saveState === 'error'` before
    // it ever reads the timestamp.
    apiClientMock
      .mockResolvedValueOnce(DECISION_RESPONSE)
      .mockRejectedValueOnce(new Error('network drop'));

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_a': '1', 'inst-1_b': '2' },
      }),
    );

    await act(async () => {
      await expect(result.current.saveNow()).rejects.toThrow();
    });

    expect(result.current.saveState).toBe('error');
    expect(result.current.lastSavedAt).not.toBeNull();
  });

  it('leaves the save clock alone when EVERY write failed', async () => {
    apiClientMock.mockRejectedValue(new Error('network drop'));

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_a': '1' },
      }),
    );

    await act(async () => {
      await expect(result.current.saveNow()).rejects.toThrow();
    });

    expect(result.current.lastSavedAt).toBeNull();
  });

  it('saveNow() rejects when a write fails so run-advance can be gated (#5)', async () => {
    // Regression: performSave used to swallow the rejection and resolve, so
    // saveNow always resolved and the onMarkReady / onOpenConsensus
    // `.catch(() => false)` guard was dead — a failed flush advanced the run
    // (EXTRACT → CONSENSUS) and the unsaved edit was lost. saveNow must reject.
    apiClientMock.mockRejectedValue(new Error('network drop'));

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'unsaved-edit' },
      }),
    );

    await act(async () => {
      // Mirror the caller's guard: `.then(() => true).catch(() => false)`.
      const gated = await result.current
        .saveNow()
        .then(() => true)
        .catch(() => false);
      expect(gated).toBe(false);
    });
    expect(result.current.saveState).toBe('error');
  });
});

describe('useAutoSaveProposals — state machine', () => {
  it('transitions idle → dirty → saving → saved through the debounce', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
          debounceMs: 20,
        }),
      {
        initialProps: { values: {} as Record<string, unknown> },
      },
    );
    expect(result.current.saveState).toBe('idle');

    rerender({ values: { 'inst-1_field-1': 'typed' } });
    expect(result.current.saveState).toBe('dirty');
    expect(result.current.hasUnsavedChanges).toBe(true);

    await waitFor(() => expect(result.current.saveState).toBe('saved'), {
      timeout: 1000,
    });
    expect(result.current.hasUnsavedChanges).toBe(false);
    expect(apiClientMock).toHaveBeenCalledTimes(1);
  });

  it('error → dirty cycle on the next keystroke', async () => {
    apiClientMock.mockRejectedValueOnce(new Error('boom'));

    const { result, rerender } = renderHook(
      ({ values }) =>
        useQueue({
          runId: 'run-1',
          stage: 'extract',
          values,
        }),
      {
        initialProps: {
          values: { 'inst-1_a': 'x' } as Record<string, unknown>,
        },
      },
    );

    await act(async () => {
      await expect(result.current.saveNow()).rejects.toThrow();
    });
    expect(result.current.saveState).toBe('error');

    apiClientMock.mockResolvedValueOnce(DECISION_RESPONSE);
    rerender({ values: { 'inst-1_a': 'y' } });
    expect(result.current.saveState).toBe('dirty');

    await act(async () => {
      await result.current.saveNow();
    });
    expect(result.current.saveState).toBe('saved');
  });
});

describe('useAutoSaveProposals — after a failed save', () => {
  const typed = { 'inst-1_field-1': 'hello' };
  const failed = async (props: Partial<QueueProps> = {}) => {
    apiClientMock.mockRejectedValue(new Error('down'));
    const hook = renderHook((p: QueueProps) => useQueue(p), {
      initialProps: { runId: 'run-1', stage: 'extract', values: typed, ...props } as QueueProps,
    });
    await act(async () => { await hook.result.current.saveNow().catch(() => undefined); });
    expect(hook.result.current).toMatchObject({ saveState: 'error', unsaved: true });
    apiClientMock.mockClear();
    return hook;
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tries again by itself, waiting longer each time, and is told once', async () => {
    const { result } = await failed();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);

    apiClientMock.mockResolvedValue(DECISION_RESPONSE);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(apiClientMock).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ saveState: 'saved', unsaved: false });
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(apiClientMock).toHaveBeenCalledTimes(2);
  });

  it('tries again at once when the browser is back online', async () => {
    const { result } = await failed();
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);
    await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.saveState).toBe('saved');
  });

  it('does not try again while the caller says it is no help', async () => {
    await failed({ retryFailed: false });
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(apiClientMock).not.toHaveBeenCalled();
  });

  it('still counts as unsaved while the person types on', async () => {
    const { result, rerender } = await failed();
    rerender({ runId: 'run-1', stage: 'extract', values: { 'inst-1_field-1': 'hello!' } });
    expect(result.current).toMatchObject({ saveState: 'dirty', unsaved: true });
  });

  it('is settled when the edit that failed is taken back', async () => {
    const { result, rerender } = await failed();
    rerender({ runId: 'run-1', stage: 'extract', values: {} });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(result.current).toMatchObject({ saveState: 'idle', unsaved: false });
  });

  it("is not the next article's failure: that one starts clean, and what was lost is said", async () => {
    const { result, rerender } = await failed();
    vi.mocked(toast.error).mockClear();
    rerender({ runId: 'run-2', stage: 'extract', values: {} });
    expect(result.current).toMatchObject({ saveState: 'idle', error: null, unsaved: false });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(apiClientMock).toHaveBeenCalledWith('/api/v1/runs/run-1/decisions', expect.anything());
    expect(toast.error).toHaveBeenCalledWith('saveFailedElsewhere');
    expect(result.current).toMatchObject({ saveState: 'idle', error: null, unsaved: false });
  });
});

describe('useAutoSaveProposals — lifecycle survivability', () => {
  it('flushes pending edits on unmount (the original bug)', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { unmount } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'mid-typing' },
        debounceMs: 5000,
      }),
    );

    // User leaves the page WAY before the 5s debounce would have fired.
    unmount();

    await waitFor(() => expect(apiClientMock).toHaveBeenCalledTimes(1));
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/runs/run-1/decisions',
      expect.objectContaining({ keepalive: true }),
    );
  });

  it('does not flush on unmount when there are no dirty changes', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result, unmount } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'persisted' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);
  });

  it('flushes the pending edit for the OLD run when runId swaps in place (article pager)', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { rerender } = renderHook(
      (props: QueueProps) =>
        useQueue(props),
      {
        initialProps: {
          runId: 'run-A',
          stage: 'extract',
          values: { 'inst-1_field-1': 'answered-on-A' } as Record<string, unknown>,
          debounceMs: 5000,
        },
      },
    );

    // In-place article navigation (#657/#671 pagers): same component, new
    // run — no unmount, so only a run-keyed flush can carry the pending
    // edit. The unmount-flush alone (the pre-fix behavior) drops it.
    rerender({
      runId: 'run-B',
      stage: 'extract',
      values: {},
      debounceMs: 5000,
    });

    await waitFor(() => expect(apiClientMock).toHaveBeenCalledTimes(1));
    // Exactly one write, addressed to the OLD run — never a stale POST
    // against run-B.
    expect(apiClientMock.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/v1/runs/run-A/decisions',
    ]);
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/runs/run-A/decisions',
      expect.objectContaining({ keepalive: true }),
    );
  });

  it('does not flush on a run swap when there are no dirty changes', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { rerender } = renderHook(
      (props: QueueProps) =>
        useQueue(props),
      {
        initialProps: {
          runId: 'run-A',
          stage: 'extract',
          values: { 'inst-1_field-1': 'persisted' } as Record<string, unknown>,
          baselineValues: { 'inst-1_field-1': 'persisted' } as Record<string, unknown>,
          debounceMs: 5000,
        },
      },
    );

    rerender({
      runId: 'run-B',
      stage: 'extract',
      values: {},
      baselineValues: {},
      debounceMs: 5000,
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(apiClientMock).toHaveBeenCalledTimes(0);
  });

  it('re-writes a value on the NEW run when the same coord was acknowledged on the old one', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      (props: QueueProps) =>
        useQueue(props),
      {
        initialProps: {
          runId: 'run-A',
          stage: 'extract',
          values: { 'inst-1_field-1': 'V1' } as Record<string, unknown>,
          baselineValues: {} as Record<string, unknown>,
          debounceMs: 5000,
        },
      },
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    // `POST /runs/{id}/reopen` forks a child run over the SAME
    // (project, article, template) coordinate, carrying the parent's
    // `instance_id` verbatim since `extraction_instances` has no `run_id`.
    // The page swaps `activeRunId` in place, so the coord key is unchanged
    // while it now addresses a different run. Consensus published the other
    // reviewer's value ('V2'), and the reviewer re-asserts theirs.
    rerender({
      runId: 'run-B',
      stage: 'extract',
      values: { 'inst-1_field-1': 'V1' } as Record<string, unknown>,
      baselineValues: { 'inst-1_field-1': 'V2' } as Record<string, unknown>,
      debounceMs: 5000,
    });

    await act(async () => {
      await result.current.saveNow();
    });

    // Carrying run-A's acknowledgment over drops this silently: no POST, no
    // error, badge clean, dissent lost.
    expect(apiClientMock.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/v1/runs/run-A/decisions',
      '/api/v1/runs/run-B/decisions',
    ]);
    // The re-asserted value went out, not the consensus baseline.
    expect(apiClientMock).toHaveBeenLastCalledWith(
      '/api/v1/runs/run-B/decisions',
      expect.objectContaining({
        body: expect.objectContaining({ value: { value: 'V1' } }),
      }),
    );
  });

  it('does not re-POST coords the OLD run already acknowledged when the run swaps', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    const { result, rerender } = renderHook(
      (props: QueueProps) =>
        useQueue(props),
      {
        initialProps: {
          runId: 'run-A',
          stage: 'extract',
          values: { 'inst-1_field-1': 'V1' } as Record<string, unknown>,
          debounceMs: 5000,
        },
      },
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);

    // Regression guard: the run-switch flush (#684) commits alongside the
    // cache swap, and must keep diffing against run-A's acknowledgments —
    // otherwise every coord edited on run-A looks dirty again and appends a
    // duplicate `edit` decision per run switch.
    rerender({
      runId: 'run-B',
      stage: 'extract',
      values: {},
      debounceMs: 5000,
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(result.current.saveState).not.toBe('error');
  });

  it('pagehide triggers an immediate flush', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'about-to-leave' },
        debounceMs: 5000,
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });

    await waitFor(() => expect(apiClientMock).toHaveBeenCalledTimes(1));
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/runs/run-1/decisions',
      expect.objectContaining({ keepalive: true }),
    );
  });

  it('visibilitychange to "hidden" triggers a flush', async () => {
    apiClientMock.mockResolvedValue(DECISION_RESPONSE);

    renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'tab-switched' },
        debounceMs: 5000,
      }),
    );

    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(apiClientMock).toHaveBeenCalledTimes(1));
  });
});

describe('useAutoSaveProposals — AI link fingerprint', () => {
  it('a link-only change on an unchanged value re-dirties the coord', async () => {
    apiClientMock.mockResolvedValue({});

    const baseProps: QueueProps = {
      runId: 'run-1',
      stage: 'extract',
      values: { 'inst-1_field-1': 'same' },
      baselineValues: { 'inst-1_field-1': 'same' },
    };
    const { result, rerender } = renderHook(
      (props: QueueProps) => useQueue(props),
      { initialProps: baseProps },
    );

    // Baseline-equal value, no link: nothing to save.
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).not.toHaveBeenCalled();

    // The link changes while the value stays byte-identical: the fingerprint
    // re-dirties the coord, so the writer records the selection (§IX).
    rerender({ ...baseProps, linkByKey: { 'inst-1_field-1': 'prop-9' } });
    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(apiClientMock).toHaveBeenCalledWith(
      '/api/v1/runs/run-1/decisions',
      expect.objectContaining({
        body: expect.objectContaining({ value: { value: 'same' } }),
      }),
    );
  });

  it('acknowledges the link the writer resolved with, so a link appearing after the write is not re-written', async () => {
    const writes: WriteProposalParams[] = [];
    const writer = async (p: WriteProposalParams) => { writes.push(p); return 'prop-9'; };
    const props: QueueProps = { runId: 'run-1', stage: 'extract', values: { 'inst-1_field-1': 'typed' } };
    const { result, rerender } = renderHook(
      (p: QueueProps) => useAutoSaveProposals({ ...p, writeValue: writer }),
      { initialProps: props },
    );
    await act(async () => { await result.current.saveNow(); });
    rerender({ ...props, linkByKey: { 'inst-1_field-1': 'prop-9' } });
    await act(async () => { await result.current.saveNow(); });
    expect(writes).toHaveLength(1);
    expect(writes[0].draft).toBe('typed');
    expect(result.current.hasUnsavedChanges).toBe(false);
  });

  it('mount with the persisted link (baselineLinkByKey) does not re-post', async () => {
    apiClientMock.mockResolvedValue({});

    const { result } = renderHook(() =>
      useQueue({
        runId: 'run-1',
        stage: 'extract',
        values: { 'inst-1_field-1': 'same' },
        baselineValues: { 'inst-1_field-1': 'same' },
        linkByKey: { 'inst-1_field-1': 'prop-9' },
        baselineLinkByKey: { 'inst-1_field-1': 'prop-9' },
      }),
    );

    await act(async () => {
      await result.current.saveNow();
    });
    expect(apiClientMock).not.toHaveBeenCalled();
  });
});
