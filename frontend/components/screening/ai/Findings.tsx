/**
 * What the AI found in one record, as Criteria draws it: beside each criterion its verdict, under it its
 * quotes, and after them the match, its place among the records read, and the AI's own words, folded.
 * Everything of the AI is drawn as text, in neutral colours. A verdict that speaks against the record is
 * bold, and says so to a screen reader.
 */
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import type {FoundCriterion} from '@/lib/screening/aiFindings';
import {count, unfitText, verdictWord} from '@/lib/screening/aiView';
import {cn} from '@/lib/utils';
import type {ScreeningAiFindingsRead, ScreeningAiResultRead} from '@/services/screeningAiService';

import {decisionLabel} from '../ScreeningParts';
import {CRITERION_BUTTON} from '../title/criterionRow';
import {Fold} from './Fold';
import {MatchFigure} from './MatchFigure';

export function Verdict({found: {verdict, isAgainst}}: {found: FoundCriterion}) {
  return (
    <span className="shrink-0">
      <span className={isAgainst ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
        {verdictWord(verdict)}
      </span>
      {isAgainst && <span className="sr-only">, {t('screeningAi', 'speaksAgainst')}</span>}
    </span>
  );
}

const QUOTE = 'block w-full border-l-2 border-border py-0.5 pl-2 text-left text-muted-foreground';

interface QuotesProps {
  found: FoundCriterion;
  lit: string | null;
  onQuote: (id: string) => void;
}

/** Words of the title or abstract light there; the others have no place to light. */
export function Quotes({found, lit, onQuote}: QuotesProps) {
  return found.quotes.map(({id, text, place}) =>
    place === null ? (
      <p key={id} className={QUOTE}>
        {text}
      </p>
    ) : (
      <button
        key={id}
        type="button"
        aria-pressed={id === lit}
        onClick={() => onQuote(id)}
        className={cn(QUOTE, CRITERION_BUTTON, 'rounded-r-md [@media(pointer:coarse)]:min-h-11', id === lit && 'bg-muted text-foreground')}
      >
        {text}
      </button>
    ),
  );
}

interface AboutMatchProps {
  found: ScreeningAiFindingsRead;
  /** Of an answered record: its side of the line, and why the findings do not fit the answer. */
  result?: ScreeningAiResultRead;
}

/** What the AI would answer, under AI first: words, in the colour of text. Nothing takes it over. */
function Suggestion({side}: {side: NonNullable<ScreeningAiFindingsRead['side']>}) {
  return (
    <p className="text-foreground">
      {side === 'unsure'
        ? t('screeningAi', 'unsure')
        : fill(t('screeningAi', 'suggests'), {answer: decisionLabel(side)})}
    </p>
  );
}

export function AboutMatch({found: {match, place, side, sentence, model, read_at: readAt}, result}: AboutMatchProps) {
  const why = unfitText(result?.unfit);
  return (
    <div className="flex flex-col gap-3 px-2 text-[13px] wrap-anywhere empty:hidden">
      {why && <p className="text-foreground">{why}</p>}
      {match !== null && match !== undefined && (
        <div>
          <p>
            <MatchFigure match={match} aboveLine={result?.above_line ?? null} isLarge />
          </p>
          <p className="text-xs text-muted-foreground">{t('screeningAi', 'means')}</p>
          {place && (
            <p className="text-foreground">
              {fill(t('screeningAi', 'place'), {percent: place.percent, n: count(place.read)})}
            </p>
          )}
        </div>
      )}
      {side && match !== null && match !== undefined && <Suggestion side={side} />}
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
