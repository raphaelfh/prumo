/** A PubMed query as a tree. PubMed reads AND, OR and NOT from left to right, none before another. */
import {findQuery, isOpen, joinShapes, numberedLine, plainText, shapeOf, type Found, type Shape} from './find';
import {readTag, type Field} from './tags';

export interface Term {
  kind: 'term';
  words: string;
  field: Field;
  explode: boolean;
  major: boolean;
  /** The words allowed between the two of `words`, in any order. */
  near?: number;
  original: string;
}
export interface Mark {
  kind: 'mark';
  original: string;
}
/** `not`: the first item without the others. An `or` holds no `or`, and an `and` no `and`. */
export interface Group {
  kind: 'or' | 'and' | 'not';
  items: Node[];
  depth: number;
  size: number;
}
export type Node = Term | Mark | Group;

/** The text cannot be read; `near` is where. */
export class Unreadable extends Error {
  constructor(readonly near: string) {
    super('Unreadable query');
  }
}

/** No person nests so deep; a deeper text would overflow the stack. */
const MAX_DEPTH = 200;
/** More than 50,000 characters hold, so only numbered lines that repeat each other get there. */
const MAX_TERMS = 30_000;
const NEAR_LENGTH = 40;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** The start of the first line of `text`. */
const excerpt = (text: string) => [...oneLine(text.slice(0, 200).trim().split('\n')[0])].slice(0, NEAR_LENGTH).join('').trim();

interface Token {
  kind: 'open' | 'close' | 'quoted' | 'tag' | 'operator' | 'line' | 'word';
  text: string;
  start: number;
  end: number;
}

const TOKEN = /\s+|[()]|"([^"]*)"|\[([^[\]]*)\]|[^\s()"[\]]+|[^]/y;
const LETTER = /[\p{L}\p{N}]/u;
/** `Asthma/`, `.ti,ab.` and `adj3` are of Ovid; `NEAR/3` and `W/3` of other sites. In PubMed they would be words. */
const OTHER_SYNTAX = /\/$|\.[a-z]{2,3}(?:,[a-z]{2,3})*\.$|^(?:adj|near\/?|next\/?|w\/|pre\/)\d+$/i;

function tokensOf(source: string): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(source); match; match = TOKEN.exec(source)) {
    const [raw, quoted, tag] = match;
    const start = match.index;
    if (!raw.trim()) continue;
    const add = (kind: Token['kind'], text = raw) => tokens.push({kind, text, start, end: start + raw.length});
    // A mark inside a mark could not be told from its end.
    if (raw === '"' || raw === '[' || raw === ']' || /[⟦⟧]/.test(raw)) throw new Unreadable(excerpt(source.slice(start)));
    const before = tokens[tokens.length - 1];
    if (quoted !== undefined) add('quoted', oneLine(quoted));
    else if (raw === '*' && before?.kind === 'quoted' && before.end === start) {
      before.text += '*';
      before.end += 1;
    }
    else if (tag !== undefined) add('tag', tag);
    else if (raw === '(') add('open');
    else if (raw === ')') add('close');
    else if (/^(?:and|or|not)$/i.test(raw)) add('operator', raw.toLowerCase());
    else if (/^#\d+$/.test(raw)) add('line', raw.slice(1));
    // A dash or a full stop is no word. A lone `*`, `/` or `:` may be a truncation, Ovid's or a range: it is read, or an error.
    else if (LETTER.test(raw) || /^[*/:]/.test(raw)) add('word');
  }
  return tokens;
}

/** `items` joined by `kind`, with no group inside one of the same kind. */
function group(kind: Group['kind'], items: Node[], fail: () => never): Node {
  if (items.length === 1) return items[0];
  const flat: Node[][] = [];
  let depth = 0;
  let size = 0;
  items.forEach((item, n) => {
    const merged = item.kind === kind && (kind !== 'not' || n === 0);
    flat.push(merged ? item.items : [item]);
    if ('depth' in item) depth = Math.max(depth, merged ? item.depth - 1 : item.depth);
    size += 'size' in item ? item.size : 1;
  });
  return depth >= MAX_DEPTH || size > MAX_TERMS ? fail() : {kind, items: flat.flat(), depth: depth + 1, size};
}

/** `lineOf` gives the query of a numbered line, null when there is none; without it a text has no such lines. */
function readQuery(source: string, lineOf?: (number: string) => Node | null): Node {
  const tokens = tokensOf(source);
  let at = 0;
  const fail = (start = tokens[at]?.start ?? 0): never => {
    throw new Unreadable(excerpt(source.slice(start)));
  };

  function expression(depth: number): Node {
    const start = tokens[at]?.start;
    let items = [operand(depth)];
    let kind: Group['kind'] | null = null;
    while (at < tokens.length && tokens[at].kind !== 'close') {
      const operator = tokens[at];
      if (operator.kind !== 'operator') fail();
      const next = tokens[at + 1]?.kind;
      if (next === undefined || next === 'close' || next === 'operator') fail();
      at += 1;
      const right = operand(depth);
      if (kind !== null && kind !== operator.text) items = [group(kind, items, () => fail(start))];
      kind = operator.text as Group['kind'];
      items.push(right);
    }
    return kind === null ? items[0] : group(kind, items, () => fail(start));
  }

  function operand(depth: number): Node {
    const token = tokens[at];
    if (!token) return fail(0);
    if (token.kind === 'line') {
      const line = lineOf?.(token.text) ?? fail();
      at += 1;
      return line;
    }
    if (token.kind === 'quoted' || token.kind === 'word') return term();
    if (token.kind !== 'open' || depth >= MAX_DEPTH) return fail();
    at += 1;
    if (tokens[at]?.kind === 'close') fail(token.start);
    const inside = expression(depth + 1);
    if (!tokens[at]) fail(token.start);
    at += 1;
    return inside;
  }

  /** One quoted phrase, or the words up to the next tag, operator, bracket or end of the line. */
  function phrase(): Token[] {
    const from = at;
    if (tokens[at]?.kind === 'quoted') at += 1;
    else {
      do at += 1;
      while (tokens[at]?.kind === 'word' && !source.slice(tokens[at - 1].end, tokens[at].start).includes('\n'));
    }
    return tokens.slice(from, at);
  }

  function tagOf(start: number) {
    const token = tokens[at];
    if (token?.kind !== 'tag') return null;
    at += 1;
    return readTag(token.text) ?? fail(start);
  }

  function term(): Node {
    const {start} = tokens[at];
    const marked = (): Mark => ({kind: 'mark', original: oneLine(source.slice(start, tokens[at - 1].end))});
    const words = phrase();
    const quoted = words[0].kind === 'quoted';
    const last = words[words.length - 1];
    const follows = tokens[at];
    const broken = follows && source.slice(last.end, follows.start).includes('\n');
    // A label on a line of its own ("Intervention") would become part of the phrase, or a term.
    if (!quoted && broken && !['operator', 'close', 'tag'].includes(follows.kind)) fail(start);
    const tag = tagOf(start);

    // `"2015"[dp] : "2020"[dp]`, with or without the first tag, is one range.
    const next = tokens[at];
    const colon = next?.kind === 'word' && next.text.startsWith(':');
    const split = !quoted && tag === null && next?.kind === 'quoted' && last.text.endsWith(':');
    if (colon || split) {
      if (next.text === ':') at += 1;
      const end = phrase();
      return (tag === null || tag === 'marked') && end.length > 0 && tagOf(start) === 'marked' ? marked() : fail(start);
    }
    if (tag === 'marked') return marked();

    const text = words.map((word) => word.text).join(' ');
    if (!LETTER.test(text)) fail(start);
    if (quoted) {
      // A quote that is missing makes the query between two terms look like a phrase.
      if ([...text.matchAll(/\[([^[\]]*)\]/g)].some(([, inside]) => readTag(inside) !== null)) fail(start);
    } else {
      if (words.some((word) => word.text === '*' || OTHER_SYNTAX.test(word.text) || word.text.endsWith(':'))) fail(start);
      if (tag === null) {
        if (words.length > 1) fail(words[1].start);
        if (/^\d[\d/]*:\d/.test(text) || (lineOf && /^\d+$/.test(text))) fail(start);
        if (text.toLowerCase() === 'hasabstract') return marked();
      }
    }
    const original = marked().original;
    const {near, ...rest} = tag ?? {field: 'tiab' as const, explode: false, major: false, near: undefined};
    if (rest.field === 'mh' && text.includes('/')) return marked();
    if (near === undefined) return {kind: 'term', words: text, ...rest, original};
    const apart = text.split(/[^\p{L}\p{M}\p{N}'*]+/u).filter((word) => LETTER.test(word));
    if (apart.length > 2) return marked();
    return {kind: 'term', words: apart.join(' '), ...rest, ...(apart.length === 2 && {near}), original};
  }

  const node = expression(0);
  return at < tokens.length ? fail() : node;
}

interface Entry {
  number: string | null;
  text: string;
  shape: Shape;
}

function entriesOf(lines: string[]): Entry[] {
  const entries: Entry[] = [];
  for (const line of lines) {
    const last = entries[entries.length - 1];
    const own = numberedLine(line);
    const shape = shapeOf(own?.text ?? line);
    const continues = last && (own ? !own.text && isOpen(last.shape) : !/^[ (]*#\d/.test(line) || isOpen(last.shape));
    if (continues) {
      last.text += `\n${line}`;
      last.shape = joinShapes(last.shape, shapeOf(line));
    } else entries.push({number: own?.number ?? null, text: own?.text ?? line, shape});
  }
  return entries;
}

/** The one query a numbered list is: the line no other refers to. A line that is left out is an error, as it would be lost. */
function readNumbered(lines: string[]): Node {
  const entries = entriesOf(lines);
  const fail = (entry: Entry): never => {
    throw new Unreadable(excerpt(entry.text) || `#${entry.number}`);
  };
  const byNumber = new Map<string, Entry>();
  for (const entry of entries) {
    if (entry.number === null) continue;
    if (byNumber.has(entry.number)) fail(entry);
    byNumber.set(entry.number, entry);
  }
  const nodes = new Map<Entry, Node | 'reading'>();
  const used = new Set<Entry>();
  const read = (entry: Entry, depth: number): Node | null => {
    const known = nodes.get(entry);
    if (known !== undefined) return known === 'reading' ? null : known;
    if (depth >= MAX_DEPTH || !entry.text.trim()) fail(entry);
    nodes.set(entry, 'reading');
    const node = readQuery(entry.text, (number) => {
      const other = byNumber.get(number);
      if (!other) return null;
      used.add(other);
      return read(other, depth + 1);
    });
    nodes.set(entry, node);
    return node;
  };
  for (const entry of entries) read(entry, 0);

  const rank = ({number}: Entry) => (number === null ? Infinity : Number(number));
  const ends = entries.filter((entry) => !used.has(entry)).sort((a, b) => rank(a) - rank(b));
  if (ends.length > 1) fail(ends[0]);
  return nodes.get(ends[0]) as Node;
}

/** The query in `text`, or an `Unreadable`. */
export function parse(text: string): {found: Found; node: Node} {
  const found = findQuery(text);
  if (!found) throw new Unreadable(excerpt(plainText(text).trim().split('\n')[0]));
  if (found.unclear !== null) throw new Unreadable(excerpt(found.unclear));
  return {found, node: found.numbered ? readNumbered(found.lines) : readQuery(found.lines.join('\n'))};
}
