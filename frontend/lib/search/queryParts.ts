/**
 * Which part of a query is which concept. This is not a renderer: the server's is
 * `backend/app/services/search/render/pubmed.py`. What is printed here is only looked for in the
 * server's text and then dropped; when the two differ, the query is plain.
 */
import type {Piece} from '@/lib/search/conceptWords';
import type {Concept, StrategyDocument, Term} from '@/lib/search/strategyDocument';

const AND = ' AND ';
const HUMANS = ') NOT ("Animals"[mh] NOT "Humans"[mh])';

function printed(term: Term): string {
  if (term.kind === 'mesh') return `"${term.heading}"[mh${term.narrower === false ? ':noexp' : ''}]`;
  if (term.kind === 'nearby') return `"${term.text}"[tiab:~0]`;
  const isBare = term.text.includes('*') && /^[\p{L}\p{N}*-]+$/u.test(term.text);
  return isBare ? `${term.text}[tiab]` : `"${term.text}"[tiab]`;
}

const printedConcept = ({terms}: Concept) => `(${[...new Set(terms.map(printed))].join(' OR ')})`;

/** `queryText` cut at its concepts, or `null` when they are not found with certainty. The pieces join to `queryText`. */
export function queryParts(document: StrategyDocument, queryText: string): Piece[] | null {
  if (document.mode !== 'blocks') return null;
  const concepts = document.concepts.filter(({terms}) => terms.length > 0);
  if (concepts.length === 0) return null;
  const texts = concepts.map(printedConcept);
  const core = texts.join(AND);
  const limits = document.limits ?? {};
  const hasLimit = Object.values(limits).some(Boolean);

  // Each opening bracket before the concepts is there for a limit. At most one holds: `core`
  // opens with one bracket, and none follows it.
  const start = [0, 1, 2].find((brackets) => {
    if (!queryText.startsWith('('.repeat(brackets) + core)) return false;
    const after = queryText.slice(brackets + core.length);
    if (brackets === 0) return after === '' && !hasLimit;
    if (brackets === 1) return hasLimit && (after.startsWith(`)${AND}`) || after.startsWith(') NOT ('));
    return Boolean(limits.humans) && after.startsWith(`)${AND}`) && after.endsWith(HUMANS);
  });
  if (start === undefined) return null;

  const pieces: Piece[] = [];
  let at = 0;
  const cutTo = (end: number, conceptId: string | null) => {
    if (end > at) pieces.push({text: queryText.slice(at, end), conceptId});
    at = end;
  };
  cutTo(start, null);
  concepts.forEach(({id}, n) => {
    if (n > 0) cutTo(at + AND.length, null);
    cutTo(at + texts[n].length, id);
  });
  cutTo(queryText.length, null);
  return pieces;
}
