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

/** The server counts characters, and this text is counted in halves of some of them. */
function placeOf({source, text, start, end}: Quote, article: ScreeningAssignmentRead['article']): QuotePlace | null {
  if (start === null || end === null || (source !== 'title' && source !== 'abstract')) return null;
  const characters = [...(article[source] ?? '')];
  if (text === '' || characters.slice(start, end).join('') !== text) return null;
  const before = characters.slice(0, start).join('').length;
  return {source, start: before, end: before + text.length};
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
