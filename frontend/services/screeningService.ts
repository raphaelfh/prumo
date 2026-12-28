/**
 * Title/abstract screening service. Every call routes through the typed
 * client and returns `ErrorResult<T>` — never throws across the boundary,
 * never toasts. The `ApiError` (`code`, `status`) comes back intact as
 * `error`; `screeningErrorMessage` (`lib/screening/errors.ts`) words it.
 */

import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type ScreeningConfigRead = components['schemas']['ScreeningConfigRead'];
export type ScreeningPolicyRead = components['schemas']['ScreeningPolicyRead'];
export type ScreeningPolicyChange = components['schemas']['ScreeningPolicyChange'];
export type ScreeningPolicyWrite = components['schemas']['ScreeningPolicyWrite'];
export type ScreeningPolicyPreview = components['schemas']['ScreeningPolicyPreview'];
export type ScreeningPhasePreview = components['schemas']['ScreeningPhasePreview'];
export type ScreeningAssignmentRead = components['schemas']['ScreeningAssignmentRead'];
export type ScreeningAiSuggestionRead = components['schemas']['ScreeningAiSuggestionRead'];
export type ScreeningCalibrationRead = components['schemas']['ScreeningCalibrationRead'];
export type CalibrationKeyRead = components['schemas']['CalibrationKeyRead'];
export type ScreeningAiStateRead = components['schemas']['ScreeningAiStateRead'];
export type ScreeningAiRunRead = components['schemas']['ScreeningAiRunRead'];
type GeneratedDecision = components['schemas']['ScreeningDecisionCreate'];
/** The generated type makes a field with a server default required; left out, it is false. */
export type ScreeningDecisionCreate = Omit<GeneratedDecision, 'from_sorted_list'> &
  Partial<Pick<GeneratedDecision, 'from_sorted_list'>>;
export type ScreeningArbitrationCreate = components['schemas']['ScreeningArbitrationCreate'];
export type ScreeningUndo = components['schemas']['ScreeningUndo'];
export type ScreeningUndoResult = components['schemas']['ScreeningUndoResult'];
export type PrismaCountsRead = components['schemas']['PrismaCountsRead'];
export type ScreeningRecordsRead = components['schemas']['ScreeningRecordsRead'];
export type ScreeningOrderRead = components['schemas']['ScreeningOrderRead'];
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

/** The caller's own sorting of the title/abstract records, likely relevant first. 403 for a viewer. */
export function fetchScreeningOrder(projectId: string): Promise<ErrorResult<ScreeningOrderRead>> {
  return toResult(
    () => apiClient<ScreeningOrderRead>(`/api/v1/projects/${projectId}/screening/order`),
    'screeningService.fetchScreeningOrder',
  );
}

/** Turns the caller's own sorting on or off, for nobody else. 403 for a viewer. */
export function setScreeningOrder(projectId: string, isOn: boolean): Promise<ErrorResult<ScreeningOrderRead>> {
  return toResult(
    () =>
      apiClient<ScreeningOrderRead>(`/api/v1/projects/${projectId}/screening/order`, {
        method: 'PUT',
        body: {is_on: isOn},
      }),
    'screeningService.setScreeningOrder',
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
