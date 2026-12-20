import {t} from '@/lib/copy';
import type {AnalysisRole} from '@/types/extraction';

const ROLE_COPY = {
  none: 'analysisRoleNone',
  estimate: 'analysisRoleEstimate',
  lower: 'analysisRoleLower',
  upper: 'analysisRoleUpper',
  se: 'analysisRoleSe',
  n: 'analysisRoleN',
  events: 'analysisRoleEvents',
  cohort: 'analysisRoleCohort',
  model: 'analysisRoleModel',
  timepoint: 'analysisRoleTimepoint',
  outcome: 'analysisRoleOutcome',
} as const satisfies Record<AnalysisRole, string>;

/** The reader-facing name of an analysis role. An unknown role (a newer server) shows as sent. */
export function roleLabel(role: string): string {
  const key = (ROLE_COPY as Record<string, (typeof ROLE_COPY)[AnalysisRole]>)[role];
  return key ? t('extraction', key) : role;
}
