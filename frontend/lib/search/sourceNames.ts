/** The source a database name of the protocol stands for. It never guesses: any name not listed is Other. */
import type {SearchSource} from '@/lib/search/sources';

const NAMES: readonly (readonly [SearchSource, readonly string[]])[] = [
  ['pubmed', ['pubmed', 'medline', 'medlinepubmed', 'pubmedmedline', 'medlineviapubmed']],
  ['embase', ['embase', 'embasecom']],
  [
    'central',
    [
      'cochrane',
      'cochranelibrary',
      'central',
      'cochranecentral',
      'cochranecentralregisterofcontrolledtrials',
      'cochranecentralregisterofcontrolledtrialscentral',
    ],
  ],
  ['wos', ['webofscience', 'webofsciencecorecollection', 'wos']],
  ['scopus', ['scopus']],
  ['lilacs', ['lilacs']],
  ['clinicaltrials', ['clinicaltrialsgov', 'clinicaltrials']],
  ['ictrp', ['ictrp', 'whoictrp']],
];

const SOURCE_OF = new Map(NAMES.flatMap(([source, names]) => names.map((name) => [name, source] as const)));

/**
 * The known sources that some words of a name stand for, in their order: `Embase (Ovid)` holds Embase.
 * A hint for a person to check, never what the name stands for.
 */
export function namesHeldIn(name: string): SearchSource[] {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const held = words.flatMap((_word, from) =>
    words.slice(from).flatMap((_last, more) => SOURCE_OF.get(words.slice(from, from + more + 1).join('')) ?? []),
  );
  return [...new Set(held)];
}

/** Platforms that sell the same databases with their own query language: never the source itself. */
const VENDOR = /ovid|ebsco|proquest/;

/** `label` is the trimmed name when the source is `other`, else `null`. */
export function sourceOfName(name: string): {source: SearchSource; label: string | null} {
  const plain = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const source = VENDOR.test(plain) ? undefined : SOURCE_OF.get(plain);
  return source ? {source, label: null} : {source: 'other', label: name.trim()};
}
