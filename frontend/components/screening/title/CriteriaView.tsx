/**
 * The protocol's screening criteria, numbered as full text numbers its reasons: what the home shows
 * on a first visit, and the reading screen's panel view. On a record (`terms`) each lists its key
 * terms found in the open text, and a press lights them there. At full text the panel has
 * `ReasonQuestion` in its place.
 */
import {t} from '@/lib/copy';
import {criterionRows, type CriterionRow, type TermsInRecord} from '@/lib/screening/termMarks';
import {placesText} from '@/lib/screening/termTexts';
import {cn} from '@/lib/utils';

import {AlsoUnderlined, FoundTerms} from '../terms/FoundTerms';
import {CRITERION_BUTTON, CRITERION_ROW} from './criterionRow';

export interface ScreeningCriteria {
  inclusion: string[];
  exclusion: string[];
}

export interface CriteriaTerms {
  /** Null until they are read. */
  found: TermsInRecord | null;
  isUnread: boolean;
  /** The criterion whose words are lit. */
  lit: CriterionRow | null;
  onCriterion: (number: number) => void;
}

const GROUPS = [
  ['include', 'criteriaInclusion'],
  ['exclude', 'criteriaExclusion'],
] as const;

export function CriteriaView({criteria, terms}: {criteria: ScreeningCriteria; terms?: CriteriaTerms}) {
  const rows = criterionRows(criteria);
  if (rows.length === 0) {
    return <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'noCriteria')}</p>;
  }
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      {GROUPS.map(([side, title]) => {
        const ofSide = rows.filter((row) => row.side === side);
        return ofSide.length === 0 ? null : (
          <section key={side} className="flex flex-col gap-1">
            <h2 className="px-2 font-semibold text-foreground">{t('screening', title)}</h2>
            <ul className="flex flex-col gap-0.5 wrap-anywhere">
              {ofSide.map((row) => (
                <li key={row.text}>
                  <Row row={row} terms={terms} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {terms?.found && <AlsoUnderlined terms={terms.found.others} />}
    </div>
  );
}

function Row({row: {number, side, text}, terms}: {row: CriterionRow; terms?: CriteriaTerms}) {
  const content = (
    <>
      <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{number}</span>{' '}
      <span className="min-w-0 flex-1">{text}</span>
    </>
  );
  if (!terms) return <div className={CRITERION_ROW}>{content}</div>;
  const found = terms.found?.of(side, text) ?? null;
  const isLit = terms.lit?.side === side && terms.lit.text === text;
  const places = isLit ? placesText(found, terms.isUnread) : null;
  return (
    <>
      <button
        type="button"
        aria-pressed={isLit}
        onClick={() => terms.onCriterion(number)}
        className={cn(CRITERION_ROW, CRITERION_BUTTON, isLit && 'bg-muted')}
      >
        {content}
      </button>{' '}
      <div className="flex flex-col pb-1.5 pl-9 pr-2 leading-5 empty:hidden">
        {found && <FoundTerms terms={found.terms} />}{' '}
        {places && <p className="font-medium text-foreground">{places}</p>}
      </div>
    </>
  );
}
