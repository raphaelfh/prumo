/** Articles export API client. */

import {apiBlobClient, apiClient, type ApiBlobResult} from "@/integrations/api/client";

const EXPORT_BASE = "/api/v1/articles-export";

export type ExportFormat = "csv" | "ris" | "rdf";
export type FileScope = "none" | "main_only" | "all";

export type StartExportResult = ApiBlobResult;

export interface ExportStatusResponse {
    job_id: string;
    status: "pending" | "running" | "completed" | "failed" | "cancelled";
    progress?: { current: number; total: number; stage: string };
    download_url?: string;
    expires_at?: string;
    skipped_files?: Array<{ article_id: string; storage_key: string; reason: string }>;
    error?: string;
}

/**
 * Start export: POST /api/v1/articles-export.
 * Returns sync result (blob + filename) on 200, async result (job_id) on 202.
 */
export async function startExport(
    projectId: string,
    articleIds: string[],
    formats: ExportFormat[],
    fileScope: FileScope
): Promise<StartExportResult> {
    return apiBlobClient(
        EXPORT_BASE,
        {
            method: "POST",
            body: {
                project_id: projectId,
                article_ids: articleIds,
                formats,
                file_scope: fileScope,
            },
        },
        "articles_export.zip",
    );
}

/**
 * Get export status: GET /api/v1/articles-export/status/{job_id}.
 */
export async function getExportStatus(
    jobId: string
): Promise<ExportStatusResponse> {
    const data = await apiClient<ExportStatusResponse>(
        `${EXPORT_BASE}/status/${encodeURIComponent(jobId)}`
    );
    return data;
}

