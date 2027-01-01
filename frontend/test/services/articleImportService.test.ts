import {beforeEach, describe, expect, it, vi} from 'vitest';

const apiClientMock = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/integrations/api/client')>()),
  apiClient: apiClientMock,
}));

import {ApiError} from '@/integrations/api/client';
import type {ParsedRisRecord} from '@/lib/risParser';
import {checkRisFile, importRisFile, readRisFile, type RisFile} from '@/services/articleImportService';

beforeEach(() => {
  apiClientMock.mockReset();
});

const URL = '/api/v1/projects/p1/articles/import/ris';
const SHA = 'a'.repeat(64);

const records = (n: number): ParsedRisRecord[] =>
  Array.from({length: n}, (_, i) => ({line: i * 5 + 1, fields: {TY: ['JOUR'], TI: [`Study ${i + 1}`]}}));
const risFile = (n: number, over: Partial<RisFile> = {}): RisFile => ({
  name: 'refs.ris',
  sha256: SHA,
  encoding: 'utf-8',
  format: 'ris',
  records: records(n),
  unreadLines: [],
  ...over,
});
const answer = (created: number, over: object = {}) => ({sync_run_id: 'r1', created, skipped: 0, failed: [], ...over});
const bodyOf = (call: number) => apiClientMock.mock.calls[call][1].body;

describe('importRisFile', () => {
  it('sends the batches one after the other', async () => {
    let answerFirst: (value: unknown) => void = () => {};
    apiClientMock
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(answer(500))
      .mockResolvedValueOnce(answer(200));
    const done: number[] = [];

    const running = importRisFile('p1', risFile(1200), null, null, (p) => done.push(p.done));
    await Promise.resolve();
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    answerFirst(answer(500));
    const {progress, error} = await running;

    expect(error).toBeNull();
    expect(apiClientMock).toHaveBeenCalledTimes(3);
    for (const [url, options] of apiClientMock.mock.calls) {
      expect(url).toBe(URL);
      expect(options).toMatchObject({method: 'POST', timeout: 120_000});
    }
    expect(bodyOf(0)).toMatchObject({
      first_index: 0,
      file: {name: 'refs.ris', sha256: SHA, total_records: 1200, import_id: progress.importId},
    });
    expect(bodyOf(0)).not.toHaveProperty('sync_run_id');
    for (const [call, firstIndex] of [[1, 500], [2, 1000]]) {
      expect(bodyOf(call)).toMatchObject({first_index: firstIndex, sync_run_id: 'r1'});
      expect(bodyOf(call)).not.toHaveProperty('file');
    }
    expect(done).toEqual([500, 1000, 1200]);
    expect(progress).toMatchObject({syncRunId: 'r1', batchesDone: 3, batches: 3, total: 1200, created: 1200});
  });

  it('cuts the file name to 255 code points', async () => {
    apiClientMock.mockResolvedValueOnce(answer(1));

    await importRisFile('p1', risFile(1, {name: '\u{1F4C4}'.repeat(300)}), null, null, () => {});

    expect(bodyOf(0).file.name).toBe('\u{1F4C4}'.repeat(255));
  });

  it('stops at a failed batch and goes on from it', async () => {
    const failure = new ApiError('TIMEOUT', 'Request expired', 408);
    apiClientMock.mockResolvedValueOnce(answer(500)).mockRejectedValueOnce(failure);

    const first = await importRisFile('p1', risFile(1200), null, null, () => {});

    expect(first.error).toBe(failure);
    expect(first.progress).toMatchObject({batchesDone: 1, done: 500, created: 500});
    expect(apiClientMock).toHaveBeenCalledTimes(2);

    apiClientMock.mockReset();
    apiClientMock.mockResolvedValueOnce(answer(400, {skipped: 100})).mockResolvedValueOnce(answer(200));
    const second = await importRisFile('p1', risFile(1200), first.progress, null, () => {});

    expect(second.error).toBeNull();
    expect(bodyOf(0)).toMatchObject({first_index: 500, sync_run_id: 'r1'});
    expect(second.progress).toMatchObject({done: 1200, total: 1200, created: 1100, skipped: 100});
  });

  it('a failed first batch is sent again with the file and the same key', async () => {
    apiClientMock.mockRejectedValue(new Error('offline'));

    const first = await importRisFile('p1', risFile(2), null, null, () => {});
    await importRisFile('p1', risFile(2), first.progress, null, () => {});
    await importRisFile('p1', risFile(2), null, null, () => {});

    expect(first.progress.syncRunId).toBeNull();
    expect(bodyOf(1).file.import_id).toBe(bodyOf(0).file.import_id);
    expect(bodyOf(2).file.import_id).not.toBe(bodyOf(0).file.import_id);
  });

  it('a progress of another file is ignored', async () => {
    apiClientMock.mockResolvedValueOnce(answer(500)).mockRejectedValueOnce(new Error('offline'));
    const other = await importRisFile('p1', risFile(600), null, null, () => {});
    apiClientMock.mockReset();
    apiClientMock.mockResolvedValue(answer(1));

    await importRisFile('p1', risFile(1, {sha256: 'b'.repeat(64)}), other.progress, null, () => {});

    expect(bodyOf(0).first_index).toBe(0);
    expect(bodyOf(0)).not.toHaveProperty('sync_run_id');
    expect(bodyOf(0).file.import_id).not.toBe(other.progress.importId);
  });

  it('a refused record carries its file line', async () => {
    const all = records(503);
    all[0].fields.N1 = ['x'.repeat(15_000_001)];
    const refusal = {index: 501, title: 'Study 503', reason: 'FIELD_TOO_LONG', fields: ['abstract']};
    apiClientMock.mockResolvedValueOnce(answer(500)).mockResolvedValueOnce(answer(1, {failed: [refusal]}));

    const {progress} = await importRisFile('p1', risFile(0, {records: all}), null, null, () => {});

    expect(progress.total).toBe(502);
    expect(progress.refused).toEqual([
      {line: all[0].line, title: 'Study 1', reason: 'RECORD_TOO_LARGE', fields: []},
      // sent[501] is the file's 503rd record: the first one was not sent.
      {line: all[502].line, title: 'Study 503', reason: 'FIELD_TOO_LONG', fields: ['abstract']},
    ]);
  });
});

describe('importRisFile and what was left out', () => {
  const leftOut = (index: number, ...fields: string[]) => ({index, title: 'x', fields});

  it('counts the records of every batch and names each field once', async () => {
    apiClientMock
      .mockResolvedValueOnce(answer(500, {left_out: [leftOut(3, 'keywords'), leftOut(9, 'abstract', 'keywords')]}))
      .mockResolvedValueOnce(answer(1, {left_out: [leftOut(500, 'abstract', 'doi')]}));

    const {progress} = await importRisFile('p1', risFile(501), null, null, () => {});

    expect(progress.leftOut).toEqual({records: 3, fields: ['keywords', 'abstract', 'doi']});
  });

  it('a server that does not name them yet left out nothing', async () => {
    apiClientMock.mockResolvedValueOnce(answer(2));
    const {progress} = await importRisFile('p1', risFile(2), null, null, () => {});
    expect(progress.leftOut).toEqual({records: 0, fields: []});
  });
});

describe('importRisFile with a search', () => {
  const SEARCH = {source: 'embase', searched_on: '2026-12-20'} as const;
  const JOINED = {id: 's1', source: 'scopus', source_label: null, searched_on: '2026-12-01'};

  it('sends it only in the batch that has the file, and tells the one the run is in', async () => {
    apiClientMock.mockResolvedValue(answer(500, {search: JOINED}));

    const {progress} = await importRisFile('p1', risFile(600), null, SEARCH, () => {});

    expect(bodyOf(0)).toMatchObject({file: {sha256: SHA}, search: SEARCH});
    expect(bodyOf(1)).not.toHaveProperty('search');
    expect(progress.search).toEqual(JOINED);
  });

  it('has no search key without one', async () => {
    apiClientMock.mockResolvedValue(answer(1));

    const {progress} = await importRisFile('p1', risFile(1), null, null, () => {});

    expect(bodyOf(0)).not.toHaveProperty('search');
    expect(progress.search).toBeNull();
  });

  it('Continue before a run id sends the same search again', async () => {
    apiClientMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer(2, {search: JOINED}));

    const first = await importRisFile('p1', risFile(2), null, SEARCH, () => {});
    await importRisFile('p1', risFile(2), first.progress, SEARCH, () => {});

    expect(bodyOf(1)).toEqual(bodyOf(0));
    expect(bodyOf(1).search).toEqual(SEARCH);
  });
});

describe('checkRisFile', () => {
  it('asks by the hash of the file', async () => {
    const seen = {imported_at: null, file_name: null, search: null};
    apiClientMock.mockResolvedValue(seen);

    expect(await checkRisFile('p1', SHA)).toEqual({ok: true, data: seen});
    expect(apiClientMock).toHaveBeenCalledWith(`${URL}/seen?sha256=${SHA}`);
  });

  it('returns the failure', async () => {
    const failure = new ApiError('NOT_FOUND', 'Project not found', 404);
    apiClientMock.mockRejectedValue(failure);

    expect(await checkRisFile('p1', SHA)).toEqual({ok: false, error: failure});
  });
});

describe('readRisFile', () => {
  it('readRisFile returns the records, the unread lines and the encoding', async () => {
    const file = new File(['TY  - JOUR\nTI- Broken\nER  - \n'], 'refs.ris');

    expect(await readRisFile(file)).toEqual({
      ok: true,
      data: {
        name: 'refs.ris',
        sha256: 'b1fe6f8a46fdb72921a23fe7f19e03b9c8cef003a47b6da434837d2a44898832',
        encoding: 'utf-8',
        format: 'ris',
        records: [{line: 1, fields: {TY: ['JOUR']}}],
        unreadLines: [{line: 2, text: 'TI- Broken'}],
      },
    });
  });
});

describe('readRisFile limits', () => {
  const sized = (size: number) => {
    const file = new File(['TY  - JOUR\nER  - \n'], 'refs.ris');
    Object.defineProperty(file, 'size', {value: size});
    return file;
  };
  const counted = (n: number) => new File(['TY  - JOUR\nER  - \n'.repeat(n)], 'refs.ris');

  it('refuses a file above 150 MB without reading it', async () => {
    const file = sized(150_000_001);
    const read = vi.spyOn(file, 'arrayBuffer');

    const result = await readRisFile(file);

    expect(result).toMatchObject({
      ok: false,
      error: {message: 'This file is larger than 150 MB. Split the export and import the parts.'},
    });
    expect(read).not.toHaveBeenCalled();
    expect((await readRisFile(sized(150_000_000))).ok).toBe(true);
  });

  it('refuses more than 25,000 records', async () => {
    expect(await readRisFile(counted(25_001))).toMatchObject({
      ok: false,
      error: {message: 'This file has 25,001 references and the limit is 25,000. Split the export and import the parts.'},
    });
    expect((await readRisFile(counted(25_000))).ok).toBe(true);
  });

  it('says that the file could not be read', async () => {
    const file = new File([''], 'refs.ris');
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('NotReadableError'));

    expect(await readRisFile(file)).toMatchObject({ok: false, error: {message: 'Failed to read the file.'}});
  });
});
