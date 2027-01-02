/** Where the query is in a field that may also hold a header and notes. */
import {readTag} from './tags';

export interface Found {
  /** From the first line of the query to the last. */
  lines: string[];
  /** The lines are a numbered list, as a search history is. */
  numbered: boolean;
  notesLeft: boolean;
  /** A line that may be a note or an exclusion: "Not validated". Read either way it could be wrong, so it is an error. */
  unclear: string | null;
}

/** What a person writes over a query. */
const TITLES =
  'pubmed|medline|pubmed \\(medline\\)|medline \\(pubmed\\)|medline via pubmed|' +
  'search|search strategy|pubmed search|pubmed strategy|pubmed search strategy|medline search strategy';
const TITLE = new RegExp(`^(?:${TITLES}) *:?$`, 'i');
const TITLE_BEFORE = new RegExp(`^(?:${TITLES}) *: *(?=\\S)`, 'i');
/** A stop at the end of a word: the line is of a note. */
const SENTENCE = /[.;:!?](?: |$)/;
/** The sign a list puts before a line; the number of a search history is not one. */
const BULLET = /^(?:[•▪◦‣●○■·]|[^\p{L}\p{N}\s()"[\]⟦⟧:/]+ )+ */u;
const BRACKETS = /\[([^[\]]*)\]/g;
const QUOTED_BESIDE_OPERATOR = /"[^"]*"[ )]*(?:and|or|not)\b|\b(?:and|or|not)[ (]*"/i;
const OPERATOR_ALONE = /^[ ()]*(?:and|or|not)[ ()]*$/i;
/** Not in capitals it may begin a sentence instead: see `isDoubtful`. */
const OPERATOR_FIRST = /^[ )]*(?:and|AND|or|OR|not|NOT)\b/;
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
  return {depth, lowest, quoteOpen, operatorFirst: isDoubtful(line) ? hasQuerySigns(line) : OPERATOR_FIRST.test(line), operatorLast: OPERATOR_LAST.test(line)};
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
const isInParentheses = (line: string) => /^\(.*\)\.?$/.test(line) && ANY_OPERATOR.test(line);

const isFewWords = (line: string) => line.split(' ').length <= 5 && !SENTENCE.test(line);

/** "NOT statin", "NOT (letter OR comment)". */
function isExclusion(line: string): boolean {
  const rest = /^NOT\b *(.*)$/.exec(line)?.[1];
  return rest !== undefined && (isFewWords(line) || isInParentheses(rest));
}

/** "Not validated", "and finished": an operator and more on the line, which may be of the query or of a note. */
const isDoubtful = (line: string) => /^(?:And|Or|Not|and|not)\b./.test(line);

/** Of a doubtful line, "Not (letter or comment)" or "and statin[tiab]": what follows the operator looks like a query. */
function hasQuerySigns(line: string): boolean {
  if (hasTag(line) || isInParentheses(line.replace(/^\w+ */, ''))) return true;
  return /["()]|#\d/.test(line) && (/^[an]/.test(line) || !SENTENCE.test(line));
}

const startsWithWord = (line: string) => /^[^\s()"[\]]/.test(line) && numberedLine(line) === null;
const isNoSentence = (line: string) => isFewWords(line) || (ANY_OPERATOR.test(line) && !SENTENCE.test(line));

/** `above` may hold the first half of the phrase that the query begins with, in `below`. */
const isCutAbove = (above: Line, below: Line) =>
  below.row === above.row + 1 && startsWithWord(below.text) && isNoSentence(above.text) && !TITLE.test(above.text);

/** `below` may hold the second half of the phrase that the query ends with, in `above`. */
const isCutBelow = (above: Line, below: Line) =>
  below.row === above.row + 1 && /[^\s()"[\]]$/.test(above.text) && startsWithWord(below.text) && isNoSentence(below.text);

interface Line {
  text: string;
  row: number;
}

/** The first line of the query without a title before it: `PubMed: statin[tiab]`. */
function withoutTitle(lines: Line[]): {lines: Line[]; at: number} {
  const first = lines.findIndex((line) => isOfQuery(line.text));
  const at = lines.findIndex((line, n) => n <= first && TITLE_BEFORE.test(line.text));
  return {lines: lines.map((line, n) => (n === at ? {...line, text: line.text.replace(TITLE_BEFORE, '')} : line)), at};
}

/** Null when no line is of a query. */
export function findQuery(text: string): Found | null {
  const rows = plainText(text)
    .split('\n')
    .map((line, row): Line => ({text: line.trim().replace(BULLET, ''), row}))
    .filter((line) => line.text !== '');
  const {lines: untitled, at: titled} = withoutTitle(rows);
  const lines = untitled.map((line) => line.text);
  const sure = lines.map(isOfQuery);
  if (!sure.includes(true)) return null;
  const numbered = lines.some((line, n) => sure[n] && numberedLine(line) !== null);
  const kept = lines.map(
    (line, n) =>
      sure[n] ||
      (isDoubtful(line)
        ? hasQuerySigns(line)
        : readsAsBlock(line) || isInParentheses(line) || isExclusion(line) ||
          (numbered && (numberedLine(line) !== null || /^[ (]*#\d/.test(line)))),
  );
  const [from, to] = grown(untitled, kept.indexOf(true), kept.lastIndexOf(true));
  let notes = from;
  while (notes > 0 && TITLE.test(lines[notes - 1])) notes -= 1;
  return {
    // A title is above the whole query or it is not one: inside, it stays, and the reader stops there.
    lines: (titled > from ? rows.map((line) => line.text) : lines).slice(from, to + 1),
    numbered,
    notesLeft: notes > 0 || to < lines.length - 1,
    unclear: lines.find((line, n) => !sure[n] && isDoubtful(line) && !hasQuerySigns(line) && !SENTENCE.test(line)) ?? null,
  };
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
  /** An operator ends the line above, titles between them left out. */
  const isAwaited = (n: number) => {
    let above = n;
    while (above >= 0 && TITLE.test(lines[above].text)) above -= 1;
    return above >= 0 && shapeOf(lines[above].text).operatorLast;
  };
  for (;;) {
    const before = from > 0 ? lines[from - 1] : null;
    const after = to < lines.length - 1 ? lines[to + 1] : null;
    if (after && (isOpen(shape) || shapeOf(after.text).operatorFirst || isCutBelow(lines[to], after))) {
      shape = joinShapes(shape, shapeOf(after.text));
      to += 1;
    } else if (before && (shape.lowest < 0 || shape.quoteOpen || shape.operatorFirst || isAwaited(from - 1) || isCutAbove(before, lines[from]))) {
      shape = joinShapes(shapeOf(before.text), shape);
      from -= 1;
    } else break;
  }
  const isClosed = (range: Shape) => !isOpen(range) && range.lowest === 0 && !range.operatorFirst;
  // A range that reads alone is not given back: the line it would lose is why it grew.
  return isClosed(shape) || isClosed(own) ? [from, to] : [first, last];
}
