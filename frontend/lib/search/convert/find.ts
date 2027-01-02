/** Where the query is in a field that may also hold a header and notes. */
import {readTag} from './tags';

export interface Found {
  /** From the first line of the query to the last. */
  lines: string[];
  /** The lines are a numbered list, as a search history is. */
  numbered: boolean;
  notesLeft: boolean;
}

const HEADER = /^ *pubmed(?: strategy)? *: */im;
const BRACKETS = /\[([^[\]]*)\]/g;
const QUOTED_BESIDE_OPERATOR = /"[^"]*"[ )]*(?:and|or|not)\b|\b(?:and|or|not)[ (]*"/i;
const OPERATOR_ALONE = /^[ ()]*(?:and|or|not)[ ()]*$/i;
/** "Not" with one capital begins a sentence of a note more often than a line of a query. */
const OPERATOR_FIRST = /^[ )]*(?:and|And|AND|or|Or|OR|not|NOT)\b/;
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
  return number === undefined || OPERATOR_FIRST.test(text) ? null : {number, text};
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

/** Null when no line is of a query. */
export function findQuery(text: string): Found | null {
  const lines = plainText(text)
    .replace(HEADER, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const sure = lines.map(isOfQuery);
  if (!sure.includes(true)) return null;
  const numbered = lines.some((line, n) => sure[n] && numberedLine(line) !== null);
  const kept = lines.map((line, n) => sure[n] || readsAsBlock(line) || (numbered && (numberedLine(line) !== null || /^[ (]*#\d/.test(line))));
  const [from, to] = grown(lines, kept.indexOf(true), kept.lastIndexOf(true));
  return {lines: lines.slice(from, to + 1), numbered, notesLeft: from > 0 || to < lines.length - 1};
}

/**
 * The range with the lines beside it that the query cannot be read without: a term with no tag on a line
 * of its own is not a note. When they do not close what is open, the range as it was, whose error is nearer.
 */
function grown(lines: string[], first: number, last: number): [number, number] {
  let from = first;
  let to = last;
  let shape = lines.slice(from, to + 1).map(shapeOf).reduce(joinShapes);
  for (;;) {
    const before = from > 0 ? shapeOf(lines[from - 1]) : null;
    const after = to < lines.length - 1 ? shapeOf(lines[to + 1]) : null;
    if (after && (isOpen(shape) || after.operatorFirst)) {
      shape = joinShapes(shape, after);
      to += 1;
    } else if (before && (shape.lowest < 0 || shape.quoteOpen || shape.operatorFirst || before.operatorLast)) {
      shape = joinShapes(before, shape);
      from -= 1;
    } else break;
  }
  const closed = !isOpen(shape) && shape.lowest === 0 && !shape.operatorFirst;
  return closed ? [from, to] : [first, last];
}
