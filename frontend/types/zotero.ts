
import type {ImportSearch} from '@/lib/search/sources';
import type {components} from '@/types/api/schema';

export interface ZoteroIntegration {
  id: string;
  user_id: string;
  zotero_user_id: string;
  library_type: string;
  is_active: boolean;
  last_sync_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ZoteroCredentialsInput {
  zoteroUserId: string;
  apiKey: string;
  libraryType: 'user' | 'group';
  [key: string]: unknown;
}

// =================== COLLECTIONS ===================

export interface ZoteroCollection {
  key: string;
  version: number;
  library: {
    type: string;
    id: number;
    name: string;
  };
  data: {
    key: string;
    version: number;
    name: string;
    parentCollection: string | false;
    relations: Record<string, unknown>;
  };
  meta: {
    numCollections?: number;
    numItems?: number;
  };
}


// =================== ITEMS (ARTIGOS) ===================




// =================== ATTACHMENTS ===================


// =================== IMPORT ===================

export interface ImportOptions {
  downloadPdfs: boolean;
  onlyPdfs: boolean; // Download only PDFs or include HTML/other formats
  updateExisting: boolean;
  importTags: boolean;
  conflictResolution: 'skip' | 'update' | 'ask';
  /** The search the collection came from; unset when not recorded. */
  search?: ImportSearch;
}

export interface ImportProgress {
  phase: 'fetching' | 'processing' | 'downloading' | 'complete' | 'error';
  current: number;
  total: number;
  message: string;
    currentFile?: string; // Name of file currently being processed
  stats: {
    imported: number;
    updated: number;
    skipped: number;
    errors: number;
      removedAtSource?: number;
      reactivated?: number;
      pdfsDownloaded?: number; // Count of PDFs downloaded
  };
  /** Items read before the collection was cut; unset when it was read whole. */
  truncatedAt?: number;
  /** The import names a search that the API did not save. */
  searchNotSaved?: true;
}

export interface ImportError {
  itemKey: string;
  itemTitle: string;
  error: string;
  phase: string;
}

export interface ImportResult {
  success: boolean;
  stats: {
    imported: number;
    updated: number;
    skipped: number;
    errors: number;
      removedAtSource?: number;
      reactivated?: number;
      pdfsDownloaded?: number;
  };
  errors: ImportError[];
  duration: number;
  truncatedAt?: number;
  searchNotSaved?: true;
}

interface ZoteroSyncCounts {
    totalReceived: number;
    persisted: number;
    updated: number;
    skipped: number;
    failed: number;
    removedAtSource: number;
    reactivated: number;
}

export interface ZoteroSyncStatus
    extends Pick<components['schemas']['SyncStatusResponse'], 'truncatedAt' | 'errorCode'> {
    syncRunId: string;
    status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
    counts: ZoteroSyncCounts;
    startedAt: string;
    completedAt?: string | null;
    traceId: string;
}

// =================== MAPEAMENTO DE ARTIGOS ===================


// =================== RESPOSTAS DA API ===================


export interface ZoteroTestConnectionResult {
  success: boolean;
  userName?: string;
  error?: string;
}

