/**
 * Regression coverage for useComparisonPermissions.
 *
 * Root-cause guard for the missing async-cancellation guard: the effect
 * fetched permissions and committed the result unconditionally, so a slow
 * stale response could overwrite a newer one. The reachable trigger is a
 * manager's Reveal (`onReveal` → setManagerReviewVisibility → refresh()):
 * if the mount fetch (still blind) resolves AFTER the refresh's fetch
 * (revealed), the screen reverts to blind mode despite the reveal. The hook
 * must commit only the most-recent fetch's result.
 */

import {useEffect} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {act, renderHook, waitFor} from '@testing-library/react';

vi.mock('@/services/projectSettingsService', () => ({
  loadComparisonPermissions: vi.fn(),
}));

import {useComparisonPermissions} from '@/hooks/shared/useComparisonPermissions';
import {loadComparisonPermissions} from '@/services/projectSettingsService';

type Result = Awaited<ReturnType<typeof loadComparisonPermissions>>;

function okResult(canSeeOthers: boolean): Result {
  return {
    ok: true,
    data: {
      userRole: 'manager',
      isBlindMode: !canSeeOthers,
      rules: {
        canSeeOthers,
        canResolveConflicts: true,
        canManageBlindMode: true,
        canExport: true,
        canEditTemplate: true,
      },
    },
  };
}

beforeEach(() => {
  vi.mocked(loadComparisonPermissions).mockReset();
});

describe('useComparisonPermissions', () => {
  it('drops a stale in-flight fetch that resolves after a newer one', async () => {
    let resolveP1: (r: Result) => void = () => {};
    let resolveP2: (r: Result) => void = () => {};
    const p1 = new Promise<Result>((r) => (resolveP1 = r));
    const p2 = new Promise<Result>((r) => (resolveP2 = r));

    // Keyed on projectId so interleaving of the two fetches doesn't matter:
    // p1 (old coordinate) is blind, p2 (new coordinate) is revealed.
    vi.mocked(loadComparisonPermissions).mockImplementation((projectId) =>
      projectId === 'p1' ? p1 : p2,
    );

    const {result, rerender} = renderHook(
      ({projectId}) => useComparisonPermissions(projectId, 'u1', 'extraction'),
      {initialProps: {projectId: 'p1'}},
    );

    // Change the coordinate while p1 is still in flight → starts the p2 fetch.
    await act(async () => {
      rerender({projectId: 'p2'});
    });

    // Resolve the NEWER fetch first, then the STALE one — out of order.
    await act(async () => {
      resolveP2(okResult(true)); // p2 → revealed
      await p2;
    });
    await act(async () => {
      resolveP1(okResult(false)); // p1 → blind (stale, resolves last)
      await p1;
    });

    await waitFor(() => expect(result.current.loading).toBe(false));

    // The stale p1 response must NOT clobber the fresh p2 permissions.
    expect(result.current.canSeeOthers).toBe(true);
    expect(result.current.isBlindMode).toBe(false);
  });

  describe('roleKnown', () => {
    const failed = {ok: false, error: new Error('offline')} as unknown as Result;
    /** Each read answers when the test says so. */
    function deferredReads() {
      const answers: Array<(r: Result) => void> = [];
      vi.mocked(loadComparisonPermissions).mockImplementation(
        () => new Promise<Result>((resolve) => answers.push(resolve)),
      );
      return {
        started: (n: number) => waitFor(() => expect(answers).toHaveLength(n)),
        answer: (r: Result) => act(async () => answers.at(-1)!(r)),
      };
    }
    const renderPermissions = () =>
      renderHook(({projectId}) => useComparisonPermissions(projectId, 'u1', 'extraction'), {
        initialProps: {projectId: 'p1'},
      });

    it('is false through the first load, true after it, and stays true during a refresh', async () => {
      const reads = deferredReads();
      const {result} = renderPermissions();
      await reads.started(1);
      expect(result.current.roleKnown).toBe(false);
      await reads.answer(okResult(false));
      expect(result.current.roleKnown).toBe(true);

      act(() => void result.current.refresh());
      await reads.started(2);
      expect(result.current.loading).toBe(true);
      expect(result.current).toMatchObject({roleKnown: true, userRole: 'manager'});
      await reads.answer(okResult(true));
      expect(result.current.roleKnown).toBe(true);
    });

    it('is false after a failed read, first or refresh', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const reads = deferredReads();
      const {result} = renderPermissions();
      await reads.started(1);
      await reads.answer(failed);
      expect(result.current).toMatchObject({roleKnown: false, userRole: 'reviewer', loading: false});

      act(() => void result.current.refresh());
      await reads.started(2);
      await reads.answer(okResult(false));
      expect(result.current.roleKnown).toBe(true);
      act(() => void result.current.refresh());
      await reads.started(3);
      await reads.answer(failed);
      expect(result.current.roleKnown).toBe(false);
    });

    it('is false from the render that changes the ids, with nothing kept of the old project', async () => {
      const reads = deferredReads();
      const seen: Array<[string, boolean, boolean]> = [];
      const {rerender} = renderHook(
        ({projectId}) => {
          const p = useComparisonPermissions(projectId, 'u1', 'extraction');
          useEffect(() => {
            seen.push([projectId, p.roleKnown, p.canResolveConflicts]);
          });
        },
        {initialProps: {projectId: 'p1'}},
      );
      await reads.started(1);
      await reads.answer(okResult(false));
      expect(seen.at(-1)).toEqual(['p1', true, true]);

      rerender({projectId: 'p2'});
      await reads.started(2);
      const onP2 = () => seen.filter(([id]) => id === 'p2');
      expect(onP2().length).toBeGreaterThan(0);
      expect(onP2().every(([, known, resolves]) => !known && !resolves)).toBe(true);
      await reads.answer(okResult(false));
      expect(seen.at(-1)).toEqual(['p2', true, true]);
    });

    it('ignores a refresh handed out for the old ids', async () => {
      const reads = deferredReads();
      const {result, rerender} = renderPermissions();
      await reads.started(1);
      await reads.answer(okResult(false));
      const oldRefresh = result.current.refresh;

      rerender({projectId: 'p2'});
      await reads.started(2);
      await act(() => oldRefresh());
      expect(loadComparisonPermissions).toHaveBeenCalledTimes(2);
      expect(loadComparisonPermissions).toHaveBeenLastCalledWith('p2', 'u1', 'extraction');
      await reads.answer(okResult(true));
      expect(result.current).toMatchObject({roleKnown: true, canSeeOthers: true});
    });
  });
});
