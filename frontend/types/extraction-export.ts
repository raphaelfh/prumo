/**
 * Types for the extraction Excel export feature.
 *
 * Feature: 009-extraction-excel-export
 * Contract: specs/009-extraction-excel-export/contracts/extraction-export.openapi.yaml
 */

import type {ListScope} from "@/lib/scope";
import type {components} from "@/types/api/schema";

export type ExtractionExportPreviewRequest = components["schemas"]["ExtractionExportPreviewRequest"];
export type ExtractionExportPreview = components["schemas"]["ExtractionExportPreviewRead"];

export type ExtractionExportMode = "consensus" | "single_user" | "all_users";

/** Which sheets the produced workbook carries. Mirrors the backend enum. */
export type ExtractionExportShape = "complete" | "dictionary" | "publication" | "analysis";

export interface ExtractionExportRequest {
    template_id: string;
    mode: ExtractionExportMode;
    reviewer_id?: string | null;
    /** The review scope the server resolves itself; intersected with `article_ids`. */
    scope?: ListScope;
    article_ids: string[];
    include_ai_metadata?: boolean;
    anonymize_reviewer_names?: boolean;
    shape?: ExtractionExportShape;
}

interface StartExtractionExportSyncResult {
    kind: "sync";
    blob: Blob;
    filename: string;
}

interface StartExtractionExportAsyncResult {
    kind: "async";
    job_id: string;
}

export type StartExtractionExportResult =
    | StartExtractionExportSyncResult
    | StartExtractionExportAsyncResult;

export interface ExtractionExportStatus {
    job_id: string;
    status: "pending" | "running" | "completed" | "failed" | "cancelled";
    download_url?: string;
    expires_at?: string;
    error?: string;
}

