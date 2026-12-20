import {roleLabel} from '@/lib/analysis/roleLabel';
import {t} from '@/lib/copy';
import type {AnalysisPreview} from '@/services/extractionAnalysisService';

export type FacetKey = keyof AnalysisPreview['facets'];
export type FacetSelection = Record<FacetKey, string>;

/** Facet name to the analysis role whose label it carries. */
const FACETS: ReadonlyArray<{key: FacetKey; role: string}> = [
  {key: 'outcomes', role: 'outcome'},
  {key: 'timepoints', role: 'timepoint'},
  {key: 'models', role: 'model'},
  {key: 'cohorts', role: 'cohort'},
];

const SELECT_CLASS =
  'h-7 rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

/** Client-side filters over the rows already read; a choice never triggers a request. */
export function AnalysisFacets({facets, selection, onChange}: {
  facets: AnalysisPreview['facets'];
  selection: FacetSelection;
  onChange: (key: FacetKey, value: string) => void;
}) {
  const shown = FACETS.filter(({key}) => facets[key].length > 0);
  if (shown.length === 0) return null;
  return (
    <div role="group" aria-label={t('analysis', 'facetsLabel')} className="flex flex-wrap items-center gap-3">
      {shown.map(({key, role}) => {
        const id = `analysis-facet-${key}`;
        return (
          <div key={key} className="flex items-center gap-1.5">
            <label htmlFor={id} className="text-[12px] text-muted-foreground">{roleLabel(role)}</label>
            <select id={id} value={selection[key]} onChange={(e) => onChange(key, e.target.value)} className={SELECT_CLASS}>
              <option value="">{t('analysis', 'facetAll')}</option>
              {facets[key].map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </div>
        );
      })}
    </div>
  );
}
