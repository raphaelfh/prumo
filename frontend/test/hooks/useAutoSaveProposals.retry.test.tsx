/** A save that failed: tried again, told once, and filed under its own article. */
import { act, renderHook } from '@testing-library/react';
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
import { ApiError } from '@/integrations/api/client';
import { DECISION_RESPONSE, useQueue, type QueueProps } from '../helpers/autoSaveQueue';

const apiClientMock = vi.mocked(apiClient);

beforeEach(() => {
  apiClientMock.mockReset();
  vi.mocked(toast.error).mockClear();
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

  it.each([403, 404])('a %s is final: it is never tried again, and nobody is told that it is', async (status) => {
    apiClientMock.mockRejectedValue(new ApiError('REFUSED', 'no', status));
    const hook = renderHook((p: QueueProps) => useQueue(p), {
      initialProps: { runId: 'run-1', stage: 'extract', values: typed } as QueueProps,
    });
    await act(async () => { await hook.result.current.saveNow().catch(() => undefined); });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('errors_saveNoLongerPossible');
    expect(hook.result.current).toMatchObject({ saveState: 'error', unsaved: true });
    apiClientMock.mockClear();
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
