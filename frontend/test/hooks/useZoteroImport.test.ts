import {beforeEach, describe, expect, it, vi} from 'vitest';
import {act, renderHook} from '@testing-library/react';
import {toast} from 'sonner';
import {useZoteroImport} from '@/hooks/useZoteroImport';
import {importZoteroCollection, listZoteroCollections} from '@/services/zoteroImportService';
import type {ImportOptions} from '@/types/zotero';

vi.mock('@/services/zoteroImportService', () => ({
    zoteroService: {cancelImport: vi.fn()},
    listZoteroCollections: vi.fn(),
    importZoteroCollection: vi.fn(),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn()}}));

async function importWith(truncatedAt?: number, success = true, searchNotSaved?: true) {
    vi.mocked(importZoteroCollection).mockResolvedValue({
        ok: true,
        data: {
            success,
            stats: {imported: 1000, updated: 0, skipped: 0, errors: 0},
            errors: [],
            duration: 1,
            truncatedAt,
            searchNotSaved,
        },
    });
    const {result} = renderHook(() => useZoteroImport());
    await act(() => result.current.startImport('p1', 'c1', {} as ImportOptions));
}

beforeEach(() => vi.clearAllMocks());

describe('useZoteroImport toast', () => {
    it('warns about a cut in place of announcing success', async () => {
        await importWith(1000);

        expect(toast.warning).toHaveBeenCalledWith(
            expect.stringContaining('Only the first 1,000 items were read.'),
        );
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('tells the cut of a run that also failed', async () => {
        await importWith(1000, false);

        expect(toast.warning).toHaveBeenCalledWith(
            expect.stringContaining('Only the first 1,000 items were read.'),
        );
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('announces success for a whole collection', async () => {
        await importWith();

        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(toast.warning).not.toHaveBeenCalled();
    });

    it.each([true, false])('warns until closed that the search was not saved, success %s', async (success) => {
        await importWith(undefined, success, true);

        expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
            'The search was not saved with this import. When it ends, import the same collection again to add it.',
            {duration: Infinity},
        );
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('tells the cut and the lost search apart', async () => {
        await importWith(1000, true, true);

        expect(toast.warning).toHaveBeenCalledTimes(2);
        expect(toast.success).not.toHaveBeenCalled();
    });
});

describe('useZoteroImport collections', () => {
    it('tells a list that could not be read from an empty one, and drops no toast', async () => {
        vi.mocked(listZoteroCollections).mockResolvedValueOnce({ok: false, error: new Error('Zotero API error: 403')} as never);
        const {result} = renderHook(() => useZoteroImport());
        expect(result.current.collectionsRead).toBe('reading');
        await act(() => result.current.listCollections());
        expect(result.current.collectionsRead).toBe('failed');
        expect(toast.error).not.toHaveBeenCalled();

        vi.mocked(listZoteroCollections).mockResolvedValueOnce({ok: true, data: []});
        await act(() => result.current.listCollections());
        expect(result.current.collectionsRead).toBe('done');
        expect(result.current.collections).toEqual([]);
    });
});
