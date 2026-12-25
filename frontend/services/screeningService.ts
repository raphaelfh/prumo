/**
 * Title/abstract screening service. Every call routes through the typed
 * client and returns `ErrorResult<T>` — never throws across the boundary,
 * never toasts. The `ApiError` (`code`, `status`) comes back intact as
 * `error`; `screeningErrorMessage` (`lib/screening/errors.ts`) words it.
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {ImportSearch} from '@/lib/search/sources';
import type {components} from '@/types/api/schema';

export type ScreeningConfigRead = components['schemas']['ScreeningConfigRead'];
export type ScreeningPolicyRead = components['schemas']['ScreeningPolicyRead'];
export type ScreeningPolicyChange = components['schemas']['ScreeningPolicyChange'];
export type ScreeningPolicyWrite = components['schemas']['ScreeningPolicyWrite'];
export type ScreeningPolicyPreview = components['schemas']['ScreeningPolicyPreview'];
export type ScreeningPhasePreview = components['schemas']['ScreeningPhasePreview'];
/** `phase` defaults to `title_abstract` on the server. */
export type ScreeningEnrollRequest = Partial<components['schemas']['ScreeningEnrollRequest']>;
export type ScreeningEnrollResult = components['schemas']['ScreeningEnrollResult'];
export type PubmedDryRunRead = components['schemas']['PubmedDryRunRead'];
export type PubmedImportStarted = components['schemas']['PubmedImportStarted'];
export type ImportRunRead = components['schemas']['ImportRunRead'];
export type ScreeningAssignmentRead = components['schemas']['ScreeningAssignmentRead'];
export type ScreeningAiSuggestionRead = components['schemas']['ScreeningAiSuggestionRead'];
export type ScreeningCalibrationRead = components['schemas']['ScreeningCalibrationRead'];
export type CalibrationKeyRead = components['schemas']['CalibrationKeyRead'];
export type ScreeningAiStateRead = components['schemas']['ScreeningAiStateRead'];
export type ScreeningAiRunRead = components['schemas']['ScreeningAiRunRead'];
export type ScreeningDecisionCreate = components['schemas']['ScreeningDecisionCreate'];
export type ScreeningArbitrationCreate = components['schemas']['ScreeningArbitrationCreate'];
export type ScreeningUndo = components['schemas']['ScreeningUndo'];
export type ScreeningUndoResult = components['schemas']['ScreeningUndoResult'];
export type PrismaCountsRead = components['schemas']['PrismaCountsRead'];
export type ScreeningRecordsRead = components['schemas']['ScreeningRecordsRead'];
export type ScreeningRecordRow = components['schemas']['ScreeningRecordRow'];
export type ScreeningPhase = ScreeningRecordRow['phase'];

export function fetchScreeningConfig(projectId: string): Promise<ErrorResult<ScreeningConfigRead>> {
  return toResult(
    () => apiClient<ScreeningConfigRead>(`/api/v1/projects/${projectId}/screening/config`),
    'screeningService.fetchScreeningConfig',
  );
}

/** Manager only. */
export function fetchScreeningPolicy(projectId: string): Promise<ErrorResult<ScreeningPolicyRead>> {
  return toResult(
    () => apiClient<ScreeningPolicyRead>(`/api/v1/projects/${projectId}/screening/policy`),
    'screeningService.fetchScreeningPolicy',
  );
}

/** Manager only. What saving `change` would move; nothing is written. */
export function previewScreeningPolicy(
  projectId: string,
  change: ScreeningPolicyChange,
): Promise<ErrorResult<ScreeningPolicyPreview>> {
  return toResult(
    () =>
      apiClient<ScreeningPolicyPreview>(`/api/v1/projects/${projectId}/screening/policy/preview`, {
        method: 'POST',
        body: change,
      }),
    'screeningService.previewScreeningPolicy',
  );
}

/**
 * Manager only. 409 SCREENING_POLICY_CHANGED (the choices moved since they were read),
 * SCREENING_CONFIRM_NEEDED, SCREENING_TOO_FEW_REVIEWERS, SCREENING_CONFIG_FROZEN.
 */
export function setScreeningPolicy(
  projectId: string,
  body: ScreeningPolicyWrite,
): Promise<ErrorResult<ScreeningPolicyRead>> {
  return toResult(
    () =>
      apiClient<ScreeningPolicyRead>(`/api/v1/projects/${projectId}/screening/policy`, {
        method: 'PUT',
        body,
      }),
    'screeningService.setScreeningPolicy',
  );
}

/** No `article_ids` enrolls every project article not yet enrolled. */
export function enrollArticles(
  projectId: string,
  body: ScreeningEnrollRequest,
): Promise<ErrorResult<ScreeningEnrollResult>> {
  return toResult(
    () =>
      apiClient<ScreeningEnrollResult>(`/api/v1/projects/${projectId}/screening/enroll`, {
        method: 'POST',
        body,
      }),
    'screeningService.enrollArticles',
  );
}

/** Counts only, nothing written. 422 VALIDATION_ERROR when the server refuses the list. */
export function dryRunPubmedImport(
  projectId: string,
  pmids: string[],
): Promise<ErrorResult<PubmedDryRunRead>> {
  return toResult(
    () =>
      apiClient<PubmedDryRunRead>(`/api/v1/projects/${projectId}/imports/pubmed`, {
        method: 'POST',
        body: {pmids, dry_run: true},
      }),
    'screeningService.dryRunPubmedImport',
  );
}

/** 202 with the run to poll; 503 NCBI_EMAIL_NOT_CONFIGURED / SERVICE_UNAVAILABLE when it cannot start. */
export function startPubmedImport(
  projectId: string,
  pmids: string[],
  search: ImportSearch | null,
): Promise<ErrorResult<PubmedImportStarted>> {
  return toResult(
    () =>
      apiClient<PubmedImportStarted>(`/api/v1/projects/${projectId}/imports/pubmed`, {
        method: 'POST',
        body: {pmids, dry_run: false, ...(search && {search})},
      }),
    'screeningService.startPubmedImport',
  );
}

/** 404 when the run is missing, in another project, or another requester's. */
export function fetchImportRun(projectId: string, syncRunId: string): Promise<ErrorResult<ImportRunRead>> {
  return toResult(
    () => apiClient<ImportRunRead>(`/api/v1/projects/${projectId}/imports/${syncRunId}`),
    'screeningService.fetchImportRun',
  );
}

/**
 * Every project article in the phase, in queue order, as the caller may see it; without `phase`,
 * one row per article (its current phase) plus the removed-duplicate ids.
 * 409 SCREENING_NOT_CONFIGURED (the UI gates on the config read and never sends it then); 403 non-member.
 */
export function fetchScreeningRecords(
  projectId: string,
  phase?: ScreeningPhase,
): Promise<ErrorResult<ScreeningRecordsRead>> {
  const query = phase ? `?phase=${encodeURIComponent(phase)}` : '';
  return toResult(
    () => apiClient<ScreeningRecordsRead>(`/api/v1/projects/${projectId}/screening/records${query}`),
    'screeningService.fetchScreeningRecords',
  );
}

/** One record as the caller may see it; peers stay hidden until there is an outcome. 404 missing, 403 non-member. */
export function fetchAssignment(assignmentId: string): Promise<ErrorResult<ScreeningAssignmentRead>> {
  return toResult(
    () => apiClient<ScreeningAssignmentRead>(`/api/v1/screening/assignments/${assignmentId}`),
    'screeningService.fetchAssignment',
  );
}

/** 409 SCREENING_REVIEWER_CAP / SCREENING_UNKNOWN_EXCLUSION_REASON / SCREENING_NOT_CONFIGURED; 403 for a viewer. */
export function submitDecision(
  assignmentId: string,
  body: ScreeningDecisionCreate,
): Promise<ErrorResult<ScreeningAssignmentRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAssignmentRead>(`/api/v1/screening/assignments/${assignmentId}/decisions`, {
        method: 'POST',
        body,
      }),
    'screeningService.submitDecision',
  );
}

/**
 * 409 SCREENING_STALE_DECISIONS when the decisions changed since the list
 * loaded; 409 SCREENING_NOT_IN_CONFLICT / SCREENING_UNKNOWN_EXCLUSION_REASON; 404 for a foreign decision id.
 */
export function submitArbitration(
  assignmentId: string,
  body: ScreeningArbitrationCreate,
): Promise<ErrorResult<ScreeningAssignmentRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAssignmentRead>(`/api/v1/screening/assignments/${assignmentId}/arbitration`, {
        method: 'POST',
        body,
      }),
    'screeningService.submitArbitration',
  );
}

/** 409 SCREENING_NOT_LAST_ANSWER (another answer is the newest) or SCREENING_UNDO_CLOSED. */
export function undoAnswer(projectId: string, body: ScreeningUndo): Promise<ErrorResult<ScreeningUndoResult>> {
  return toResult(
    () =>
      apiClient<ScreeningUndoResult>(`/api/v1/projects/${projectId}/screening/undo`, {
        method: 'POST',
        body,
      }),
    'screeningService.undoAnswer',
  );
}

/** The PRISMA identification and screening numbers. Outcomes only: no pending or in-conflict count. 403 for a non-member. */
export function fetchPrismaCounts(projectId: string): Promise<ErrorResult<PrismaCountsRead>> {
  return toResult(
    () => apiClient<PrismaCountsRead>(`/api/v1/projects/${projectId}/prisma`),
    'screeningService.fetchPrismaCounts',
  );
}

/** The active run, else the latest, else none, and the visibility switch. 403 for a non-member. */
export function fetchAiState(projectId: string): Promise<ErrorResult<ScreeningAiStateRead>> {
  return toResult(
    () => apiClient<ScreeningAiStateRead>(`/api/v1/projects/${projectId}/screening/ai-run`),
    'screeningService.fetchAiState',
  );
}

/**
 * Manager only. 409 MISSING_API_KEY, SCREENING_AI_RUN_ACTIVE, SCREENING_AI_NO_PROTOCOL,
 * SCREENING_AI_NOTHING_TO_RUN, SCREENING_AI_RUN_TOO_LARGE (details: count, limit); 503 SERVICE_UNAVAILABLE.
 */
export function startAiPrescreen(projectId: string): Promise<ErrorResult<ScreeningAiStateRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiStateRead>(`/api/v1/projects/${projectId}/screening/ai-prescreen`, {
        method: 'POST',
      }),
    'screeningService.startAiPrescreen',
  );
}

/** Manager only. 409 SCREENING_AI_NO_ACTIVE_RUN when nothing is running. */
export function cancelAiRun(projectId: string): Promise<ErrorResult<ScreeningAiRunRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiRunRead>(`/api/v1/projects/${projectId}/screening/ai-run/cancel`, {
        method: 'POST',
      }),
    'screeningService.cancelAiRun',
  );
}

/** Manager only, one-way: 409 SCREENING_AI_VISIBLE_LOCKED when turning it off after it was on. */
export function setAiVisibility(projectId: string, aiVisible: boolean): Promise<ErrorResult<ScreeningAiStateRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiStateRead>(`/api/v1/projects/${projectId}/screening/ai-visibility`, {
        method: 'PUT',
        body: {ai_visible: aiVisible},
      }),
    'screeningService.setAiVisibility',
  );
}

/**
 * Calibration of every AI run key against the blind prefix. A member gets provenance only (every
 * figure null); a manager gets the figures and the disagreements nobody can still change.
 */
export function fetchCalibration(projectId: string): Promise<ErrorResult<ScreeningCalibrationRead>> {
  return toResult(
    () => apiClient<ScreeningCalibrationRead>(`/api/v1/projects/${projectId}/screening/calibration`),
    'screeningService.fetchCalibration',
  );
}
