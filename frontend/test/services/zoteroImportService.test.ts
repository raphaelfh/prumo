import {describe, expect, it, vi} from 'vitest';

// zoteroImportService.ts imports the Supabase client at module load, which
// calls createClient() and throws "supabaseUrl is required" without env vars.
// Stub the module so importing the service is side-effect free in tests.
vi.mock('@/integrations/supabase/client', () => {
    const mock = {from: vi.fn(), auth: {getUser: vi.fn()}};
    return {supabase: mock};
});

import {supabase} from '@/integrations/supabase/client';
import {disconnectZotero, loadZoteroIntegration, ZoteroImportService} from '@/services/zoteroImportService';
import {t} from '@/lib/copy';
import type {ImportOptions, ImportProgress, ZoteroSyncStatus} from '@/types/zotero';

async function runImport(
    end: Partial<ZoteroSyncStatus>,
    itemResults = async (): Promise<unknown> => ({items: []}),
    started: {searchRunId?: string | null} = {},
    search?: ImportOptions['search'],
) {
    const service = new ZoteroImportService();
    vi.spyOn(service as unknown as {
        callZoteroApi: (action: string) => Promise<unknown>
    }, 'callZoteroApi').mockImplementation(async (action) => {
        if (action === 'sync-collection') return {syncRunId: 'run-1', ...started};
        if (action === 'sync-item-result') return itemResults();
        return {
            syncRunId: 'run-1',
            counts: {
                totalReceived: 100, persisted: 100, updated: 0, skipped: 0,
                failed: 0, removedAtSource: 0, reactivated: 0,
            },
            ...end,
        };
    });
    const progress: ImportProgress[] = [];
    const result = await service.importFromCollection('project-1', 'collection-1', {
        downloadPdfs: false,
        onlyPdfs: false,
        updateExisting: true,
        importTags: true,
        conflictResolution: 'update',
        search,
    }, (p) => progress.push(p));
    return {result, progress, last: progress.at(-1)};
}

describe('ZoteroImportService importFromCollection', () => {
    it('passes the cut on with the result', async () => {
        const {result, last} = await runImport({status: 'completed', truncatedAt: 1000});

        expect(last?.truncatedAt).toBe(1000);
        expect(result.truncatedAt).toBe(1000);
        expect(result.success).toBe(true);
    });

    it.each([
        ['ZOTERO_PAGE_FAILED', 'zoteroPageFailed'],
        ['IMPORT_TIME_LIMIT', 'zoteroTimeLimit'],
    ] as const)('names why a run ended early: %s', async (errorCode, copyKey) => {
        const {result, last} = await runImport({status: 'failed', errorCode});

        expect(last?.phase).toBe('error');
        expect(last?.message).toBe(t('extraction', copyKey));
        expect(last?.message).not.toBe('');
        expect(result.success).toBe(false);
        expect(result.stats.imported).toBe(100);
    });

    it('keeps the cut of a run with failed items', async () => {
        const {result, last} = await runImport({status: 'failed', truncatedAt: 1000});

        expect(last?.message).toBe(t('extraction', 'zoteroProgressError'));
        expect(last?.truncatedAt).toBe(1000);
        expect(result.truncatedAt).toBe(1000);
    });
});

describe('ZoteroImportService and the last try of the worker', () => {
    it('ends the wait of a run that failed on every try, with a message', async () => {
        const {result, last} = await runImport({status: 'failed', errorCode: 'IMPORT_STALE'});

        expect(last).toMatchObject({phase: 'error', message: 'The import stopped answering'});
        expect(result.success).toBe(false);
    });

    it('keeps a message for a code it does not know', async () => {
        const {last} = await runImport({status: 'failed', errorCode: 'LATER' as ZoteroSyncStatus['errorCode']});

        expect(last?.message).toBe(t('extraction', 'zoteroProgressError'));
    });
});

describe('ZoteroImportService and the search it sent', () => {
    const search = {source: 'embase', searched_on: '2026-12-01'} as const;

    it.each([
        ['the answer names it', {searchRunId: 'search-1'}, search, undefined],
        ['an older API leaves it out', {}, search, true],
        ['the answer has none', {searchRunId: null}, search, true],
        ['none was sent', {searchRunId: null}, undefined, undefined],
    ])('%s', async (_name, answer, sent, notSaved) => {
        const {result, progress} = await runImport({status: 'completed'}, undefined, answer, sent);

        expect(result.searchNotSaved).toBe(notSaved);
        expect(progress.map((p) => p.searchNotSaved)).toEqual(progress.map(() => notSaved));
        expect(progress).not.toHaveLength(0);
    });

    it('still says it when a later call fails', async () => {
        const {result, last} = await runImport({status: 'failed'}, async () => {
            throw new Error('network down');
        }, {}, search);

        expect(last).toMatchObject({phase: 'error', searchNotSaved: true});
        expect(result.searchNotSaved).toBe(true);
    });
});

describe('ZoteroImportService when a later call fails', () => {
    it('keeps the cut it had already read', async () => {
        const {result, last} = await runImport({status: 'failed', truncatedAt: 1000}, async () => {
            throw new Error('network down');
        });

        expect(last).toMatchObject({phase: 'error', message: 'network down', truncatedAt: 1000});
        expect(result).toMatchObject({success: false, truncatedAt: 1000});
    });
});

describe('ZoteroImportService sync methods', () => {
    it('calls sync-collection through helper', async () => {
        const service = new ZoteroImportService();
        const spy = vi
            .spyOn(service as unknown as {
                callZoteroApi: (action: string, payload?: Record<string, unknown>) => Promise<unknown>
            }, 'callZoteroApi')
            .mockResolvedValue({syncRunId: 'run-1', status: 'pending', message: 'ok'});

        const result = await service.startSync('project-1', 'collection-1', {
            downloadPdfs: true,
            onlyPdfs: true,
            updateExisting: true,
            importTags: true,
            conflictResolution: 'update',
        });
        expect(spy).toHaveBeenCalledWith(
            'sync-collection',
            expect.objectContaining({projectId: 'project-1', collectionKey: 'collection-1'})
        );
        expect(result.syncRunId).toBe('run-1');
    });

    it('calls sync-status through helper', async () => {
        const service = new ZoteroImportService();
        const spy = vi
            .spyOn(service as unknown as {
                callZoteroApi: (action: string, payload?: Record<string, unknown>) => Promise<unknown>
            }, 'callZoteroApi')
            .mockResolvedValue({
                syncRunId: 'run-1',
                status: 'running',
                counts: {
                    totalReceived: 10,
                    persisted: 1,
                    updated: 0,
                    skipped: 0,
                    failed: 0,
                    removedAtSource: 0,
                    reactivated: 0,
                },
            });

        const result = await service.getSyncStatus('run-1');
        expect(spy).toHaveBeenCalledWith('sync-status', {syncRunId: 'run-1'});
        expect(result.status).toBe('running');
    });
});

describe('ZoteroImportService startSync and the search', () => {
    const options = {
        downloadPdfs: true,
        onlyPdfs: true,
        updateExisting: false,
        importTags: true,
        conflictResolution: 'update',
    } as const;
    const body = {
        projectId: 'project-1',
        collectionKey: 'collection-1',
        maxItems: 1000,
        includeAttachments: true,
        updateExisting: false,
    };

    async function sentBody(search?: {source: 'embase'; searched_on: string}) {
        const service = new ZoteroImportService();
        const spy = vi
            .spyOn(service as unknown as {
                callZoteroApi: (action: string, payload?: Record<string, unknown>) => Promise<unknown>
            }, 'callZoteroApi')
            .mockResolvedValue({syncRunId: 'run-1'});
        await service.startSync('project-1', 'collection-1', {...options, search});
        return spy.mock.calls[0]?.[1];
    }

    it('sends a named search with the collection', async () => {
        const search = {source: 'embase', searched_on: '2026-12-01'} as const;
        expect(await sentBody(search)).toStrictEqual({...body, search});
    });

    it('has no search key without one', async () => {
        expect(await sentBody()).toStrictEqual(body);
    });
});

describe('the saved credentials', () => {
    /** A PostgREST chain that ends in `answer`. */
    function serveRows(answer: {data: unknown; error: unknown}) {
        vi.mocked(supabase.auth.getUser).mockResolvedValue({data: {user: {id: 'u1'}}} as never);
        const chain: Record<string, unknown> = {maybeSingle: async () => answer, then: (done: (a: unknown) => void) => done(answer)};
        for (const step of ['select', 'update', 'eq']) chain[step] = () => chain;
        vi.mocked(supabase.from).mockReturnValue(chain as never);
    }

    it('a read that failed is an error, never "no account"', async () => {
        serveRows({data: null, error: {message: 'timeout'}});
        expect((await loadZoteroIntegration()).ok).toBe(false);
        serveRows({data: null, error: null});
        expect(await loadZoteroIntegration()).toEqual({ok: true, data: null});
    });

    it('a disconnect that changed no row is a failure', async () => {
        serveRows({data: [], error: null});
        expect((await disconnectZotero()).ok).toBe(false);
        serveRows({data: [{id: 'z1'}], error: null});
        expect((await disconnectZotero()).ok).toBe(true);
    });
});
