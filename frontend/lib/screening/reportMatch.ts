/**
 * Which full-text report a picked PDF is, from its file name and its first page (`readFirstPage`). A wrong proposal
 * is worse than none, so each way asks for more than one sign where one can mislead:
 *
 * - The DOI or PMID that the PDF holds as its own, or that is in the file name, is enough.
 * - One on page 1 may be of a paper it cites: the title of the page has to be that of the same report.
 * - A title has to be the whole title, letter by letter, of one report alone that has no PDF, and no DOI may say
 *   otherwise. In a file name it may be cut at the end.
 * - A correction, a reply or a supplement carries the title and the DOI of another paper, and is matched by neither.
 *
 * Two reports that fit are both given, for the person to choose.
 */
import type {FirstPage, PageBlock} from '@/lib/pdfFirstPage';
import type {ScreeningRecordRow} from '@/services/screeningService';

type Report = Pick<ScreeningRecordRow, 'article_id' | 'title' | 'doi' | 'pmid' | 'publication_year' | 'first_author' | 'has_pdf'>;

/** Strongest first. */
const REASONS = ['doiStored', 'pmidStored', 'doiName', 'pmidName', 'doiPage', 'pmidPage', 'titlePage', 'titleName'] as const;
export type MatchReason = (typeof REASONS)[number];

export type ReportMatch =
  | {kind: 'matched'; articleId: string; why: MatchReason}
  | {kind: 'ambiguous'; articleIds: string[]}
  | {kind: 'unmatched'};

const GREEK: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', κ: 'kappa', λ: 'lambda', μ: 'mu', τ: 'tau', ω: 'omega',
};

/** Its words, in small letters without accents: the same whatever the font, the dashes or the spelling of β. */
function wordsOf(text: string): string[] {
  const plain = text
    // A title from PubMed or Zotero may keep the tags of its italics and its small letters.
    .replace(/<\/?(?:i|b|u|em|strong|italic|bold|sub|sup|sc|span)>/gi, '')
    .replace(/[™®©*†‡§¶]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[α-ω]/g, (letter) => GREEK[letter] ?? letter)
    .replace(/&/g, ' and ');
  return plain.match(/[\p{L}\p{N}]+/gu) ?? [];
}

const lettersOf = (text: string) => wordsOf(text).join('');

/** A shorter title, such as "Editorial", is not of one paper. */
const isLong = (words: string[]) => words.length >= 4 && words.join('').length >= 20;

const DOI_URL = /^(?:https?:\/\/)?(?:dx\.)?(?:doi\.org\/|doi:\s*)/;
const doiOf = (value: string | null | undefined) => value?.trim().toLowerCase().replace(DOI_URL, '').trim() || null;
const pmidOf = (value: string | null | undefined) => (value && /^\s*\d+\s*$/.test(value) ? value.trim() : null);

/** What a paper about another one is called. */
const ABOUT_ANOTHER =
  'addendum|comment|commentary|comments|correction|corrections|corrigend(?:um|a)|correspondence|discussion|editorial|editorials|errat(?:um|a)|expression of concern|letter|letters|reply|response|retracted|retraction';
/** What comes with a paper, under its title. */
const PART_OF_ONE =
  'analysis plan|appendi(?:x|ces)|clinicaltrials gov|lay summary|plain language summary|poster|press release|protocol|slides|supplemental|supplementary|supporting information';
const ABOUT_WORD = new RegExp(`\\b(?:${ABOUT_ANOTHER}|${PART_OF_ONE}|supp?l?\\d*|supplement|moesm\\d+|esm|mmc\\d+|s\\d{3})\\b`);
/** A line of a few words that says what kind of paper this is: "Author Correction", "In reply", "Study protocol". */
const ABOUT_LABEL = new RegExp(
  `^(?:(?:the|author|authors|publisher|s|in|study|invited|open access|research|brief|short|to|notice of|online) )*(?:${ABOUT_ANOTHER}|${PART_OF_ONE})(?: (?:to|the|editor|editors|notice|article|material|materials|open access|on|of|from|authors|author|data|file|methods|online|content))*$|^(?:abstract|oral|poster)(?: presentation)?(?: no| number)? [a-z]{0,2} ?\\d`,
);
/** Over a title, such a word is enough: "Clinical trial protocol, version 2.0". */
const PART_WORD = new RegExp(`\\b(?:${PART_OF_ONE})\\b`);

const spaced = (words: string[]) => ` ${words.join(' ')} `;
const holds = (words: string[], part: string[]) => part.length > 0 && spaced(words).includes(spaced(part));

/** One that says it is about another paper, where the report's own title does not. */
const isAbout = (words: string[], title: string[], test: RegExp) => {
  const found = test.exec(words.join(' '));
  return found !== null && !wordsOf(found[0]).every((word) => title.includes(word));
};

interface FileName {
  words: string[];
  /** All of it, for a PMID that is the whole name. */
  stem: string;
}

function nameOf(name: string): FileName {
  let stem = name.replace(/\.pdf$/i, '');
  // As a browser saves it from an address.
  if (/%[0-9a-f]{2}/i.test(stem)) stem = stem.replace(/%([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
  stem = stem.replace(/\s*\(\d{1,2}\)$/, '').trim();
  return {words: wordsOf(stem), stem};
}

/** What may stand in a name beside the identifier or the title, and says nothing of another paper. */
const IDLE_WORD = /^(?:\d{1,4}|al|article|copy|doi|download|et|final|full|fulltext|main|ocr|org|pdf|pmid|print|text|v\d+|version)$/;

/** Beside the identifier, the name has nothing but its own author, title and year: "_disclosures" is another file. */
function isNameOf({words}: FileName, part: string[], report: Report): boolean {
  const own = new Set([...wordsOf(report.first_author ?? ''), ...wordsOf(report.title)]);
  return spaced(words)
    .replace(spaced(part), ' ')
    .trim()
    .split(' ')
    .every((word) => word === '' || IDLE_WORD.test(word) || own.has(word));
}

/** The DOI, with its signs as any others, or only the part after its first slash where that is long enough to be its own. */
function isDoiInName(name: FileName, doi: string, report: Report): boolean {
  const own = doi.slice(doi.indexOf('/') + 1);
  const isOwn = lettersOf(own).length >= 8 && own.replace(/\D/g, '').length >= 4;
  const part = [wordsOf(doi), isOwn ? wordsOf(own) : [], isOwn ? [lettersOf(own)] : []].find((one) => holds(name.words, one));
  return part !== undefined && isNameOf(name, part, report);
}

const DATE = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
function isPmidInName(name: FileName, pmid: string, report: Report): boolean {
  if (name.stem === pmid) return pmid.length >= 7 && !DATE.test(pmid);
  const part = [['pmid', pmid], [`pmid${pmid}`]].find((one) => holds(name.words, one));
  return part !== undefined && isNameOf(name, part, report);
}

/** The whole title in the name, after an author and a year; or the start of it, where the name ends. */
function isTitleInName({words}: FileName, report: Report, title: string[]): boolean {
  const whole = title.join('');
  for (let at = 0; at <= Math.min(7, words.length - 4); at += 1) {
    const before = words.slice(0, at);
    const author = wordsOf(report.first_author ?? '');
    const year = before.filter((word) => /^(?:19|20)\d\d$/.test(word)).at(-1);
    if (year && report.publication_year && Math.abs(Number(year) - report.publication_year) > 1) continue;
    const isNamed = /^(?:19|20)\d\d$/.test(before.at(-1) ?? '');
    if (!isNamed && !before.every((word) => word.length <= 2 || /^\d+$/.test(word) || author.includes(word))) continue;
    const rest = words.slice(at);
    const cut = rest.join('');
    const after = rest.findIndex((_, index) => rest.slice(0, index + 1).join('') === whole);
    if (after >= 0 && rest.slice(after + 1).every((word) => IDLE_WORD.test(word))) return true;
    if (rest.length >= 5 && cut.length >= 30 && (cut.length >= 45 || cut.length >= 0.6 * whole.length) && whole.startsWith(cut)) return true;
  }
  return false;
}

/** The name of a journal may be larger than any title. */
const isJournal = (words: string[]) => words.length <= 10 && words.some((word) => /^(?:journal|annals|archives|proceedings)$/.test(word));

/** The size most of the page is written in. */
function bodySize(blocks: readonly PageBlock[]): number {
  const written = new Map<number, number>();
  for (const {size, whole} of blocks) written.set(size, (written.get(size) ?? 0) + whole.length);
  return [...written].sort(([, one], [, other]) => other - one)[0]?.[0] ?? 0;
}

/**
 * The texts on the page that may be its title, with where each starts: the largest of several words, in the upper
 * part, each with what stands right under it, as a second part is often smaller. Two of them that are not one title,
 * as on a page of abstracts, are none.
 */
function titlesOf(blocks: readonly PageBlock[]): Map<string, number> {
  const upper = blocks.filter((block) => block.top <= 0.6);
  // One line at the top may be the name of a journal, however large.
  const isTitle = (block: PageBlock) => {
    const words = wordsOf(block.text);
    return isLong(words) && !isJournal(words) && !(block.top < 0.12 && block.lines.length === 1);
  };
  const largest = Math.max(0, ...upper.filter(isTitle).map((block) => block.size));
  const isLargest = (block: PageBlock) => Math.abs(block.size - largest) <= 0.02 * largest;
  const isOwnSize = largest >= 1.1 * bodySize(blocks);
  const titles = new Map<string, number>();
  upper.forEach((block, at) => {
    if (block.size < 0.98 * largest) return;
    for (const count of [1, 2, 3]) {
      const parts = upper.slice(at, at + count);
      if (isOwnSize && blocks.some((other) => !parts.includes(other) && isLargest(other) && isTitle(other))) continue;
      for (const kind of ['text', 'whole'] as const) {
        const letters = lettersOf(parts.map((part) => part[kind]).join(' '));
        if (!titles.has(letters)) titles.set(letters, block.top);
      }
    }
  });
  return titles;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
/** A DOI may go on in the next line. */
const isDoiOn = (text: string, doi: string) =>
  new RegExp(`(?<![\\w.])${[...doi].map(escaped).join('\\s?')}(?![a-z0-9]|[-./_(]\\w)`).test(text);

export function matchReport(fileName: string, page: FirstPage, reports: readonly Report[]): ReportMatch {
  const name = nameOf(fileName);
  const stored = {doi: doiOf(page.doi), pmid: pmidOf(page.pmid)};
  const text = page.blocks.map((block) => block.whole).join('\n').toLowerCase();
  const letters = lettersOf(text);
  const titles = titlesOf(page.blocks);
  const labels = page.blocks
    .filter((block) => block.top <= 0.6)
    .flatMap((block) => block.lines.map((line) => ({words: wordsOf(line), top: block.top})));
  const hasDoi = /\b10\.\d{4,9}\/\S/.test(text);
  const hasDoiInName = /^(?:doi )?10 \d{4,9} /.test(name.words.join(' '));

  const found = new Map<string, MatchReason>();
  const say = (report: Report, why: MatchReason) => {
    const known = found.get(report.article_id);
    if (!known || REASONS.indexOf(why) < REASONS.indexOf(known)) found.set(report.article_id, why);
  };

  for (const report of reports) {
    const doi = doiOf(report.doi);
    const pmid = pmidOf(report.pmid);
    const title = wordsOf(report.title);
    if (doi && doi === stored.doi) say(report, 'doiStored');
    if (pmid && pmid === stored.pmid) say(report, 'pmidStored');

    if (isAbout(name.words, title, ABOUT_WORD)) continue;
    const isInName = doi !== null && isDoiInName(name, doi, report);
    if (isInName) say(report, 'doiName');
    if (pmid && isPmidInName(name, pmid, report)) say(report, 'pmidName');

    const titleTop = titles.get(title.join('')) ?? 0;
    const isOfAnother = labels.some(
      ({words, top}) =>
        words.length <= 12 && (isAbout(words, title, ABOUT_LABEL) || (top < titleTop && isAbout(words, title, PART_WORD))),
    );
    if (!isLong(title) || isOfAnother) continue;
    const isOnPage = doi !== null && isDoiOn(text, doi);
    const isTitle = titles.has(title.join(''));
    if (isTitle && isOnPage) say(report, 'doiPage');
    if (isTitle && pmid && new RegExp(`pmid\\s*[:#]?\\s*${pmid}(?!\\d)`).test(text)) say(report, 'pmidPage');

    // Another paper may have the same title: an abstract of a congress, a preprint.
    const isOther =
      (stored.pmid !== null && pmid !== null && stored.pmid !== pmid) ||
      (doi !== null && ((stored.doi !== null && stored.doi !== doi) || (hasDoi && !isOnPage) || (hasDoiInName && !isInName)));
    if (isOther) continue;
    if (isTitle) say(report, 'titlePage');
    const isReadable = letters.length >= 200;
    const starts = title.join('').slice(0, 25);
    if (isTitleInName(name, report, title) && (!isReadable || letters.includes(starts))) say(report, 'titleName');
  }

  const isByTitle = (id: string) => found.get(id) === 'titlePage' || found.get(id) === 'titleName';
  const reportOf = (id: string) => reports.find((report) => report.article_id === id)!;
  // Of two reports with one title, the DOI or PMID says which.
  const identified = [...found.keys()].filter((id) => !isByTitle(id)).map((id) => lettersOf(reportOf(id).title));
  const ids = [...found.keys()].filter((id) => !isByTitle(id) || !identified.includes(lettersOf(reportOf(id).title)));
  if (ids.length === 0) return {kind: 'unmatched'};
  if (ids.length > 1) return {kind: 'ambiguous', articleIds: ids};
  if (isByTitle(ids[0]) && reportOf(ids[0]).has_pdf) return {kind: 'unmatched'};
  return {kind: 'matched', articleId: ids[0], why: found.get(ids[0])!};
}
