/**
 * The AI match of title/abstract screening. As every service: the typed client, `ErrorResult<T>`, no
 * throw and no toast. What the AI found travels only in `fetchAiResults`, `fetchAiDifferences`,
 * `fetchAiFindings`, `fetchAiMissed` and, as a list, `fetchAiOrder`; the server keeps a mark for all it sends, so
 * nothing is asked for unseen.
 */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

type Schemas = components['schemas'];

export type ScreeningAiProgressRead = Schemas['ScreeningAiProgressRead'];
export type ScreeningAiLineRead = Schemas['ScreeningAiLineRead'];
export type ScreeningAiOffer = Schemas['ScreeningAiOffer'];
export type ScreeningAiOfferRead = Schemas['ScreeningAiOfferRead'];
export type ScreeningAiResultRead = Schemas['ScreeningAiResultRead'];
export type ScreeningAiFindingsRead = Schemas['ScreeningAiFindingsRead'];
export type ScreeningAiDifferenceRead = Schemas['ScreeningAiDifferenceRead'];
export type ScreeningAiCheckRead = Schemas['ScreeningAiCheckRead'];
export type ScreeningAiAcceptance = Schemas['ScreeningAiAcceptance'];
export type ScreeningAiDecisionsRead = Schemas['ScreeningAiDecisionsRead'];
export type ScreeningAiMissedRead = Schemas['ScreeningAiMissedRead'];
export type ScreeningAiOrderRead = Schemas['ScreeningAiOrderRead'];
/** How a record that the AI put in To resolve is settled: by the answer named, or by a ruling. */
export type ScreeningAiSettle = ScreeningAiDifferenceRead['settle'];

/** The one phase the AI reads. */
const PHASE = 'title_abstract' as const;

const path = (projectId: string, rest = '') => `/api/v1/projects/${projectId}/screening/ai${rest}`;

/** Every member: how far the reading is, and the line. */
export function fetchAiProgress(projectId: string): Promise<ErrorResult<ScreeningAiProgressRead>> {
  return toResult(
    () => apiClient<ScreeningAiProgressRead>(path(projectId, `?phase=${PHASE}`)),
    'screeningAiService.fetchAiProgress',
  );
}

/** Manager only. What a consent given now would let the AI read, and with what. */
export function fetchAiOffer(projectId: string): Promise<ErrorResult<ScreeningAiOfferRead>> {
  return toResult(
    () => apiClient<ScreeningAiOfferRead>(path(projectId, `/offer?phase=${PHASE}`)),
    'screeningAiService.fetchAiOffer',
  );
}

export interface AiReadingStart {
  action: Schemas['ScreeningAiReadingWrite']['action'];
  /** A new consent: the offer as it was shown. Left out, the one given counts. */
  consent?: ScreeningAiOffer;
}

/** Manager only. 409 SCREENING_AI_OFFER_CHANGED holds the new offer in `details.offer`. */
export function startAiReading(
  projectId: string,
  start: AiReadingStart,
): Promise<ErrorResult<ScreeningAiProgressRead>> {
  return toResult(
    () => apiClient<ScreeningAiProgressRead>(path(projectId, '/reading'), {method: 'POST', body: {...start, phase: PHASE}}),
    'screeningAiService.startAiReading',
  );
}

export interface AiLineChange {
  /** Null: back to the suggested one. */
  value: number | null;
  /** The choice of who decides that the page read. */
  policyId: string;
}

/** Manager only. */
export function setAiLine(
  projectId: string,
  {value, policyId}: AiLineChange,
): Promise<ErrorResult<ScreeningAiProgressRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiProgressRead>(path(projectId, '/line'), {
        method: 'PUT',
        body: {phase: PHASE, value, expected_policy_id: policyId},
      }),
    'screeningAiService.setAiLine',
  );
}

/** At most 100 records in one request. */
export function fetchAiResults(
  projectId: string,
  assignmentIds: string[],
): Promise<ErrorResult<ScreeningAiResultRead[]>> {
  return toResult(
    () =>
      apiClient<ScreeningAiResultRead[]>(path(projectId, '/results'), {
        method: 'POST',
        body: {phase: PHASE, assignment_ids: assignmentIds},
      }),
    'screeningAiService.fetchAiResults',
  );
}

/** Excluded records in which the AI found nothing against: only those the caller may see. */
export function fetchAiDifferences(projectId: string): Promise<ErrorResult<ScreeningAiDifferenceRead[]>> {
  return toResult(
    () =>
      apiClient<ScreeningAiDifferenceRead[]>(path(projectId, '/differences'), {method: 'POST', body: {phase: PHASE}}),
    'screeningAiService.fetchAiDifferences',
  );
}

/** Under AI first only: every record of the phase once, by match from high to low. Else 409 SCREENING_AI_NOT_IN_PHASE. */
export function fetchAiOrder(projectId: string): Promise<ErrorResult<ScreeningAiOrderRead>> {
  return toResult(
    () => apiClient<ScreeningAiOrderRead>(path(projectId, '/order'), {method: 'POST', body: {phase: PHASE}}),
    'screeningAiService.fetchAiOrder',
  );
}

/** `showNow`: the person asks before answering, which marks their answer. */
export function fetchAiFindings(
  assignmentId: string,
  showNow: boolean,
): Promise<ErrorResult<ScreeningAiFindingsRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiFindingsRead>(`/api/v1/screening/assignments/${assignmentId}/ai-findings`, {
        method: 'POST',
        body: {show_now: showNow},
      }),
    'screeningAiService.fetchAiFindings',
  );
}

/** Every member: how far the random check is, or how the last one ended. What it would draw is for managers. */
export function fetchAiCheck(projectId: string): Promise<ErrorResult<ScreeningAiCheckRead>> {
  return toResult(() => apiClient<ScreeningAiCheckRead>(path(projectId, '/check')), 'screeningAiService.fetchAiCheck');
}

export interface AiCheckChange {
  action: Schemas['ScreeningAiCheckWrite']['action'];
  /** The open check, as the page read it; left out at the start. */
  checkId?: string;
}

/** Manager only. 409 SCREENING_AI_CHECK_NOT_READY says why in `details.why`. */
export function writeAiCheck(
  projectId: string,
  {action, checkId}: AiCheckChange,
): Promise<ErrorResult<ScreeningAiCheckRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiCheckRead>(path(projectId, '/check'), {
        method: 'POST',
        body: {phase: PHASE, action, check_id: checkId},
      }),
    'screeningAiService.writeAiCheck',
  );
}

export interface AiCheckAcceptance {
  checkId: string;
  /** The figures the person read. */
  expected: Schemas['ScreeningAiExpected'];
}

/** Manager only: the AI decides the rest alone. 409 SCREENING_AI_CHECK_CHANGED with other figures now. */
export function acceptAiCheck(
  projectId: string,
  {checkId, expected}: AiCheckAcceptance,
): Promise<ErrorResult<ScreeningAiCheckRead>> {
  return toResult(
    () =>
      apiClient<ScreeningAiCheckRead>(path(projectId, '/check/accept'), {
        method: 'POST',
        body: {check_id: checkId, expected},
      }),
    'screeningAiService.acceptAiCheck',
  );
}

/** Manager only: how far the AI is with deciding alone, and what taking it back would do. */
export function fetchAiDecisions(projectId: string): Promise<ErrorResult<ScreeningAiDecisionsRead>> {
  return toResult(
    () => apiClient<ScreeningAiDecisionsRead>(path(projectId, '/decisions')),
    'screeningAiService.fetchAiDecisions',
  );
}

export type AiDecisionsChange =
  | {action: 'continue'}
  | {action: 'take_back'; expected: ScreeningAiDecisionsRead['take_back']};

/** Manager only: go on after a stop, or take every decision back. 409 as the acceptance. */
export function writeAiDecisions(
  projectId: string,
  change: AiDecisionsChange,
): Promise<ErrorResult<ScreeningAiDecisionsRead>> {
  return toResult(
    () => apiClient<ScreeningAiDecisionsRead>(path(projectId, '/decisions'), {method: 'POST', body: change}),
    'screeningAiService.writeAiDecisions',
  );
}

/** Who can review: the records people kept and the AI would have dropped, of a finished check. */
export function fetchAiMissed(projectId: string, checkId: string): Promise<ErrorResult<ScreeningAiMissedRead[]>> {
  return toResult(
    () =>
      apiClient<ScreeningAiMissedRead[]>(path(projectId, '/check/missed'), {method: 'POST', body: {check_id: checkId}}),
    'screeningAiService.fetchAiMissed',
  );
}
