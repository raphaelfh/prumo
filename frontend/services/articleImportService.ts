/**
 * Reference import service. RIS files are read and parsed in the browser and sent
 * in batches to the API (`POST /api/v1/projects/{id}/articles/import/ris`), one
 * after the other; the server dedupes and reports per row, and a batch is safe to
 * send again. The route needs a reviewer-capable role: a viewer's attempt comes
 * back as an ApiError 403, a non-member's as 404.
 *
 * NOTE: toast and message presentation belong to the caller.
 */
import {apiClient} from '@/integrations/api/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {t} from '@/lib/copy';
import {
  decodeRisFile,
  mapRisRecordToArticle,
  parseRisFile,
  type ParsedRisFile,
  type ParsedRisRecord,
  type RisEncoding,
} from '@/lib/risParser';
import {planRisBatches} from '@/lib/risBatches';

type RisImportResult = components['schemas']['RisImportResult'];
type RisImportFailure = components['schemas']['RisImportFailure'];
type RisImportRequest = components['schemas']['RisImportRequest'];

const BATCH_TIMEOUT_MS = 120_000;
const MAX_FILE_NAME_LENGTH = 255;
const MAX_TITLE_LENGTH = 200;
const MAX_RIS_FILE_BYTES = 150_000_000;
const MAX_RIS_FILE_RECORDS = 25_000;

export interface RisFile extends ParsedRisFile {
  name: string;
  /** Hex SHA-256 of the file's bytes. */
  sha256: string;
  encoding: RisEncoding;
}

/** A record that was not imported, by the file line where it starts. */
export interface RisRefusedRow {
  line: number;
  title: string;
  reason: RisImportFailure['reason'] | 'RECORD_TOO_LARGE';
  fields: string[];
}

/** How far the import of one file went: what it takes to go on, and the sums so far. */
export interface RisImportProgress {
  /** Of the file it belongs to. */
  sha256: string;
  /** One per press of Import: the server finds the run again when the first answer is lost. */
  importId: string;
  syncRunId: string | null;
  batchesDone: number;
  batches: number;
  done: number;
  total: number;
  created: number;
  skipped: number;
  refused: RisRefusedRow[];
}

export interface RisImportOutcome {
  progress: RisImportProgress;
  error: Error | null;
}

export function readRisFile(file: File): Promise<ErrorResult<RisFile>> {
  return toResult(async () => {
    if (file.size > MAX_RIS_FILE_BYTES) throw new Error(t('articles', 'risTooLarge'));
    const bytes = await file.arrayBuffer().catch(() => {
      throw new Error(t('articles', 'risFileReadFailed'));
    });
    const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
    const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    const {text, encoding} = decodeRisFile(bytes);
    const parsed = parseRisFile(text);
    if (parsed.records.length > MAX_RIS_FILE_RECORDS) {
      throw new Error(
        t('articles', 'risTooMany')
          .replace('{{n}}', parsed.records.length.toLocaleString('en-US'))
          .replace('{{max}}', MAX_RIS_FILE_RECORDS.toLocaleString('en-US')),
      );
    }
    return {name: file.name, sha256, encoding, ...parsed};
  }, 'articleImportService.readRisFile');
}

const tooLargeRow = (record: ParsedRisRecord): RisRefusedRow => ({
  line: record.line,
  title: Array.from(mapRisRecordToArticle(record).title).slice(0, MAX_TITLE_LENGTH).join(''),
  reason: 'RECORD_TOO_LARGE',
  fields: [],
});

/**
 * Sends a file's records batch by batch, stopping at the first one that fails.
 * `from` is the progress of an earlier call: when it is of this file, the batches
 * already answered are not sent again. Never rejects.
 */
export async function importRisFile(
  projectId: string,
  file: RisFile,
  from: RisImportProgress | null,
  onProgress: (progress: RisImportProgress) => void,
): Promise<RisImportOutcome> {
  const {batches, sent, tooLarge} = planRisBatches(file.records);
  let progress: RisImportProgress =
    from?.sha256 === file.sha256
      ? from
      : {
          sha256: file.sha256,
          importId: crypto.randomUUID(),
          syncRunId: null,
          batchesDone: 0,
          batches: batches.length,
          done: 0,
          total: sent.length,
          created: 0,
          skipped: 0,
          refused: tooLarge.map(tooLargeRow),
        };

  for (const {firstIndex, records} of batches.slice(progress.batchesDone)) {
    const body: RisImportRequest = {
      records,
      first_index: firstIndex,
      ...(progress.syncRunId
        ? {sync_run_id: progress.syncRunId}
        : {
            file: {
              name: Array.from(file.name).slice(0, MAX_FILE_NAME_LENGTH).join(''),
              sha256: file.sha256,
              total_records: progress.total,
              import_id: progress.importId,
            },
          }),
    };
    const result = await toResult(
      () =>
        apiClient<RisImportResult>(`/api/v1/projects/${projectId}/articles/import/ris`, {
          method: 'POST',
          body,
          timeout: BATCH_TIMEOUT_MS,
        }),
      'articleImportService.importRisFile',
    );
    if (!result.ok) return {progress, error: result.error};

    const {sync_run_id, created, skipped, failed} = result.data;
    const refused = failed.map(({index, title, reason, fields}) => ({line: sent[index].line, title, reason, fields}));
    progress = {
      ...progress,
      syncRunId: sync_run_id,
      batchesDone: progress.batchesDone + 1,
      done: progress.done + records.length,
      created: progress.created + created,
      skipped: progress.skipped + skipped,
      refused: [...progress.refused, ...refused].sort((a, b) => a.line - b.line),
    };
    onProgress(progress);
  }
  return {progress, error: null};
}
