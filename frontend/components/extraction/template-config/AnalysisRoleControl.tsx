import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';
import {
  ANALYSIS_MEASURE_MAX,
  ANALYSIS_ROLES,
  type AnalysisRole,
} from '@/types/extraction';

import {Label} from './inspectorShared';

type RoleCopyKey =
  | 'analysisRoleNone'
  | 'analysisRoleEstimate'
  | 'analysisRoleLower'
  | 'analysisRoleUpper'
  | 'analysisRoleSe'
  | 'analysisRoleN'
  | 'analysisRoleEvents'
  | 'analysisRoleCohort'
  | 'analysisRoleModel'
  | 'analysisRoleTimepoint'
  | 'analysisRoleOutcome';

const ROLE_COPY: Record<AnalysisRole, RoleCopyKey> = {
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
};

/** True when a measure can be saved (the API refuses more than 80 characters). */
export function isMeasureWithinLimit(measure: string): boolean {
  return measure.trim().length <= ANALYSIS_MEASURE_MAX;
}

interface AnalysisRoleControlProps {
  role: AnalysisRole | null;
  measure: string;
  disabled: boolean;
  onChange: (next: {role: AnalysisRole | null; measure: string}) => void;
}

const SELECT_CLASS =
  'h-7 w-full rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Maps a template field to a column of the analysis dataset (roadmap 5.11):
 * a role and a free-text measure. Native select, like the inspector's type
 * and section controls. An empty choice clears the mapping (`null`); `none`
 * is its own, recorded choice ("this field is not part of the analysis").
 */
export function AnalysisRoleControl({
  role,
  measure,
  disabled,
  onChange,
}: AnalysisRoleControlProps) {
  const tooLong = !isMeasureWithinLimit(measure);
  return (
    <>
      <Label htmlFor="inspector-field-analysis-role">
        {t('extraction', 'analysisRoleLabel')}
      </Label>
      <select
        id="inspector-field-analysis-role"
        value={role ?? ''}
        onChange={(e) =>
          onChange({
            role: e.target.value === '' ? null : (e.target.value as AnalysisRole),
            measure,
          })
        }
        disabled={disabled}
        className={SELECT_CLASS}
      >
        <option value="">{t('extraction', 'analysisRoleUnmapped')}</option>
        {ANALYSIS_ROLES.map((value) => (
          <option key={value} value={value}>
            {t('extraction', ROLE_COPY[value])}
          </option>
        ))}
      </select>
      <p className="mt-[3px] text-[11px] text-muted-foreground">
        {t('extraction', 'analysisRoleHint')}
      </p>

      <Label htmlFor="inspector-field-analysis-measure">
        {t('extraction', 'analysisMeasureLabel')}
      </Label>
      <Input
        id="inspector-field-analysis-measure"
        value={measure}
        onChange={(e) => onChange({role, measure: e.target.value})}
        disabled={disabled}
        aria-invalid={tooLong}
        aria-describedby="inspector-field-analysis-measure-hint"
        className="h-7 text-[13px]"
      />
      <p
        id="inspector-field-analysis-measure-hint"
        className={`mt-[3px] text-[11px] ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {tooLong
          ? t('extraction', 'analysisMeasureTooLong')
          : t('extraction', 'analysisMeasureHint')}
      </p>
    </>
  );
}
