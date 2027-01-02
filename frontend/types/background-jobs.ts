/**
 * Types for background jobs
 *
 * System for managing long-running tasks in the background,
 * allowing the user to keep using the app while they run.
 */

import type {BatchState, ExtractionBatchCounts} from '@/types/extraction-batch';

type JobType = 'zotero-import' | 'articles-export' | 'extraction-export' | 'ai-batch';

type JobStatus =
    | 'pending'      // Waiting to start
    | 'running'      // Running
    | 'completed'    // Completed successfully
    | 'failed'       // Failed with error
    | 'cancelled';   // Cancelled by user

interface JobProgress {
  phase: string;
  current: number;
  total: number;
  message: string;
  currentFile?: string;
}

interface JobStats {
  imported?: number;
  updated?: number;
  skipped?: number;
  errors?: number;
    removedAtSource?: number;
    reactivated?: number;
  pdfsDownloaded?: number;
}

/**
 * Generic background job
 */
export interface BackgroundJob {
  id: string;
  type: JobType;
  status: JobStatus;
  progress?: JobProgress;
  stats?: JobStats;
  error?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  /** The person already has what this notification is about, so the bell does not count it. */
  read?: boolean;
  metadata: Record<string, any>;
}

/**
 * Zotero import specific
 */
export interface ZoteroImportJob extends BackgroundJob {
  type: 'zotero-import';
  metadata: {
    projectId: string;
    projectName?: string;
    collectionKey: string;
    collectionName?: string;
    options: {
      downloadPdfs: boolean;
      onlyPdfs?: boolean;
      updateExisting: boolean;
      importTags: boolean;
    };
  };
}

/**
 * Articles export specific
 */
export interface ArticlesExportJob extends BackgroundJob {
    type: 'articles-export';
    metadata: {
        projectId: string;
        projectName?: string;
        backendJobId: string;
        formats: Array<'csv' | 'ris' | 'rdf'>;
        fileScope: 'none' | 'main_only' | 'all';
        articleCount: number;
    };
}

/**
 * Helper to create a new job
 */
export function createZoteroImportJob(
  projectId: string,
  collectionKey: string,
  options: ZoteroImportJob['metadata']['options'],
  metadata?: Partial<ZoteroImportJob['metadata']>
): ZoteroImportJob {
  return {
    id: `zotero-import-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    type: 'zotero-import',
    status: 'pending',
    createdAt: Date.now(),
    metadata: {
      projectId,
      collectionKey,
      options,
      ...metadata,
    },
  };
}

/**
 * Helper to create a new articles export background job
 */
export function createArticlesExportJob(
    projectId: string,
    backendJobId: string,
    metadata: Omit<ArticlesExportJob['metadata'], 'projectId' | 'backendJobId'>
): ArticlesExportJob {
    return {
        id: `articles-export-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
        type: 'articles-export',
        status: 'pending',
        createdAt: Date.now(),
        metadata: {
            projectId,
            backendJobId,
            ...metadata,
        },
    };
}

/**
 * Extraction Excel export specific (009-extraction-excel-export)
 */
export interface ExtractionExportJob extends BackgroundJob {
    type: 'extraction-export';
    metadata: {
        projectId: string;
        projectName?: string;
        backendJobId: string;
        templateId: string;
        templateName?: string;
        mode: 'consensus' | 'single_user' | 'all_users';
        articleCount: number;
        includeAiMetadata: boolean;
        anonymizeReviewerNames: boolean;
    };
}

/**
 * AI batch run specific (spec 2026-09-15 §11.5) — mirrors the server batch's
 * summary so the bell needs no extra fetch.
 */
export interface AiBatchJob extends BackgroundJob {
  type: 'ai-batch';
  metadata: {
    batchId: string;
    projectId: string;
    projectName: string;
    templateId: string;
    templateName: string;
    kind: string;
    state: BatchState;
    stalled: boolean;
    stopCode: string | null;
    counts: ExtractionBatchCounts;
    startedByAgent: boolean;
    /** User-chosen token label: render as plain text. Null once the token is gone. */
    agentTokenName: string | null;
  };
}

/**
 * Helper to create a new extraction Excel export background job
 */
export function createExtractionExportJob(
    projectId: string,
    backendJobId: string,
    metadata: Omit<ExtractionExportJob['metadata'], 'projectId' | 'backendJobId'>
): ExtractionExportJob {
    return {
        id: `extraction-export-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
        type: 'extraction-export',
        status: 'pending',
        createdAt: Date.now(),
        metadata: {
            projectId,
            backendJobId,
            ...metadata,
        },
    };
}

