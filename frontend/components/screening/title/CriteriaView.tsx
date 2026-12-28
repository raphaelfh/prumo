/**
 * The protocol's screening criteria as plain lists: what the home shows on a first visit, and the
 * reading screen's panel view. At full text the panel has `ReasonQuestion` in its place.
 */
import {t} from '@/lib/copy';

export interface ScreeningCriteria {
  inclusion: string[];
  exclusion: string[];
}

const GROUPS = [
  ['inclusion', 'criteriaInclusion'],
  ['exclusion', 'criteriaExclusion'],
] as const;

export function CriteriaView({criteria}: {criteria: ScreeningCriteria}) {
  if (criteria.inclusion.length + criteria.exclusion.length === 0) {
    return <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'noCriteria')}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      {GROUPS.map(([side, title]) =>
        criteria[side].length === 0 ? null : (
          <section key={side} className="flex flex-col gap-1">
            <h2 className="text-[13px] font-semibold text-foreground">{t('screening', title)}</h2>
            <ul className="flex list-disc flex-col gap-0.5 pl-4 text-[13px] text-foreground wrap-anywhere">
              {criteria[side].map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}
