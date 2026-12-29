/**
 * The protocol's screening criteria, numbered as full text numbers its reasons: what the home shows
 * on a first visit, and the reading screen's panel view. On a record (`terms`) each lists its key
 * terms found in the open text, and a press lights them there. With what the AI found (`findings`) each
 * has its verdict and quotes too. At full text the panel has `ReasonQuestion` in its place.
 */
import {t} from '@/lib/copy';
import type {FoundCriterion} from '@/lib/screening/aiFindings';
import {criterionRows, type CriterionRow, type TermsInRecord} from '@/lib/screening/termMarks';
import {placesText} from '@/lib/screening/termTexts';
import {cn} from '@/lib/utils';

import {Quotes, Verdict} from '../ai/Findings';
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

export interface CriteriaFindings {
  criteria: readonly FoundCriterion[];
  /** The id of the lit quote. */
  lit: string | null;
  onQuote: (id: string) => void;
}

const GROUPS = [
  ['include', 'criteriaInclusion'],
  ['exclude', 'criteriaExclusion'],
] as const;

interface CriteriaViewProps {
  criteria: ScreeningCriteria;
  terms?: CriteriaTerms;
  findings?: CriteriaFindings;
}

export function CriteriaView({criteria, terms, findings}: CriteriaViewProps) {
  const rows = criterionRows(criteria);
  if (rows.length === 0) {
    return <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'noCriteria')}</p>;
  }
  const of = ({side, text}: Pick<CriterionRow, 'side' | 'text'>) =>
    findings?.criteria.find((found) => found.side === side && found.text === text);
  // Read before the protocol changed: what it found on them is still what it found.
  const gone = findings?.criteria.filter((found) => !rows.some((row) => of(row) === found)) ?? [];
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
                  <Row row={row} terms={terms} found={of(row)} findings={findings} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {findings && gone.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="px-2 font-semibold text-foreground">{t('screeningRead', 'reasonsGone')}</h2>
          <ul className="flex flex-col gap-0.5 wrap-anywhere">
            {gone.map((found) => (
              <li key={`${found.side}:${found.text}`}>
                <div className={cn(CRITERION_ROW, 'pl-9')}>
                  <span className="min-w-0 flex-1">{found.text}</span> <Verdict found={found} />
                </div>
                <div className={UNDER_ROW}>
                  <Quotes found={found} lit={findings.lit} onQuote={findings.onQuote} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {terms?.found && <AlsoUnderlined terms={terms.found.others} />}
    </div>
  );
}

const UNDER_ROW = 'flex flex-col gap-1 pb-1.5 pl-9 pr-2 leading-5 empty:hidden';

interface RowProps {
  row: CriterionRow;
  terms?: CriteriaTerms;
  /** What the AI found on it. */
  found?: FoundCriterion;
  findings?: CriteriaFindings;
}

function Row({row: {number, side, text}, terms, found: finding, findings}: RowProps) {
  const content = (
    <>
      <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{number}</span>{' '}
      <span className="min-w-0 flex-1">{text}</span>
      {finding && (
        <>
          {' '}
          <Verdict found={finding} />
        </>
      )}
    </>
  );
  if (!terms) return <div className={CRITERION_ROW}>{content}</div>;
  const found = terms.found?.of(side, text) ?? null;
  const isLit = terms.lit?.side === side && terms.lit.text === text;
  const hasLitQuote = finding?.quotes.some(({id}) => id === findings?.lit) ?? false;
  const places = isLit ? placesText(found, terms.isUnread) : null;
  return (
    <>
      <button
        type="button"
        aria-pressed={isLit || hasLitQuote}
        onClick={() => terms.onCriterion(number)}
        className={cn(CRITERION_ROW, CRITERION_BUTTON, (isLit || hasLitQuote) && 'bg-muted')}
      >
        {content}
      </button>{' '}
      <div className={UNDER_ROW}>
        {finding && findings && <Quotes found={finding} lit={findings.lit} onQuote={findings.onQuote} />}{' '}
        {found && <FoundTerms terms={found.terms} />}{' '}
        {places && <p className="font-medium text-foreground">{places}</p>}
      </div>
    </>
  );
}
