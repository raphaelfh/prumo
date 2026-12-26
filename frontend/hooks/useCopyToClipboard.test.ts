import {act, renderHook, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {t} from '@/lib/copy';

import {useCopyToClipboard} from './useCopyToClipboard';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({toast: {error: toastError}}));

// jsdom does not provide navigator.clipboard (only @testing-library/user-event
// installs a stub). renderHook tests don't use user-event, so define it here.
function mockWriteText(impl: () => Promise<void>): ReturnType<typeof vi.fn> {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', {
    value: {writeText},
    configurable: true,
    writable: true,
  });
  return writeText;
}

afterEach(() => {
  toastError.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useCopyToClipboard', () => {
  it('starts not copied', () => {
    const {result} = renderHook(() => useCopyToClipboard());
    expect(result.current.copied).toBe(false);
  });

  it('writes the text and flips copied=true on success', async () => {
    const writeText = mockWriteText(() => Promise.resolve());
    const {result} = renderHook(() => useCopyToClipboard());

    await act(async () => {
      await result.current.copy('hello');
    });

    expect(writeText).toHaveBeenCalledWith('hello');
    await waitFor(() => expect(result.current.copied).toBe(true));
  });

  it('does NOT flip copied when the clipboard write rejects', async () => {
    const writeText = mockWriteText(() => Promise.reject(new Error('denied')));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const {result} = renderHook(() => useCopyToClipboard());

    await act(async () => {
      result.current.copy('hello');
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledOnce();
    expect(result.current.copied).toBe(false);
    expect(errSpy).toHaveBeenCalled();
  });

  it('reports failure to the user (toast) and resolves false when the write rejects', async () => {
    mockWriteText(() => Promise.reject(new Error('denied')));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const {result} = renderHook(() => useCopyToClipboard());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.copy('hello');
    });

    expect(ok).toBe(false);
    expect(toastError).toHaveBeenCalledWith(t('common', 'copyFailed'));
    expect(result.current.copied).toBe(false);
  });

  it('reports failure when the Clipboard API is unavailable (insecure context)', async () => {
    Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true, writable: true});
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const {result} = renderHook(() => useCopyToClipboard());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.copy('hello');
    });

    expect(ok).toBe(false);
    expect(toastError).toHaveBeenCalledWith(t('common', 'copyFailed'));
  });

  it('resolves true and shows no toast on success', async () => {
    mockWriteText(() => Promise.resolve());
    const {result} = renderHook(() => useCopyToClipboard());

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.copy('hello');
    });

    expect(ok).toBe(true);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('reverts copied to false after resetMs', async () => {
    vi.useFakeTimers();
    mockWriteText(() => Promise.resolve());
    const {result} = renderHook(() => useCopyToClipboard(1000));

    await act(async () => {
      result.current.copy('hello');
      await Promise.resolve();
    });
    expect(result.current.copied).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.copied).toBe(false);
  });

  it('counts resetMs from the last copy', async () => {
    vi.useFakeTimers();
    mockWriteText(() => Promise.resolve());
    const {result} = renderHook(() => useCopyToClipboard(1000));

    await act(async () => {
      await result.current.copy('first');
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    await act(async () => {
      await result.current.copy('second');
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(result.current.copied).toBe(true);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(result.current.copied).toBe(false);
  });

  it('leaves no timer behind when it unmounts, also when the write ends later', async () => {
    vi.useFakeTimers();
    mockWriteText(() => Promise.resolve());
    const shown = renderHook(() => useCopyToClipboard(1000));
    await act(async () => {
      await shown.result.current.copy('hello');
    });
    expect(vi.getTimerCount()).toBe(1);
    shown.unmount();
    expect(vi.getTimerCount()).toBe(0);

    let written: () => void = () => undefined;
    mockWriteText(() => new Promise<void>((resolve) => (written = resolve)));
    const left = renderHook(() => useCopyToClipboard(1000));
    const copying = left.result.current.copy('hello');
    left.unmount();
    written();
    await copying;
    expect(vi.getTimerCount()).toBe(0);
  });
});
