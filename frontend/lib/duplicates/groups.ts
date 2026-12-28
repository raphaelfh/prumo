/**
 * What the screen makes of a group of copies: which rows differ, which copies start
 * ticked and why one does not, and what `S` and `D` send and say.
 */
import {t} from '@/lib/copy';
import type {DuplicateAnswerCreate, DuplicateCopyRead, DuplicateGroupRead} from '@/services/duplicateGroupsService';

const FIELDS = [
  'title',
  'authors',
  'publication_year',
  'journal_title',
  'doi',
  'pmid',
  'abstract',
  'ingestion_source',
  'has_pdf',
] as const;

export type GroupField = (typeof FIELDS)[number];

/** A copy's tick as changed by hand; a copy that is not here was not touched. */
export type Ticks = ReadonlyMap<string, boolean>;

const comparable = (value: DuplicateCopyRead[GroupField]): string =>
  (Array.isArray(value) ? value.join('; ') : String(value ?? '')).trim().replace(/\s+/g, ' ').toLowerCase();

/** The fields that are not equal in all copies, in the order the table shows them. */
export function differingRows(copies: DuplicateCopyRead[]): GroupField[] {
  return FIELDS.filter((field) => new Set(copies.map((copy) => comparable(copy[field]))).size > 1);
}

/** The other fields: equal in all copies. */
export function equalRows(copies: DuplicateCopyRead[]): GroupField[] {
  const differing = differingRows(copies);
  return FIELDS.filter((field) => !differing.includes(field));
}

const SOURCE_LABEL = {
  pubmed: 'prismaSourcePubmed',
  clinicaltrials: 'prismaSourceClinicaltrials',
  zotero: 'prismaSourceZotero',
  ris: 'prismaSourceRis',
  manual: 'prismaSourceManual',
} as const;

/** A copy's ingestion source as the PRISMA panel words it; unknown → Manual. */
export function sourceLabel(source: string | null): string {
  const key = (source ?? 'manual').toLowerCase();
  return t('screening', key in SOURCE_LABEL ? SOURCE_LABEL[key as keyof typeof SOURCE_LABEL] : 'prismaSourceManual');
}

const startsTicked = (copy: DuplicateCopyRead) => copy.direct && !copy.told_apart;

export const isTicked = (copy: DuplicateCopyRead, ticks: Ticks) => ticks.get(copy.article_id) ?? startsTicked(copy);

/** A group of two has no ticks: the answer is about its one copy. */
export const isPair = (group: DuplicateGroupRead) => group.copies.length === 2 && group.more === 0;

export function answerFor(group: DuplicateGroupRead, ticks: Ticks, answer: 'same' | 'different'): DuplicateAnswerCreate {
  const [kept, ...others] = group.copies;
  const ids = (copies: DuplicateCopyRead[]) => copies.map((copy) => copy.article_id);
  const base = {version: group.version, kept_article_id: kept.article_id};
  if (answer === 'different') return {...base, same: [], different: ids(others)};
  if (isPair(group)) return {...base, same: ids(others), different: []};
  return {
    ...base,
    same: ids(others.filter((copy) => isTicked(copy, ticks))),
    different: ids(others.filter((copy) => ticks.get(copy.article_id) === false)),
  };
}

/** The words of the `S` button, whole: how many records go, and how many are asked next. */
export function sameLabel(group: DuplicateGroupRead, ticks: Ticks): string {
  const {label, more} = sameParts(group, ticks);
  return more ? `${label}. ${more}` : label;
}

/** The same words in two parts, for a button too narrow for both. */
export function sameParts(group: DuplicateGroupRead, ticks: Ticks): {label: string; more: string | null} {
  const {same, different} = answerFor(group, ticks, 'same');
  if (isPair(group) || same.length === 0) return {label: t('duplicates', 'sameRecord'), more: null};
  const label = t('duplicates', 'sameRecordRemove').replace('{{n}}', String(same.length));
  const sent = new Set([...same, ...different]);
  // The kept one and a copy told apart from it are not asked again once the copy that joined them goes.
  const asked = group.copies
    .slice(1)
    .filter((copy) => !sent.has(copy.article_id))
    .filter((copy) => !(copy.told_apart && copy.joined_through && same.includes(copy.joined_through.article_id)));
  const next = asked.length + group.more;
  return {label, more: next === 0 ? null : t('duplicates', 'moreToCompare').replace('{{n}}', String(next))};
}

/** A date as the screen words it: "3 Nov". */
export const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});

/** Why a copy starts unticked, or null when it starts ticked. `myName` words a ruling of one's own. */
export function whyUnticked(group: DuplicateGroupRead, copy: DuplicateCopyRead, myName?: string): string | null {
  const {told_apart: apart, joined_through: through} = copy;
  if (apart) {
    const date = shortDay(apart.at);
    if (!apart.by_name) return t('duplicates', 'whyMarkedDifferent').replace('{{date}}', date);
    if (apart.by_name === myName) return t('duplicates', 'whyYouSaidDifferent').replace('{{date}}', date);
    return t('duplicates', 'whySaidDifferent').replace('{{name}}', apart.by_name).replace('{{date}}', date);
  }
  if (copy.direct || !through) return null;
  if (through.removed) return t('duplicates', 'whyLooksLikeRemoved').replace('{{title}}', () => through.title);
  // Copies are numbered as shown, the kept one first.
  const at = group.copies.findIndex((other) => other.article_id === through.article_id);
  return at < 0
    ? t('duplicates', 'whyLooksLike').replace('{{title}}', () => through.title)
    : t('duplicates', 'whyLooksLikeCopy').replace('{{n}}', String(at + 1));
}

/** Matches that the fields shown make plain: the same or a similar value in both copies. */
const PLAIN_MATCHES = ['pmid', 'doi_title', 'title', 'doi_only', 'similar_title'];

/** Why a copy is offered when its fields do not show it, or null. A newer server may send a label unknown here. */
export function whyAlike({match_label: label}: DuplicateCopyRead): string | null {
  if (!label || PLAIN_MATCHES.includes(label)) return null;
  return t('duplicates', label === 'translated_title' ? 'whyTranslatedTitle' : 'whyMayBeCopy');
}

/** What an answer did and what is asked next, for the announcer. */
export function answerNews(removed: number, next: DuplicateGroupRead | undefined): string {
  const did = removed ? t('duplicates', 'newsRemoved').replace('{{n}}', String(removed)) : t('duplicates', 'newsSaved');
  if (!next) return did;
  const title = next.copies[0].title;
  const copies = String(next.copies.length + next.more);
  return `${did} ${t('duplicates', 'newsNext').replace('{{title}}', () => title).replace('{{n}}', copies)}`;
}
