/** The tree of a PubMed query in the syntax of another site. What a site cannot say is a mark, never left out. */
import type {Node, Term} from './parse';

export type Target = 'embase' | 'central' | 'scopus' | 'wos' | 'lilacs';

const markOf = (original: string) => `⟦not converted: ${original}⟧`;

const BARE = /^[\p{L}\p{M}\p{N}*]+$/u;
const RESERVED = /^(?:and|or|not|near|next|same|adj|w|pre)$/i;
const inQuotes = (text: string, quote: string) =>
  BARE.test(text) && !RESERVED.test(text) ? text : `${quote}${text}${quote}`;

/** Wildcards and escapes of the other sites: punctuation, so a space, to PubMed. */
const withoutWildcards = (text: string) => text.replace(/[?$\\{}]/g, ' ').replace(/\s+/g, ' ').trim();

/** The word from its apostrophe on, truncated: `Crohn's` is `Crohn*`. */
const cutAtApostrophe = (word: string) => word.replace(/(^|[^\p{L}\p{M}\p{N}*])'+/gu, '$1').replace(/'[\p{L}\p{M}\p{N}'*]*/gu, '*');

/** The words one by one, for a site where quotes do not truncate. */
const wordsOf = (text: string) =>
  text
    .split(/[^\p{L}\p{M}\p{N}'*]+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .map((word) => inQuotes(word.includes('*') ? cutAtApostrophe(word) : word, '"'));

/** What goes in the field of a term. `compound`: more than one word or phrase, so it needs parentheses beside another. */
interface Inside {
  text: string;
  compound: boolean;
}

interface Site {
  not: string;
  /** Opens the field of a term: `TS=`. With `shares`, terms of one OR stand in one. */
  prefix?: (term: Term) => string;
  /** The prefix's parentheses stand around one term too. */
  always?: boolean;
  /** Closes the field of a term: `:ti,ab,kw`. */
  suffix?: (term: Term) => string;
  /** Null: the site cannot say it. */
  inside: (term: Term) => Inside | null;
  /** The converted term finds more than the original, or other records: under NOT it would remove wanted ones. */
  removesMore: (term: Term) => boolean;
}

const one = (text: string): Inside => ({text, compound: false});
const joined = (words: string[], operator: string): Inside => ({text: words.join(operator), compound: words.length > 1});

const SUFFIXES = {tiab: ':ti,ab,kw', ti: ':ti', ab: ':ab', ot: ':kw', mh: ''};

function embaseInside({field, words, near, explode, major}: Term): Inside | null {
  if (field === 'mh') {
    if (/['*]/.test(words)) return null;
    const heading = words.toLowerCase();
    const name = {animals: 'animal', humans: 'human'}[heading] ?? heading;
    const narrower = explode ? '/exp' : major ? '' : '/de';
    return one(`'${name}'${narrower}${major ? '/mj' : ''}`);
  }
  const text = cutAtApostrophe(withoutWildcards(words).toLowerCase());
  if (near === undefined) return one(inQuotes(text, "'"));
  return joined(text.split(' ').map((word) => inQuotes(word, "'")), ` NEAR/${near + 1} `);
}

function centralInside({field, words, near, explode, major}: Term): Inside | null {
  if (field === 'mh') return words.includes('*') ? null : one(`[mh ${explode ? '' : '^'}"${words}"${major ? ' [mj]' : ''}]`);
  const text = withoutWildcards(words);
  if (near !== undefined) return joined(wordsOf(text), ` NEAR/${near + 1} `);
  return text.includes('*') ? joined(wordsOf(text), ' NEXT ') : one(inQuotes(text, '"'));
}

function lilacsInside({field, words, near}: Term): Inside | null {
  if (field === 'mh') return words.includes('*') ? null : one(`"${words}"`);
  const text = withoutWildcards(words);
  return near !== undefined || text.includes('*') ? joined(wordsOf(text), ' AND ') : one(inQuotes(text, '"'));
}

/**
 * A heading as a person writes it: "Arthroplasty, Replacement" is "replacement arthroplasty". With more parts the
 * order is not known, and a phrase nobody writes finds nothing: each part is searched. Null for the two headings
 * nearly every record has and few say: as words they would narrow the search.
 */
function headingAsWords(heading: string): Inside | null {
  const name = withoutWildcards(heading.toLowerCase());
  if (name === 'humans' || name === 'animals') return null;
  const parts = name.split(/, +/);
  const phrases = parts.length > 2 ? parts : [parts.reverse().join(' ')];
  return joined(phrases.map((phrase) => inQuotes(phrase, '"')), ' AND ');
}

/** For a site with no headings. */
const wordsInside = (nearOperator: string) => ({field, words, near}: Term): Inside | null => {
  if (field === 'mh') return headingAsWords(words);
  const text = withoutWildcards(words);
  if (near === undefined) return one(inQuotes(text, '"'));
  return joined(text.split(' ').map((word) => inQuotes(word, '"')), ` ${nearOperator}/${near} `);
};

const isHeading = ({field}: Term) => field === 'mh';

const SITES: Record<Target, Site> = {
  embase: {
    not: ' NOT ',
    suffix: ({field}) => SUFFIXES[field],
    inside: embaseInside,
    removesMore: ({field, words}) => field !== 'mh' && words.includes("'"),
  },
  central: {
    not: ' NOT ',
    suffix: ({field}) => SUFFIXES[field],
    inside: centralInside,
    removesMore: ({field, words}) => field !== 'mh' && /'\S*\*/.test(words),
  },
  scopus: {
    not: ' AND NOT ',
    prefix: ({field}) => ({tiab: 'TITLE-ABS-KEY', ti: 'TITLE', ab: 'ABS', ot: 'AUTHKEY', mh: 'TITLE-ABS-KEY'})[field],
    always: true,
    inside: wordsInside('W'),
    removesMore: isHeading,
  },
  wos: {
    not: ' NOT ',
    prefix: ({field}) => ({tiab: 'TS=', ti: 'TI=', ab: 'AB=', ot: 'AK=', mh: 'TS='})[field],
    always: true,
    inside: wordsInside('NEAR'),
    removesMore: isHeading,
  },
  lilacs: {
    not: ' AND NOT ',
    prefix: ({field, major}) => ({tiab: 'tw:', ti: 'ti:', ab: 'ab:', ot: 'tw:', mh: major ? 'mj:' : 'mh:'})[field],
    inside: lilacsInside,
    removesMore: (term) =>
      term.field === 'ot' || (term.field !== 'mh' && (/'\S*\*/.test(term.words) || Boolean(lilacsInside(term)?.compound))),
  },
};

const parenthesised = ({text, compound}: Inside) => (compound ? `(${text})` : text);

/** As PubMed text, for a mark. */
function pubmed(node: Node): string {
  if (node.kind === 'term' || node.kind === 'mark') return node.original;
  return `(${node.items.map(pubmed).join(` ${node.kind.toUpperCase()} `)})`;
}

const someTerm = (node: Node, test: (term: Term) => boolean): boolean =>
  node.kind === 'term' ? test(node) : node.kind !== 'mark' && node.items.some((item) => someTerm(item, test));

export function render(node: Node, target: Target): string {
  const site = SITES[target];

  const inField = (prefix: string, insides: Inside[]) => {
    // Two terms may become the same words, as a heading and its own name do.
    const texts = [...new Set(insides.map(insides.length > 1 ? parenthesised : ({text}) => text))];
    const isOne = insides.length === 1 ? !insides[0].compound : texts.length === 1;
    return isOne && !site.always ? prefix + texts[0] : `${prefix}(${texts.join(' OR ')})`;
  };

  /** The items of an OR: those of one field together, at the place of the first. */
  function alternatives(items: Node[]): string[] {
    const fields = new Map<string, Inside[]>();
    const parts: (string | {prefix: string})[] = [];
    for (const item of items) {
      const inside = item.kind === 'term' && site.prefix ? site.inside(item) : null;
      if (item.kind !== 'term' || !site.prefix || !inside) {
        parts.push(printed(item));
        continue;
      }
      const prefix = site.prefix(item);
      const same = fields.get(prefix);
      if (same) same.push(inside);
      else {
        fields.set(prefix, [inside]);
        parts.push({prefix});
      }
    }
    return parts.map((part) => (typeof part === 'string' ? part : inField(part.prefix, fields.get(part.prefix) ?? [])));
  }

  /** As an item of a group: in parentheses when it holds an operator. */
  function printed(item: Node): string {
    const {text, compound} = print(item);
    return compound ? `(${text})` : text;
  }

  function print(item: Node): Inside {
    if (item.kind === 'mark') return one(markOf(item.original));
    if (item.kind === 'term') {
      const inside = site.inside(item);
      if (!inside) return one(markOf(item.original));
      return one(site.prefix ? inField(site.prefix(item), [inside]) : parenthesised(inside) + (site.suffix?.(item) ?? ''));
    }
    if (item.kind === 'or') return joined(alternatives(item.items), ' OR ');
    if (item.kind === 'and') return joined(item.items.map(printed), ' AND ');
    const [wanted, ...removed] = item.items;
    const safe = (part: Node) => (someTerm(part, site.removesMore) ? markOf(pubmed(part)) : printed(part));
    return joined([printed(wanted), ...removed.map(safe)], site.not);
  }

  return print(node).text;
}
