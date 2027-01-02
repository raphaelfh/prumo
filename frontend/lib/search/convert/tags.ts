/** The field tags of PubMed: the ones another site can express, and the ones that can only be marked. */

export type Field = 'tiab' | 'ti' | 'ab' | 'ot' | 'mh';
export type Tag = 'marked' | {field: Field; explode: boolean; major: boolean; near?: number};

const names = (text: string) => text.split('|');

const WORDS: [Field, string[]][] = [
  ['tiab', names('tiab|title/abstract|tw|text word|text words|all|all fields')],
  ['ti', names('ti|title')],
  ['ab', names('ab|abstract')],
  ['ot', names('ot|other term|other terms')],
];
const FIELDS = new Map(WORDS.flatMap(([field, tags]) => tags.map((tag) => [tag, field] as const)));
const HEADING = new Set(names('mh|mesh|mesh term|mesh terms'));
const MAJOR = new Set(names('majr|mesh major topic'));

/** As `plain` writes them: no space beside a hyphen, a slash or a colon. */
const MARKED = new Set(
  names(
    'dp|pdat|date-publication|publication date|epdat|electronic publication date|ppdat|print publication date|' +
      'edat|date-entry|entry date|crdt|date-create|create date|date-entrez|mhda|date-mesh|mesh date|' +
      'dcom|date-completion|completion date|lr|date-modification|modification date|' +
      'la|lang|language|pt|ptyp|publication type|sh|sh:noexp|subheading|subheadings|mesh subheading|mesh subheading:noexp|' +
      'nm|supplementary concept|substance name|rn|ec/rn number|pa|pharmacological action|' +
      'ad|affiliation|au|author|1au|first author|author-first|lastau|last author|author-last|fau|full author name|' +
      'auid|author identifier|author-identifier|cn|corporate author|author-corporate|ir|investigator|fir|full investigator name|' +
      'ed|editor|ps|personal name as subject|subject-personal name|' +
      'ta|jour|journal|jid|nlm unique id|is|issn|isbn|vi|volume|ip|issue|pg|pagination|pl|place of publication|pubn|publisher|book|' +
      'pmid|uid|pmc|pmcid|aid|article identifier|lid|location id|si|secondary source id|gr|grant number|grants and funding|' +
      'sb|subset|filter|cois|conflict of interest statements|tt|transliterated title',
  ),
);

const plain = (raw: string) => raw.toLowerCase().trim().replace(/\s+/g, ' ').replace(/ ?([-/:~]) ?/g, '$1');

/** What the text between two square brackets says; null when PubMed has no such tag. */
export function readTag(raw: string): Tag | null {
  const tag = plain(raw);
  if (MARKED.has(tag)) return 'marked';
  const [, name, near] = /^(.*?)(?::~(\d{1,4}))?$/.exec(tag) ?? [];
  if (near !== undefined) {
    if (name === 'ad' || name === 'affiliation') return 'marked';
    const field = FIELDS.get(name);
    // PubMed has proximity in the title, and in the title and abstract; not in the abstract alone or all fields.
    return field === 'ti' || name === 'tiab' || name === 'title/abstract' ? {...words(field ?? 'tiab'), near: Number(near)} : null;
  }
  const field = FIELDS.get(tag);
  if (field) return words(field);
  const heading = tag.replace(/:noexp$/, '');
  const major = MAJOR.has(heading);
  return major || HEADING.has(heading) ? {field: 'mh', explode: heading === tag, major} : null;
}

const words = (field: Field) => ({field, explode: false, major: false});
