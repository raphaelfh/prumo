/**
 * Has it been reviewed already? The search terms, where to search with them, and the line that says
 * when somebody did. Pure, and the one home of the link templates: nothing here asks any site.
 */
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';

export interface SearchSubject {
  condition: string;
  keywords: readonly string[];
}

export interface ReviewLink {
  id: 'pubmed' | 'edReviews' | 'osf' | 'prospero' | 'cochrane';
  href: string;
  /** `carried`: in the address. `copied`: the person pastes them. */
  terms: 'carried' | 'copied';
  /** What this link searches for, when it is not `searchTerms`. */
  only?: string;
}

/** Keywords past these are left out: the address and the search stay readable. */
const MOST_KEYWORDS = 8;

const plain = (text: string): string => text.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
const phrase = (text: string): string => `"${text}"`;

/** The condition and the keywords as they are searched: no blank one, none twice, ignoring case. */
function phrasesOf({condition, keywords}: SearchSubject): {condition: string; keywords: string[]} {
  const main = plain(condition);
  const seen = new Set([main.toLowerCase(), '']);
  const rest: string[] = [];
  for (const keyword of keywords.map(plain)) {
    if (seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    rest.push(phrase(keyword));
  }
  return {condition: main ? phrase(main) : '', keywords: rest.slice(0, MOST_KEYWORDS)};
}

/** What the links carry and the page shows; '' when there is nothing to search for. */
export function searchTerms(subject: SearchSubject): string {
  const {condition, keywords} = phrasesOf(subject);
  const any = keywords.join(' OR ');
  if (!condition || !any) return condition || any;
  // Brackets only where there is something to group against the condition.
  return `${condition} AND ${keywords.length > 1 ? `(${any})` : any}`;
}

export function reviewLinks(subject: SearchSubject, {scoping}: {scoping: boolean}): ReviewLink[] {
  const terms = searchTerms(subject);
  if (!terms) return [];
  const q = encodeURIComponent(terms);
  const {condition, keywords} = phrasesOf(subject);
  // OSF's search is not Boolean and wants every word: one phrase.
  const one = condition || keywords[0];
  // tab=3 is OSF's registrations.
  const osf: ReviewLink = {
    id: 'osf',
    href: `https://osf.io/search?search=${encodeURIComponent(one)}&tab=3`,
    terms: 'carried',
    ...(one === terms ? {} : {only: one}),
  };
  return [
    {id: 'pubmed', href: `https://pubmed.ncbi.nlm.nih.gov/?term=${q}&filter=pubt.systematicreview`, terms: 'carried'},
    {id: 'edReviews', href: `https://reviews.epistemonikos.org/en/search?query=${q}`, terms: 'carried'},
    ...(scoping ? [osf] : []),
    {id: 'prospero', href: 'https://www.crd.york.ac.uk/PROSPERO/search', terms: 'copied'},
    {id: 'cochrane', href: 'https://www.cochranelibrary.com/advanced-search', terms: 'copied'},
  ];
}

/**
 * The text with today's check after it, and where the person writes. Only the date and the terms are
 * filled in: where they looked and what they found are theirs. Line breaks come out as LF, as a
 * textarea counts them, so that the cursor is an offset into it.
 */
export function withTodaysCheck(text: string, terms: string, today: Date): {text: string; cursor: number} {
  // The person's own day, written in English.
  const date = today.toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric'});
  const before = text.trim() ? `${text.replace(/\r\n?/g, '\n').trimEnd()}\n\n` : '';
  const head = `${before}${fillCopy(t('protocolFrames', 'checkWhen'), {date, terms})}\n${t('protocolFrames', 'checkWhere')}`;
  return {text: `${head}\n${t('protocolFrames', 'checkFound')}`, cursor: head.length};
}
