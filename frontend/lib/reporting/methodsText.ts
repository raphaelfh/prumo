/**
 * The draft Methods paragraph, assembled only from the stored facts. A fact
 * with no stored row prints "not recorded"; nothing is estimated or invented.
 * Every figure is a PRISMA count or a count the same read returns, so the text
 * and the diagram cannot disagree. What waits is one number, so no sentence
 * tells a disagreement from a record still waiting for somebody.
 * The eligibility sentence also needs when screening began, from the protocol
 * read: it says when the history does not reach back that far.
 */
import {t} from '@/lib/copy';
import {formatCalendarDate, formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import type {MethodsFactsRead} from '@/services/reportingService';

export type MethodsFacts = MethodsFactsRead;

const BASIS_KEY = {
  pmid: 'basisPmid',
  doi: 'basisDoi',
  title: 'basisTitle',
  manual: 'basisManual',
  matched_at_import: 'basisMatchedAtImport',
} as const;

type Basis = keyof typeof BASIS_KEY;

function basisLabel(basis: string): string {
  return basis in BASIS_KEY ? t('reporting', BASIS_KEY[basis as Basis]) : basis;
}

/** The days the source was searched, as a clause after the count; empty when no search is logged. */
function searchedClause({first_searched_on: first, last_searched_on: last}: MethodsFacts['sources'][number]): string {
  if (!first || !last) return '';
  const clause =
    first === last
      ? fill(t('reporting', 'mSearched'), {date: formatCalendarDate(first)})
      : fill(t('reporting', 'mSearchedRange'), {from: formatCalendarDate(first), to: formatCalendarDate(last)});
  return `, ${clause}`;
}

/** Of a searched source, the records that no logged search found; an older server sends no such figure. */
function unsearchedClause(s: MethodsFacts['sources'][number]): string {
  const n = s.unsearched_count ?? 0;
  if (!s.first_searched_on || !s.last_searched_on || n === 0) return '';
  if (!s.first_unsearched_import || !s.last_unsearched_import) return fill(t('reporting', 'mUnsearchedUndated'), {n});
  const from = formatLocalDate(s.first_unsearched_import);
  const to = formatLocalDate(s.last_unsearched_import);
  const dates = from === to ? from : fill(t('reporting', 'mDateRange'), {from, to});
  return fill(t('reporting', 'mUnsearched'), {n, dates});
}

function sourceItem(s: MethodsFacts['sources'][number]): string {
  const source = prismaSourceLabel(s.source, s.label);
  const searched = searchedClause(s);
  const unsearched = unsearchedClause(s);
  if (!s.first_imported || !s.last_imported) {
    return fill(t('reporting', 'mSourceItemUndated'), {source, n: s.count, searched, unsearched});
  }
  // Imports are moments, so their days are the reader's own; a searched day is already a date.
  const from = formatLocalDate(s.first_imported);
  const to = formatLocalDate(s.last_imported);
  return from === to
    ? fill(t('reporting', 'mSourceItemDay'), {source, n: s.count, searched, date: from, unsearched})
    : fill(t('reporting', 'mSourceItem'), {source, n: s.count, searched, from, to, unsearched});
}

function reports(n: number): string {
  return n === 1 ? t('reporting', 'mReportsOne') : fill(t('reporting', 'mReports'), {n});
}

function sourcesLine(facts: MethodsFacts): string {
  return facts.sources.length === 0
    ? t('reporting', 'mSourcesNone')
    : fill(t('reporting', 'mSources'), {list: facts.sources.map(sourceItem).join('; ')});
}

function noRecordsItem(s: MethodsFacts['searches_without_records'][number]): string {
  const n = s.reported_count;
  const found =
    n === null
      ? t('reporting', 'mNoRecordsUnknown')
      : n === 1
        ? t('reporting', 'mNoRecordsCountOne')
        : fill(t('reporting', 'mNoRecordsCount'), {n});
  return fill(t('reporting', 'mNoRecordsItem'), {
    source: prismaSourceLabel(s.source, s.label),
    found,
    date: formatCalendarDate(s.searched_on),
    reason: s.reason ? fill(t('reporting', 'mNoRecordsReason'), {reason: s.reason}) : '',
  });
}

function noRecordsLines(facts: MethodsFacts): string[] {
  // An older server sends no such field.
  const searches = facts.searches_without_records ?? [];
  if (searches.length === 0) return [];
  return [fill(t('reporting', 'mNoRecords'), {list: searches.map(noRecordsItem).join('; ')})];
}

function dedupLine(facts: MethodsFacts): string {
  const removed = facts.counts.duplicates_removed;
  if (removed === 0) return t('reporting', 'mDedupNone');
  if (removed < 0 || facts.dedup_bases.length === 0) return t('reporting', 'mDedupUnrecorded');
  const bases = facts.dedup_bases
    .map((b) => fill(t('reporting', 'mBasis'), {basis: basisLabel(b.basis), n: b.count}))
    .join(', ');
  const line = fill(t('reporting', removed === 1 ? 'mDedupOne' : 'mDedup'), {n: removed, bases});
  // An older server sends neither figure: say no more than it knows.
  if (facts.duplicates_by_person === undefined) return line;
  // No version: no rule removed anything.
  if (facts.duplicate_rule_version === null) {
    const m = facts.duplicates_by_person;
    if (m === 0) return line;
    return `${line} ${fill(t('reporting', m === 1 ? 'mDedupByPersonOne' : 'mDedupByPerson'), {n: m})}`;
  }
  const byRule = fill(t('reporting', facts.duplicates_by_rule === 1 ? 'mDedupByRuleOne' : 'mDedupByRule'), {
    n: facts.duplicates_by_rule,
    v: facts.duplicate_rule_version,
    m: facts.duplicates_by_person,
  });
  return `${line} ${byRule}`;
}

type PhaseFacts = MethodsFacts['title_abstract'];

function records(n: number): string {
  return n === 1 ? t('reporting', 'mRecordsOne') : fill(t('reporting', 'mRecords'), {n});
}

function decidedSentence({decided_by_one: one, decided_by_two: two}: PhaseFacts): string | null {
  if (one > 0 && two > 0) return fill(t('reporting', 'mDecidedBoth'), {one: records(one), two});
  if (one > 0) return fill(t('reporting', 'mDecidedOne'), {one: records(one)});
  return two > 0 ? fill(t('reporting', 'mDecidedTwo'), {two: records(two)}) : null;
}

function waitingSentence({waiting}: PhaseFacts): string | null {
  if (waiting === 0) return null;
  return waiting === 1 ? t('reporting', 'mWaitingOne') : fill(t('reporting', 'mWaiting'), {n: waiting});
}

function settledSentence({settled_by_pair: pair, settled_by_other: other}: PhaseFacts): string | null {
  if (pair > 0 && other > 0) return fill(t('reporting', 'mSettledBoth'), {pair: records(pair), other});
  if (pair > 0) return fill(t('reporting', 'mSettledPair'), {pair: records(pair)});
  return other > 0 ? fill(t('reporting', 'mSettledOther'), {other: records(other)}) : null;
}

function decidedAgainSentence(facts: PhaseFacts): string | null {
  // An older server sends no such field.
  const n = facts.settled_after_merge ?? 0;
  if (n === 0) return null;
  return n === 1 ? t('reporting', 'mSettledAfterMergeOne') : fill(t('reporting', 'mSettledAfterMerge'), {n});
}

/** One paragraph per phase; a sentence whose figures are all zero is left out. */
function phaseLines(facts: PhaseFacts | undefined, opening: string, changed: string): string[] {
  // Half-done deploy: an older server sends no phase facts.
  if (!facts) return [];
  const counted = [
    decidedSentence(facts),
    waitingSentence(facts),
    settledSentence(facts),
    decidedAgainSentence(facts),
  ].filter((s) => s !== null);
  const dates = [...new Set(facts.choice_changes.map(formatCalendarDate))].join('; ');
  const sentences = [
    ...(counted.length > 0 ? [fill(opening, {text: counted.join(' ')})] : []),
    ...(dates ? [fill(changed, {dates})] : []),
  ];
  return sentences.length > 0 ? [sentences.join(' ')] : [];
}

const grouped = (n: number): string => n.toLocaleString('en-US');

function answers(n: number): string {
  return n === 1 ? t('reporting', 'mAnswersOne') : fill(t('reporting', 'mAnswers'), {n: grouped(n)});
}

function versionsText(versions: number[]): string {
  const last = versions[versions.length - 1];
  return versions.length === 1
    ? fill(t('reporting', 'mOrderVersion'), {v: last})
    : fill(t('reporting', 'mOrderVersions'), {list: versions.slice(0, -1).join(', '), last});
}

/** The order of the records at title and abstract. An older server sends no such field. */
function orderLines({sorting}: MethodsFacts): string[] {
  if (!sorting) return [];
  const {answers: all, sorted_answers: sorted, unrecorded, versions} = sorting;
  // Null together: two people decide and records wait, so the server holds the figures back.
  if (all === null || sorted === null || unrecorded === null || versions === null) {
    return [t('reporting', 'mOrderCouldBeSorted')];
  }
  if (all === 0) return [];
  const missing = unrecorded > 0 ? [fill(t('reporting', 'mOrderUnrecorded'), {answers: answers(unrecorded)})] : [];
  if (unrecorded === all) return missing;
  if (sorted === 0) return [[t('reporting', 'mOrderRandom'), ...missing].join(' ')];
  const brought = fill(t('reporting', sorted === 1 ? 'mOrderBroughtOne' : 'mOrderBrought'), {
    n: grouped(sorted),
    answers: answers(all),
  });
  const method = fill(t('reporting', 'mOrderSorted'), {versions: versionsText(versions), brought});
  return [[method, ...missing].join(' ')];
}

/** Null while a figure would tell of a colleague's work, and when there was none. An older server sends no such field. */
function termLines({term_suggestions: terms}: MethodsFacts): string[] {
  if (!terms) return [];
  const {suggested, used} = terms;
  return [
    [
      fill(t('reporting', suggested === 1 ? 'mTermsOne' : 'mTerms'), {n: grouped(suggested)}),
      fill(t('reporting', used === 1 ? 'mTermsUsedOne' : 'mTermsUsed'), {n: grouped(used)}),
    ].join(' '),
  ];
}

function eligibilityLines(facts: MethodsFacts, screeningBeganAt: string | null): string[] {
  const changes = facts.eligibility_changes_after_screening;
  // Null facts: screening has not begun. The caller holds the text back when the two reads disagree.
  if (changes === null || screeningBeganAt === null) return [];
  const from = changes.recorded_from;
  if (from === null) return [t('reporting', 'mEligibilityUnrecorded')];
  const late = Date.parse(from) > Date.parse(screeningBeganAt);
  const days = [...new Set(changes.dates.map(formatCalendarDate))].join('; ');
  const line =
    changes.count === 0
      ? t('reporting', late ? 'mEligibilityNoneRecorded' : 'mEligibilityNone')
      : fill(t('reporting', changes.count === 1 ? 'mEligibilityOne' : 'mEligibility'), {n: changes.count, dates: days});
  return [late ? `${line} ${fill(t('reporting', 'mEligibilityBefore'), {date: formatCalendarDate(from)})}` : line];
}

function retrievalLines(facts: MethodsFacts): string[] {
  const n = facts.reports_not_retrieved;
  const line =
    n === null
      ? t('reporting', 'mRetrievalUnrecorded')
      : n === 0
        ? t('reporting', 'mRetrievalAll')
        : fill(t('reporting', n === 1 ? 'mRetrievalOne' : 'mRetrieval'), {n});
  return facts.full_text_in_progress ? [line, t('reporting', 'mInProgress')] : [line];
}

function externalLines(facts: MethodsFacts): string[] {
  if (facts.external_groups.length === 0) return [];
  const list = facts.external_groups
    .map((g) =>
      fill(t('reporting', 'mExternalGroup'), {
        source: g.source,
        reports: reports(g.count),
        selected: g.selected_on ? fill(t('reporting', 'mSelectedOn'), {date: formatCalendarDate(g.selected_on)}) : '',
      }),
    )
    .join('; ');
  const n = facts.counts.externally_selected;
  return [fill(t('reporting', n === 1 ? 'mExternalOne' : 'mExternal'), {n, list})];
}

/** One sentence per model, which the server lists apart by whether the review question went with the request. */
function searchTermSentences(facts: MethodsFacts): string[] {
  const byModel = new Map<string, {offered: number; accepted: number}>();
  // An older server sends no such field.
  for (const {model, offered, accepted} of facts.search_term_suggestions ?? []) {
    const sum = byModel.get(model) ?? {offered: 0, accepted: 0};
    byModel.set(model, {offered: sum.offered + offered, accepted: sum.accepted + accepted});
  }
  return [...byModel].map(([model, {offered, accepted}]) =>
    offered === 0
      ? fill(t('reporting', 'mSearchTermsNone'), {model})
      : fill(t('reporting', accepted === 1 ? 'mSearchTermsOne' : 'mSearchTerms'), {model, accepted, offered}),
  );
}

/** What AI did for the search; nothing when no term was asked for. */
function aiLines(facts: MethodsFacts): string[] {
  const sentences = searchTermSentences(facts);
  return sentences.length > 0 ? [fill(t('reporting', 'mAi'), {text: sentences.join(' ')})] : [];
}

export function buildMethodsText(facts: MethodsFacts, screeningBeganAt: string | null): string {
  return [
    sourcesLine(facts),
    ...noRecordsLines(facts),
    ...(facts.every_search_has_query ? [t('reporting', 'mSearchReport')] : []),
    fill(t('reporting', 'mIdentified'), {n: facts.counts.identified_total}),
    dedupLine(facts),
    fill(t('reporting', 'mScreened'), {n: facts.counts.screened}),
    ...phaseLines(facts.title_abstract, t('reporting', 'mTitleAbstract'), t('reporting', 'mChangedTitleAbstract')),
    ...orderLines(facts),
    ...termLines(facts),
    ...phaseLines(facts.full_text, t('reporting', 'mFullText'), t('reporting', 'mChangedFullText')),
    ...eligibilityLines(facts, screeningBeganAt),
    ...retrievalLines(facts),
    ...externalLines(facts),
    ...aiLines(facts),
  ].join('\n');
}
