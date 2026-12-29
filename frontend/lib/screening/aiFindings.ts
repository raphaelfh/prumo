/** What the AI found on each criterion of one record, with the place of its quotes in the text on the screen. */
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import type {CriterionSide} from './termMarks';

type Finding = ScreeningAiFindingsRead['findings'][number];
type Quote = Finding['quotes'][number];

export interface QuotePlace {
  source: 'title' | 'abstract';
  start: number;
  end: number;
}

export interface FoundQuote {
  /** Of this record alone. */
  id: string;
  text: string;
  /** Null where it has no place in the text as it is now. */
  place: QuotePlace | null;
}

export interface FoundCriterion {
  side: CriterionSide;
  text: string;
  verdict: Finding['verdict'];
  isAgainst: boolean;
  quotes: FoundQuote[];
}

/** The server counts in UTF-16, as a string here does. */
function placeOf({source, text, start, end}: Quote, article: ScreeningAssignmentRead['article']): QuotePlace | null {
  if (start === null || end === null || (source !== 'title' && source !== 'abstract')) return null;
  return text !== '' && article[source]?.slice(start, end) === text ? {source, start, end} : null;
}

export function foundCriteria(
  findings: readonly Finding[],
  article: ScreeningAssignmentRead['article'],
): FoundCriterion[] {
  return findings.map(({kind, text, verdict, speaks_against: isAgainst, quotes}) => {
    const side = kind === 'inclusion' ? 'include' : 'exclude';
    return {
      side,
      text,
      verdict,
      isAgainst,
      quotes: quotes.map((quote, at) => ({
        id: `${side}\n${text}\n${at}`,
        text: quote.text,
        place: placeOf(quote, article),
      })),
    };
  });
}
