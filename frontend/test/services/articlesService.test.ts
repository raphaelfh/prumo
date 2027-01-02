// frontend/test/services/articlesService.test.ts
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => {
  const storageMock = {remove: vi.fn(), upload: vi.fn()};
  const storageFrom = vi.fn(() => storageMock);
  const dbChain: Record<string, unknown> = {};
  dbChain.insert = vi.fn(() => dbChain);
  dbChain.select = vi.fn(() => dbChain);
  dbChain.delete = vi.fn(() => dbChain);
  dbChain.eq = vi.fn(() => dbChain);
  dbChain.single = vi.fn(async () => ({data: null, error: null}));
  const from = vi.fn(() => dbChain);
  return {supabase: {auth: {getUser: vi.fn(async () => ({data: {user: {id: 'me'}}, error: null}))}, from, storage: {from: storageFrom}}};
});

vi.mock('@/integrations/api/client', async (original) => ({...(await original<object>()), apiClient: vi.fn(async () => ({}))}));

// file-validation is a pure util — let it run, or stub it simply
vi.mock('@/lib/file-validation', () => ({
  detectFileFormat: vi.fn(() => 'application/pdf'),
  generateStorageKey: vi.fn(() => 'proj-1/art-1/new.pdf'),
}));

import {supabase} from '@/integrations/supabase/client';
import {ApiError, apiClient} from '@/integrations/api/client';
import type {ArticleColumns} from '@/lib/articleColumns';
import {isNoConnection, type ErrorResult} from '@/lib/error-utils';
import {
  deleteArticleFile,
  fetchArticleIdsWithMainFile,
  fetchProjectArticles,
  insertArticle,
  replaceArticleFile,
  selectAllProjectArticles,
  updateArticle,
  uploadArticleFile,
} from '@/services/articlesService';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FAKE_PDF = new File(['%PDF'], 'test.pdf', {type: 'application/pdf'});

// ---------------------------------------------------------------------------
// uploadArticleFile
// ---------------------------------------------------------------------------

describe('articlesService.uploadArticleFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registration failure — result is ok:false and the object is NOT removed', async () => {
    const storageRemove = vi.fn(async () => ({error: null}));

    vi.mocked(supabase.storage.from).mockReturnValue({
      upload: vi.fn(async () => ({error: null})),
      remove: storageRemove,
    } as never);

    // apiClient rejects → registration failed after the bytes landed
    vi.mocked(apiClient).mockRejectedValueOnce(new Error('constraint violation'));

    const result = await uploadArticleFile({
      projectId: 'proj-1',
      articleId: 'art-4',
      storageKey: 'proj-1/art-4/file.pdf',
      file: FAKE_PDF,
      role: 'MAIN',
    });

    expect(result.ok).toBe(false);
    // A failed registration means no row exists, so the storage DELETE policy,
    // which requires a matching article_files row, would deny a rollback anyway.
    expect(storageRemove).not.toHaveBeenCalled();
    // The article_files table is never touched directly — registration goes
    // through the backend endpoint, not a PostgREST insert.
    const fromCalls = vi.mocked(supabase.from).mock.calls.map(c => c[0]);
    expect(fromCalls).not.toContain('article_files');
  });
});

describe('articlesService.uploadArticleFile — storage refuses', () => {
  it.each([
    ['403', 'new row violates row-level security policy', 'You cannot add files here. Ask a project manager to add it, or to change your role.'],
    ['500', 'duplicate key value', 'The file could not be uploaded. Check your connection and try again.'],
  ])('a %s is told in words of ours', async (statusCode, message, told) => {
    vi.mocked(supabase.storage.from).mockReturnValue({upload: vi.fn(async () => ({error: {message, statusCode}}))} as never);
    const result = await uploadArticleFile({
      projectId: 'proj-1', articleId: 'art-1', storageKey: 'k', file: new File(['%PDF'], 'refused.pdf'), role: 'MAIN',
    });
    expect(!result.ok && result.error.message).toBe(told);
  });
});

describe('articlesService.uploadArticleFile — retry after a failed register', () => {
  beforeEach(() => vi.clearAllMocks());

  function params(file: File, key: string) {
    return {projectId: 'proj-1', articleId: 'art-1', storageKey: key, file, role: 'MAIN'} as const;
  }

  it('re-sends only the register step, under the same key, after a 503', async () => {
    const upload = vi.fn(async () => ({error: null}));
    vi.mocked(supabase.storage.from).mockReturnValue({upload} as never);
    const file = new File(['%PDF'], 'retry-503.pdf');
    vi.mocked(apiClient).mockRejectedValueOnce(new ApiError('STORAGE_UNAVAILABLE', 'down', 503));
    vi.mocked(apiClient).mockResolvedValueOnce({id: 'f1', extractionStatus: 'pending'});

    const first = await uploadArticleFile(params(file, 'proj-1/art-1/first.pdf'));
    const second = await uploadArticleFile(params(file, 'proj-1/art-1/second.pdf'));

    expect(first.ok).toBe(false);
    expect(second.ok).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    const keys = vi.mocked(apiClient).mock.calls.map(c => (c[1] as {body: {storageKey: string}}).body.storageKey);
    expect(keys).toEqual(['proj-1/art-1/first.pdf', 'proj-1/art-1/first.pdf']);
  });

  it('uploads afresh after the server refused the object (4xx)', async () => {
    const upload = vi.fn(async () => ({error: null}));
    vi.mocked(supabase.storage.from).mockReturnValue({upload} as never);
    const file = new File(['%PDF'], 'retry-422.pdf');
    vi.mocked(apiClient).mockRejectedValueOnce(new ApiError('UPLOADED_OBJECT_MISSING', 'gone', 422));
    vi.mocked(apiClient).mockResolvedValueOnce({id: 'f1', extractionStatus: 'pending'});

    await uploadArticleFile(params(file, 'proj-1/art-1/first.pdf'));
    await uploadArticleFile(params(file, 'proj-1/art-1/second.pdf'));

    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenLastCalledWith('proj-1/art-1/second.pdf', file);
  });
});

describe('articlesService.uploadArticleFile — backend confirm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports a saved file whose parse could not be scheduled as stored, not queued', async () => {
    vi.mocked(supabase.storage.from).mockReturnValue({
      upload: vi.fn(async () => ({error: null})),
    } as never);
    vi.mocked(apiClient).mockResolvedValueOnce({id: 'f1', extractionStatus: 'parse_failed'});

    const res = await uploadArticleFile({
      projectId: 'proj-1',
      articleId: 'art-1',
      storageKey: 'proj-1/art-1/main.pdf',
      file: FAKE_PDF,
      role: 'MAIN',
    });

    expect(res).toEqual({ok: true, data: {parseQueued: false}});
  });

  it('registers supplements via the backend, not a direct insert', async () => {
    vi.mocked(supabase.storage.from).mockReturnValue({
      upload: vi.fn(async () => ({error: null})),
      remove: vi.fn(async () => ({error: null})),
    } as never);

    vi.mocked(apiClient).mockResolvedValueOnce({id: 'f1', extractionStatus: 'pending'});

    const res = await uploadArticleFile({
      projectId: 'proj-1',
      articleId: 'art-1',
      storageKey: 'proj-1/art-1/supp.pdf',
      file: FAKE_PDF,
      role: 'SUPPLEMENT',
    } as never);

    expect(res).toEqual({ok: true, data: {parseQueued: true}});
    expect(apiClient).toHaveBeenCalledWith(
      '/api/v1/articles/art-1/files',
      expect.objectContaining({method: 'POST'}),
    );
    const fromCalls = vi.mocked(supabase.from).mock.calls.map(c => c[0]);
    expect(fromCalls).not.toContain('article_files');
  });
});

// ---------------------------------------------------------------------------
// insertArticle
// ---------------------------------------------------------------------------

const COLUMNS = {
  title: 'T',
  pmid: null,
  publication_month: null,
  keywords: null,
} as unknown as ArticleColumns;
const LOST = {message: 'TypeError: Failed to fetch', code: ''};

/** Answers each request in turn, and keeps what was asked. */
function answerWith(...answers: Array<{data: unknown; error?: unknown}>) {
  const asked: Array<Record<string, unknown[][]>> = [];
  vi.mocked(supabase.from).mockImplementation((() => {
    const calls: Record<string, unknown[][]> = {};
    asked.push(calls);
    const {data, error = null} = answers[asked.length - 1];
    const chain: unknown = new Proxy(
      {},
      {
        get: (_target, name: string) =>
          name === 'then'
            ? (resolve: (answer: unknown) => void) => resolve({data, error})
            : (...args: unknown[]) => {
                (calls[name] ??= []).push(args);
                return chain;
              },
      },
    );
    return chain;
  }) as never);
  return asked;
}

describe('articlesService.insertArticle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the id of the article that was added, and says where it came from', async () => {
    const asked = answerWith({data: {id: 'new-1'}});
    expect(await insertArticle('proj-1', COLUMNS, [])).toEqual({ok: true, data: {id: 'new-1', stored: COLUMNS}});
    expect(asked[0].insert[0][0]).toEqual([
      {...COLUMNS, project_id: 'proj-1', ingestion_source: 'MANUAL', source_lineage: 'manual', sync_state: 'active'},
    ]);
  });

  it.each([
    ['a refusal', {data: null, error: {message: 'row-level security'}}],
    ['no row', {data: null}],
  ])('fails on %s, and looks for nothing', async (_name, answer) => {
    const asked = answerWith(answer);
    expect((await insertArticle('proj-1', COLUMNS, [])).ok).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('without an answer, finds the article that was added all the same', async () => {
    answerWith({data: null, error: LOST}, {data: [{id: 'other', ...COLUMNS, pmid: '1'}, {id: 'new-1', ...COLUMNS}]});
    expect(await insertArticle('proj-1', COLUMNS, [])).toEqual({ok: true, data: {id: 'new-1', stored: COLUMNS}});
  });

  it('without an answer and with no such article, says that prumo could not be reached', async () => {
    answerWith({data: null, error: LOST}, {data: [{id: 'other', ...COLUMNS, pmid: '1'}]});
    const result = await insertArticle('proj-1', COLUMNS, []);
    expect(!result.ok && isNoConnection(result.error) && result.error.message).toContain('could not be reached');
  });

  it('a new try looks for the article of each one before it, and adds none when it is there', async () => {
    const second = {...COLUMNS, title: 'T, more'};
    const asked = answerWith({data: []}, {data: [{id: 'new-1', ...second}]});
    const sent = {...COLUMNS, title: 'T, more still'};
    expect(await insertArticle('proj-1', sent, [COLUMNS, second])).toEqual({ok: true, data: {id: 'new-1', stored: second}});
    expect(asked).toHaveLength(2);
    expect(asked.every((calls) => calls.insert === undefined)).toBe(true);
  });
});

describe('articlesService.updateArticle', () => {
  beforeEach(() => vi.clearAllMocks());
  const row = (over: object) => ({id: 'a1', updated_at: 'v1', ...COLUMNS, ...over});

  it('sends only what changed, over the version it read, and keeps what a colleague saved elsewhere', async () => {
    const now = row({pmid: '23456789'});
    const asked = answerWith({data: now}, {data: {...now, publication_month: 5}});
    const result = await updateArticle('proj-1', 'a1', {publication_month: 5}, COLUMNS);
    expect(result).toMatchObject({ok: true, data: {clash: [], now: {pmid: '23456789', publication_month: 5}}});
    expect(asked[1].update).toEqual([[{publication_month: 5}]]);
    expect(asked[1].eq).toEqual([['id', 'a1'], ['updated_at', 'v1']]);
  });

  it('writes nothing over a field that somebody else changed', async () => {
    const asked = answerWith({data: row({pmid: '2', title: 'Theirs'})});
    const result = await updateArticle('proj-1', 'a1', {title: 'Mine', publication_month: 5}, COLUMNS);
    expect(result).toMatchObject({ok: true, data: {clash: ['title'], now: {title: 'Theirs'}}});
    expect(asked).toHaveLength(1);
  });

  it('a value that is stored already is no clash and is not sent again', async () => {
    const asked = answerWith({data: row({title: 'Mine'})});
    expect(await updateArticle('proj-1', 'a1', {title: 'Mine'}, COLUMNS)).toMatchObject({ok: true, data: {clash: []}});
    expect(asked).toHaveLength(1);
  });

  it('a save that lands between the read and the write is read again', async () => {
    const asked = answerWith({data: row({})}, {data: null}, {data: row({updated_at: 'v2', title: 'Theirs'})});
    expect(await updateArticle('proj-1', 'a1', {title: 'Mine'}, COLUMNS)).toMatchObject({ok: true, data: {clash: ['title']}});
    expect(asked).toHaveLength(3);
  });

  it.each([
    ['the person is a viewer now', [{data: row({})}, {data: null}, {data: row({})}], 'You are a viewer in this project now'],
    ['the article is gone', [{data: null}, {data: {role: 'reviewer'}}], 'This article is no longer in the project'],
    ['it went between the read and the write', [{data: row({})}, {data: null}, {data: null}, {data: {role: 'reviewer'}}], 'This article is no longer in the project'],
    ['the person is no longer in the project', [{data: null}, {data: null}], 'You are no longer in this project'],
    ['somebody saves it every time', [1, 2, 3].flatMap((n) => [{data: row({updated_at: `v${n}`})}, {data: null}]), 'The article changes as you save'],
  ])('nothing was written because %s: it says so', async (_why, answers, text) => {
    const asked = answerWith(...answers);
    const result = await updateArticle('proj-1', 'a1', {title: 'Mine'}, COLUMNS);
    expect(!result.ok && result.error.message).toContain(text);
    expect(asked).toHaveLength(answers.length);
  });
});

// ---------------------------------------------------------------------------
// Project-wide article lists
// ---------------------------------------------------------------------------

describe('articlesService — project article lists', () => {
  beforeEach(() => vi.clearAllMocks());

  /** PostgREST answers at most 1000 rows per request, without saying so. */
  function mockArticleRows(total: number) {
    const rows = Array.from({length: total}, (_, i) => ({
      id: `art-${String(i).padStart(4, '0')}`,
      title: `T${i}`,
      authors: null,
      publication_year: null,
      doi: null,
      created_at: '2026-01-01T00:00:00Z',
    }));
    const ranges: Array<[number, number]> = [];
    const orderedBy: string[] = [];
    let range: [number, number] | null = null;
    const chain: Record<string, unknown> = {};
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    const order = vi.fn((column: string, _opts?: {ascending?: boolean}) => {
      orderedBy.push(column);
      return chain;
    });
    chain.order = order;
    chain.range = vi.fn((from: number, to: number) => {
      range = [from, to];
      ranges.push([from, to]);
      return chain;
    });
    chain.then = (resolve: (v: {data: unknown; error: null}) => unknown) => {
      const [from, to] = range ?? [0, 999];
      return Promise.resolve(
        resolve({data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null}),
      );
    };
    vi.mocked(supabase.from).mockReturnValue(chain as never);
    return {ranges, orderedBy, order};
  }

  type ListLoader = (projectId: string) => Promise<ErrorResult<unknown[]>>;
  const loaders: Array<[string, ListLoader]> = [
    ['fetchProjectArticles', fetchProjectArticles],
  ];

  it.each(loaders)(
    '%s pages past the 1000-row cap instead of silently truncating',
    async (_name, load) => {
      // A single unpaged select drops article 1001 onward — and the worklist,
      // the dashboard and the HITL list then disagree about how many exist.
      const {ranges} = mockArticleRows(1200);

      const result = await load('proj-1');

      expect(result.ok).toBe(true);
      expect(result.ok && result.data).toHaveLength(1200);
      expect(ranges[0]).toEqual([0, 999]);
      expect(ranges[1]?.[0]).toBe(1000);
    },
  );

  it.each(loaders)('%s breaks created_at ties on a second column', async (_name, load) => {
    // Seeded articles share a created_at. Without a tiebreaker the order is
    // undefined across requests, so a row can repeat on one page and vanish
    // from the next.
    const {orderedBy} = mockArticleRows(3);

    await load('proj-1');

    expect(orderedBy).toEqual(['created_at', 'id']);
  });

  it.each(loaders)('%s stops paging on the first short page', async (_name, load) => {
    // 1200 rows = one full page, then a short page of 200. No third request.
    const {ranges} = mockArticleRows(1200);
    await load('proj-1');
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });
  it.each(loaders)('%s orders by created_at descending, then id ascending', async (_name, load) => {
    const {order} = mockArticleRows(3);
    await load('proj-1');
    expect(order.mock.calls).toEqual([['created_at', {ascending: false}], ['id']]);
  });

  it('dedupes a row repeated at a page boundary by a concurrent insert', async () => {
    // An insert while page 2 is read shifts every later row down one offset,
    // so the last row of page 1 comes back as the first row of page 2. The
    // helper, not each caller, owns the dedupe.
    const firstPage = Array.from({length: 1000}, (_, i) => ({id: `art-${i}`}));
    const secondPage = [
      firstPage[999],
      ...Array.from({length: 1000}, (_, i) => ({id: `art-${1000 + i}`})),
    ];
    const pages = [firstPage, secondPage];

    const chain: Record<string, unknown> = {};
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    chain.order = vi.fn(() => chain);
    chain.range = vi.fn(() => chain);
    chain.then = (resolve: (v: {data: unknown; error: null}) => unknown) =>
      Promise.resolve(resolve({data: pages.shift() ?? [], error: null}));
    vi.mocked(supabase.from).mockReturnValue(chain as never);

    const rows = await selectAllProjectArticles<{id: string}>('proj-1', 'id');

    expect(rows).toHaveLength(2000);
    expect(new Set(rows.map(row => row.id)).size).toBe(2000);
  });
});

describe('articlesService.fetchArticleIdsWithMainFile', () => {
  beforeEach(() => vi.clearAllMocks());

  /** A real client over a fake PostgREST, so the assertions read the URLs that would be sent. */
  async function mockFiles(total: number, failFrom = Infinity) {
    const {createClient} = await import('@supabase/supabase-js');
    const urls: URL[] = [];
    const client = createClient('http://127.0.0.1:54321', 'test-anon-key', {
      auth: {persistSession: false},
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          urls.push(url);
          const offset = Number(url.searchParams.get('offset'));
          if (offset >= failFrom) {
            return new Response(JSON.stringify({message: 'boom'}), {status: 400});
          }
          const size = Math.max(0, Math.min(Number(url.searchParams.get('limit')), 1000, total - offset));
          return new Response(
            JSON.stringify(Array.from({length: size}, (_, i) => ({article_id: `art-${offset + i}`}))),
            {status: 200, headers: {'content-type': 'application/json'}},
          );
        },
      },
    });
    vi.mocked(supabase.from).mockImplementation(((table: string) => client.from(table)) as never);
    return urls;
  }

  it('reads 2,300 files in three pages by project, with no list of ids in a URL', async () => {
    const urls = await mockFiles(2300);

    const result = await fetchArticleIdsWithMainFile('proj-1');

    expect(result).toEqual({ok: true, data: Array.from({length: 2300}, (_, i) => `art-${i}`)});
    expect(urls.map((url) => url.searchParams.get('offset'))).toEqual(['0', '1000', '2000']);
    for (const url of urls) {
      expect(decodeURIComponent(url.search)).not.toContain('in.(');
      expect(url.pathname).toBe('/rest/v1/article_files');
      expect(url.searchParams.get('project_id')).toBe('eq.proj-1');
      expect(url.searchParams.get('file_role')).toBe('eq.MAIN');
      // A unique key: ties would let a row repeat on one page and vanish from the next.
      expect(url.searchParams.get('order')).toBe('id.asc');
    }
  });

  it('fails as a whole when a later page fails, never with a partial list', async () => {
    await mockFiles(2300, 1000);

    const result = await fetchArticleIdsWithMainFile('proj-1');

    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// deleteArticleFile
// ---------------------------------------------------------------------------

describe('articlesService.deleteArticleFile', () => {
  function deleteChain(rows: unknown[]) {
    const chain: Record<string, unknown> = {};
    chain.delete = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    chain.select = vi.fn(async () => ({data: rows, error: null}));
    vi.mocked(supabase.from).mockReturnValue(chain as never);
    vi.mocked(supabase.storage.from).mockReturnValue({remove: vi.fn(async () => ({error: null}))} as never);
    return chain;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('zero rows deleted (RLS hides the row from a viewer) is a failure, not a silent success', async () => {
    const chain = deleteChain([]);
    const result = await deleteArticleFile('file-1', 'p/a/f.pdf');
    expect(result.ok).toBe(false);
    expect(chain.select).toHaveBeenCalledWith('id');
  });

  it('one row deleted is ok', async () => {
    deleteChain([{id: 'file-1'}]);
    const result = await deleteArticleFile('file-1', 'p/a/f.pdf');
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// replaceArticleFile
// ---------------------------------------------------------------------------

describe('articlesService.replaceArticleFile', () => {
  const old = {id: 'old-1', storageKey: 'proj-1/art-1/old.pdf', fileRole: 'SUPPLEMENT'};
  let steps: string[];

  function storageAndRows(removed: unknown[]) {
    vi.mocked(supabase.storage.from).mockReturnValue({
      upload: vi.fn(async (key: string) => {
        steps.push(`stored ${key}`);
        return {error: null};
      }),
      remove: vi.fn(async () => ({error: null})),
    } as never);
    const chain: Record<string, unknown> = {};
    chain.delete = vi.fn(() => chain);
    chain.eq = vi.fn((_column: string, id: string) => {
      steps.push(`removed ${id}`);
      return chain;
    });
    chain.select = vi.fn(async () => ({data: removed, error: null}));
    vi.mocked(supabase.from).mockReturnValue(chain as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    steps = [];
  });

  it('the new file is in before the old one goes, in the same role', async () => {
    storageAndRows([{id: 'old-1'}]);
    vi.mocked(apiClient).mockImplementationOnce(async (_path, options) => {
      steps.push(`registered as ${(options as {body: {fileRole: string}}).body.fileRole}`);
      return {extractionStatus: 'pending'} as never;
    });
    const result = await replaceArticleFile({projectId: 'proj-1', articleId: 'art-1', old, file: FAKE_PDF});
    expect(result.ok).toBe(true);
    expect(steps).toEqual(['stored proj-1/art-1/new.pdf', 'registered as SUPPLEMENT', 'removed old-1']);
  });

  it('a new file that is refused leaves the old one', async () => {
    storageAndRows([{id: 'old-1'}]);
    vi.mocked(apiClient).mockRejectedValueOnce(new Error('This file cannot be opened as a PDF'));
    const result = await replaceArticleFile({projectId: 'proj-1', articleId: 'art-1', old, file: FAKE_PDF});
    expect(!result.ok && result.error.message).toBe('This file cannot be opened as a PDF');
    expect(steps).toEqual(['stored proj-1/art-1/new.pdf']);
  });

  it('an old file that stays is told: the new one is in', async () => {
    storageAndRows([]);
    vi.mocked(apiClient).mockResolvedValueOnce({extractionStatus: 'pending'} as never);
    const result = await replaceArticleFile({projectId: 'proj-1', articleId: 'art-1', old, file: FAKE_PDF});
    expect(!result.ok && result.error.message).toBe(
      'The new PDF was added, but the old file could not be removed. Remove it in the files of the article.',
    );
  });
});
