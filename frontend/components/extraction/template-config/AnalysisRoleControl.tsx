import {Input} from '@/components/ui/input';
import {roleLabel} from '@/lib/analysis/roleLabel';
import {t} from '@/lib/copy';
import {
  ANALYSIS_MEASURE_MAX,
  ANALYSIS_ROLES,
  type AnalysisRole,
  type ExtractionFieldUpdate,
} from '@/types/extraction';

import {Label} from './inspectorShared';
import {useCommitText} from './useCommitText';

interface AnalysisRoleControlProps {
  role: AnalysisRole | null;
  measure: string | null;
  autoFocus: boolean;
  onSave: (updates: ExtractionFieldUpdate) => void;
}

const SELECT_CLASS =
  'h-7 w-full rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Maps a question to a column of the analysis dataset (roadmap 5.11): a role
 * and a free-text measure. An empty choice clears the mapping (`null`);
 * `none` is its own, recorded choice ("not part of the analysis").
 */
export function AnalysisRoleControl({
  role,
  measure,
  autoFocus,
  onSave,
}: AnalysisRoleControlProps) {
  const measureText = useCommitText(measure ?? '', (next) =>
    onSave({measure: next === '' ? null : next}),
  );
  return (
    <>
      <Label htmlFor="inspector-field-analysis-role">
        {t('extraction', 'analysisRoleLabel')}
      </Label>
      <select
        id="inspector-field-analysis-role"
        value={role ?? ''}
        autoFocus={autoFocus}
        onChange={(e) =>
          onSave({
            analysis_role: e.target.value === '' ? null : (e.target.value as AnalysisRole),
          })
        }
        className={SELECT_CLASS}
      >
        <option value="">{t('extraction', 'analysisRoleUnmapped')}</option>
        {ANALYSIS_ROLES.map((value) => (
          <option key={value} value={value}>
            {roleLabel(value)}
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
        {...measureText}
        maxLength={ANALYSIS_MEASURE_MAX}
        aria-describedby="inspector-field-analysis-measure-hint"
        className="h-7 text-[13px]"
      />
      <p
        id="inspector-field-analysis-measure-hint"
        className="mt-[3px] text-[11px] text-muted-foreground"
      >
        {t('extraction', 'analysisMeasureHint')}
      </p>
    </>
  );
}
