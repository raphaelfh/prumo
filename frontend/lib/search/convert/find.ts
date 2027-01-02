/** Where the query is in a field that may also hold a header and notes. */
import {readTag} from './tags';

export interface Found {
  /** From the first line of the query to the last. */
  lines: string[];
  /** The lines are a numbered list, as a search history is. */
  numbered: boolean;
  notesLeft: boolean;
}

/** With a colon, or alone on its line. */
const HEADER = /^ *pubmed(?: strategy)? *(?::|$) */im;
/** The sign a list puts before a line; the number of a search history is not one. */
const BULLET = /^(?:[•▪◦‣●○■·]|[^\p{L}\p{N}\s()"[\]⟦⟧:/]+ )+ */u;
const BRACKETS = /\[([^[\]]*)\]/g;
const QUOTED_BESIDE_OPERATOR = /"[^"]*"[ )]*(?:and|or|not)\b|\b(?:and|or|not)[ (]*"/i;
const OPERATOR_ALONE = /^[ ()]*(?:and|or|not)[ ()]*$/i;
/** "Not" with one capital begins a sentence of a note more often than a line of a query: see `isExclusion`. */
const OPERATOR_FIRST = /^[ )]*(?:and|And|AND|or|Or|OR|not|NOT)\b/;
const ANY_OPERATOR = /\b(?:and|or|not)\b/i;
const OPERATOR_LAST = /\b(?:and|or|not)[ (]*$/i;
const NUMBERED = /^ *(?:#(\d+)[.:)]?|(\d+)[.:)])(?: (.*))?$/;

/** Straight quotes, plain spaces and `\n`, whatever the text was pasted from. */
export function plainText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[“”„‟″«»＂]/g, '"')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[\u2010\u2011]/g, '-');
}

/** The number a line of a list begins with, and what follows it; null for any other line, `#1 AND #2` among them. */
export function numberedLine(line: string): {number: string; text: string} | null {
  const [, hash, plain, text = ''] = NUMBERED.exec(line) ?? [];
  const number = hash ?? plain;
  return number === undefined || /^(?:and|or|not)\b/i.test(text) ? null : {number, text};
}

/** What a line leaves open: brackets, a quote, an operator. Two shapes add up to the shape of the two lines. */
export interface Shape {
  /** Parentheses opened less closed, and the lowest that count gets. */
  depth: number;
  lowest: number;
  quoteOpen: boolean;
  operatorFirst: boolean;
  operatorLast: boolean;
}

export function shapeOf(line: string): Shape {
  let depth = 0;
  let lowest = 0;
  for (const char of line.replace(/"[^"]*"/g, '')) {
    if (char === '(') depth += 1;
    else if (char === ')') lowest = Math.min(lowest, (depth -= 1));
  }
  const quoteOpen = line.split('"').length % 2 === 0;
  return {depth, lowest, quoteOpen, operatorFirst: OPERATOR_FIRST.test(line), operatorLast: OPERATOR_LAST.test(line)};
}

export const joinShapes = (a: Shape, b: Shape): Shape => ({
  depth: a.depth + b.depth,
  lowest: Math.min(a.lowest, a.depth + b.lowest),
  quoteOpen: a.quoteOpen !== b.quoteOpen,
  operatorFirst: a.operatorFirst,
  operatorLast: b.operatorLast,
});

/** Something after this text is still missing. */
export const isOpen = ({depth, lowest, quoteOpen, operatorLast}: Shape) => depth > lowest || quoteOpen || operatorLast;

/** A bracket with a letter: an unknown tag is part of the query, and its error; "[12]" is a reference in a note. */
const hasTag = (line: string) =>
  [...line.matchAll(BRACKETS)].some(([, inside]) => readTag(inside) !== null || /\p{L}/u.test(inside));

const isOfQuery = (line: string) => hasTag(line) || QUOTED_BESIDE_OPERATOR.test(line) || OPERATOR_ALONE.test(line);

/** A few words on each side of operators in capitals: a block whose words have no tag, not a sentence. */
function readsAsBlock(line: string): boolean {
  const parts = line.split(/\b(?:AND|OR|NOT)\b/);
  return parts.length > 1 && parts.every((part) => /^[ (]*[^ ()]+(?: [^ ()]+){0,2}[ )]*$/.test(part));
}

/** In parentheses, with an operator: a block, in capitals or not. */
const isInParentheses = (line: string) => /^\(.*\)$/.test(line) && ANY_OPERATOR.test(line);

const isFewWords = (line: string) => line.split(' ').length <= 5 && !/[.;:!?](?: |$)/.test(line);

/** "Not statin", "Not (letter or comment)"; a longer text or a sentence that begins with "Not" is a note. */
function isExclusion(line: string): boolean {
  const rest = /^not\b *(.*)$/i.exec(line)?.[1];
  return rest !== undefined && (isFewWords(line) || isInParentheses(rest));
}

/** `above` may be the first half of the phrase `below` begins with: both have words alone where they meet. */
const mayBreakPhrase = (above: Line, below: Line) =>
  below.row === above.row + 1 && /[^\s()"[\]]$/.test(above.text) && /^[^\s()"[\]]/.test(below.text);

interface Line {
  text: string;
  row: number;
}

/** Null when no line is of a query. */
export function findQuery(text: string): Found | null {
  const rows = plainText(text)
    .replace(HEADER, '')
    .split('\n')
    .map((line, row): Line => ({text: line.trim().replace(BULLET, ''), row}))
    .filter((line) => line.text !== '');
  const lines = rows.map((line) => line.text);
  const sure = lines.map(isOfQuery);
  if (!sure.includes(true)) return null;
  const numbered = lines.some((line, n) => sure[n] && numberedLine(line) !== null);
  const kept = lines.map(
    (line, n) =>
      sure[n] || readsAsBlock(line) || isInParentheses(line) || isExclusion(line) ||
      (numbered && (numberedLine(line) !== null || /^[ (]*#\d/.test(line))),
  );
  const [from, to] = grown(rows, kept.indexOf(true), kept.lastIndexOf(true));
  return {lines: lines.slice(from, to + 1), numbered, notesLeft: from > 0 || to < lines.length - 1};
}

/**
 * The range with the lines beside it that the query cannot be read without: a term with no tag on a line
 * of its own is not a note, nor is the half of a phrase that a line break cut. When they do not close what the
 * range leaves open, the range as it was, whose error is nearer.
 */
function grown(lines: Line[], first: number, last: number): [number, number] {
  let from = first;
  let to = last;
  const own = lines.slice(from, to + 1).map((line) => shapeOf(line.text)).reduce(joinShapes);
  let shape = own;
  const cut = (n: number) => {
    const [above, below] = [lines[n], lines[n + 1]];
    return mayBreakPhrase(above, below) && isFewWords(n < first ? above.text : below.text);
  };
  for (;;) {
    const before = from > 0 ? shapeOf(lines[from - 1].text) : null;
    const after = to < lines.length - 1 ? shapeOf(lines[to + 1].text) : null;
    if (after && (isOpen(shape) || after.operatorFirst || cut(to))) {
      shape = joinShapes(shape, after);
      to += 1;
    } else if (before && (shape.lowest < 0 || shape.quoteOpen || shape.operatorFirst || before.operatorLast || cut(from - 1))) {
      shape = joinShapes(before, shape);
      from -= 1;
    } else break;
  }
  const isClosed = (range: Shape) => !isOpen(range) && range.lowest === 0 && !range.operatorFirst;
  // A range that reads alone is not given back: the line it would lose is why it grew.
  return isClosed(shape) || isClosed(own) ? [from, to] : [first, last];
}
