/** A save that failed: tried again, told once, and filed under its own article. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/api', () => ({
  apiClient: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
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
    expect(result.current).toMatchObject({ saveState: 'saved', unsaved: false, failing: false });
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

  it('a 403 because the person is a viewer now says so', async () => {
    apiClientMock.mockRejectedValue(new ApiError('HTTP_ERROR', 'Reviewer role required', 403));
    const hook = renderHook((p: QueueProps) => useQueue(p), {
      initialProps: { runId: 'run-1', stage: 'extract', values: typed } as QueueProps,
    });
    await act(async () => { await hook.result.current.saveNow().catch(() => undefined); });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('errors_saveViewerNow');
  });

  it('an answer in an entry that was removed is given up alone: the others are saved and nothing is owed', async () => {
    apiClientMock.mockImplementation(async (_url, init) => {
      if ((init?.body as { instance_id: string }).instance_id === 'gone') throw new ApiError('ENTRY_REMOVED', 'removed', 409);
      return DECISION_RESPONSE;
    });
    const { result } = renderHook((p: QueueProps) => useQueue(p), {
      initialProps: { runId: 'run-1', stage: 'extract', values: { 'gone_field-1': 'lost', 'inst-1_field-1': 'kept' } } as QueueProps,
    });
    await act(async () => { await result.current.saveNow(); });
    expect(result.current).toMatchObject({ saveState: 'saved', error: null, unsaved: false, hasUnsavedChanges: false });
    expect(result.current.lastSavedAt).not.toBeNull();
    apiClientMock.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(apiClientMock).not.toHaveBeenCalled();
  });

  it('an answer given up is not told as saved', async () => {
    apiClientMock.mockRejectedValue(new ApiError('ENTRY_REMOVED', 'removed', 409));
    const { result } = renderHook((p: QueueProps) => useQueue(p), {
      initialProps: { runId: 'run-1', stage: 'extract', values: typed } as QueueProps,
    });
    await act(async () => { await result.current.saveNow(); });
    expect(result.current).toMatchObject({ lastSavedAt: null, unsaved: false });
  });

  it('still counts as unsaved while the person types on', async () => {
    const { result, rerender } = await failed();
    rerender({ runId: 'run-1', stage: 'extract', values: { 'inst-1_field-1': 'hello!' } });
    expect(result.current).toMatchObject({ saveState: 'dirty', unsaved: true, failing: true });
    apiClientMock.mockReturnValue(new Promise(() => undefined));
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(result.current).toMatchObject({ saveState: 'saving', unsaved: true, failing: true });
  });

  it('is settled when the edit that failed is taken back', async () => {
    const { result, rerender } = await failed();
    rerender({ runId: 'run-1', stage: 'extract', values: {} });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(result.current).toMatchObject({ saveState: 'idle', unsaved: false });
  });

  it('is settled as soon as the person types on and takes all of it back', async () => {
    const { result, rerender } = await failed();
    rerender({ runId: 'run-1', stage: 'extract', values: { 'inst-1_field-1': 'hello!' } });
    rerender({ runId: 'run-1', stage: 'extract', values: {} });
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(result.current).toMatchObject({ saveState: 'idle', unsaved: false });
    expect(apiClientMock).not.toHaveBeenCalled();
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

  it('does not promise another try once the article is closed: the message that did goes', async () => {
    vi.mocked(toast.error).mockReturnValueOnce('promise');
    const { unmount } = await failed();
    expect(vi.mocked(toast.error).mock.calls).toEqual([['errors_autoSaveFailed']]);
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(vi.mocked(toast.error).mock.calls.slice(1)).toEqual([['saveFailedElsewhere']]);
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith('promise');
  });

  it('takes the promise back when the person leaves without saving, and sends nothing', async () => {
    vi.mocked(toast.error).mockReturnValueOnce('promise');
    vi.mocked(toast.dismiss).mockClear();
    const { result, unmount } = await failed();
    act(() => result.current.discard());
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith('promise');
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(apiClientMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
