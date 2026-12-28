/**
 * What the AI found in one record: each criterion with its verdict and quotes, the match, its place among
 * the records read, and the AI's own words, folded. Everything of the AI is drawn as text, in neutral
 * colours. A verdict that speaks against the record is bold, and says so to a screen reader.
 */
import {Fragment} from 'react';

import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {count, resultState, verdictWord} from '@/lib/screening/aiView';
import {cn} from '@/lib/utils';
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';

import {CRITERION_BUTTON} from '../title/criterionRow';
import {Fold} from './Fold';

type Finding = ScreeningAiFindingsRead['findings'][number];
type Quote = Finding['quotes'][number];

export interface QuotePlace {
  source: Quote['source'];
  start: number;
  end: number;
}

interface FindingsProps {
  found: ScreeningAiFindingsRead;
  /** Light the words of a quote in the text. */
  onQuote: (place: QuotePlace) => void;
}

const GROUPS = [
  ['inclusion', 'criteriaInclusion'],
  ['exclusion', 'criteriaExclusion'],
] as const;

export function Findings({found, onQuote}: FindingsProps) {
  if (found.state === 'hidden') return null;
  const {match, place, sentence, model, read_at: readAt, findings} = found;
  const state = resultState(found);
  return (
    <div className="flex flex-col gap-3 text-[13px] wrap-anywhere">
      {state && <p className="text-foreground">{state}</p>}
      {GROUPS.map(([kind, title]) => {
        const ofKind = findings.filter((finding) => finding.kind === kind);
        return ofKind.length === 0 ? null : (
          <section key={kind} aria-label={t('screening', title)} className="flex flex-col gap-1">
            <h3 className="font-semibold text-foreground">{t('screening', title)}</h3>
            <ul className="flex flex-col gap-2">
              {ofKind.map((finding) => (
                <li key={finding.text}>
                  <FindingRow finding={finding} onQuote={onQuote} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {match !== null && match !== undefined && (
        <div>
          <p className="text-foreground">
            {t('screeningAi', 'title')} <span className="font-semibold tabular-nums">{match}</span>
          </p>
          <p className="text-xs text-muted-foreground">{t('screeningAi', 'means')}</p>
          {place && (
            <p className="text-foreground">
              {fill(t('screeningAi', 'place'), {percent: place.percent, n: count(place.read)})}
            </p>
          )}
        </div>
      )}
      {sentence && (
        <Fold label={t('screeningAi', 'ownWords')}>
          <p className="select-text">{sentence}</p>
        </Fold>
      )}
      {model && (
        <p className="text-xs text-muted-foreground">
          {readAt ? `${model}, ${formatCalendarDate(readAt)}` : model}
        </p>
      )}
    </div>
  );
}

function FindingRow({finding, onQuote}: {finding: Finding; onQuote: FindingsProps['onQuote']}) {
  const {text, verdict, speaks_against: against, quotes} = finding;
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-foreground">{text}</span>{' '}
        <span className="shrink-0">
          <span className={against ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
            {verdictWord(verdict)}
          </span>
          {against && <span className="sr-only">, {t('screeningAi', 'speaksAgainst')}</span>}
        </span>
      </div>
      {quotes.map((quote, at) => (
        // Two quotes of one criterion may be the same words; the list is never reordered.
        <Fragment key={at}>
          <QuoteLine quote={quote} onQuote={onQuote} />
        </Fragment>
      ))}
    </>
  );
}

const QUOTE = 'block w-full border-l-2 border-border py-0.5 pl-2 text-left text-muted-foreground';

/** Words of the title or abstract light there; a line of the details has no place to light. */
function QuoteLine({quote: {source, text, start, end}, onQuote}: {quote: Quote; onQuote: FindingsProps['onQuote']}) {
  if (start === null || end === null) return <p className={QUOTE}>{text}</p>;
  return (
    <button
      type="button"
      onClick={() => onQuote({source, start, end})}
      className={cn(QUOTE, CRITERION_BUTTON, '[@media(pointer:coarse)]:min-h-11')}
    >
      {text}
    </button>
  );
}
