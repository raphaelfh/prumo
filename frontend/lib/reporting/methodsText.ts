/**
 * The draft Methods paragraph, assembled only from the stored facts. A fact
 * with no stored row prints "not recorded"; nothing is estimated or invented.
 * Every figure is a PRISMA count or a count the same read returns, so the text
 * and the diagram cannot disagree. No pending or disagreement count is read.
 * The eligibility sentence also needs when screening began, from the protocol
 * read: it says when the history does not reach back that far.
 */
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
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

function sourceItem(s: MethodsFacts['sources'][number]): string {
  const source = prismaSourceLabel(s.source, s.label);
  const searched = searchedClause(s);
  if (!s.first_imported || !s.last_imported) {
    return fill(t('reporting', 'mSourceItemUndated'), {source, n: s.count, searched});
  }
  const sameDay = s.first_imported.slice(0, 10) === s.last_imported.slice(0, 10);
  return sameDay
    ? fill(t('reporting', 'mSourceItemDay'), {source, n: s.count, searched, date: formatCalendarDate(s.first_imported)})
    : fill(t('reporting', 'mSourceItem'), {
        source,
        n: s.count,
        searched,
        from: formatCalendarDate(s.first_imported),
        to: formatCalendarDate(s.last_imported),
      });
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
  // No version: no rule removed anything, and the bases say all there is.
  if (facts.duplicate_rule_version === null) return line;
  const byRule = fill(t('reporting', facts.duplicates_by_rule === 1 ? 'mDedupByRuleOne' : 'mDedupByRule'), {
    n: facts.duplicates_by_rule,
    v: facts.duplicate_rule_version,
    m: facts.duplicates_by_person,
  });
  return `${line} ${byRule}`;
}

function reviewerLines(facts: MethodsFacts): string[] {
  const ta = facts.title_abstract_reviewers;
  if (ta === null) return [t('reporting', 'mReviewersUnrecorded')];
  const ft = facts.full_text_reviewers;
  const lines = [fill(t('reporting', ta === 1 ? 'mReviewersTaOne' : 'mReviewersTa'), {n: ta})];
  if (ft !== null) lines.push(fill(t('reporting', ft === 1 ? 'mReviewersFtOne' : 'mReviewersFt'), {n: ft}));
  const several = ta > 1 || (ft ?? 0) > 1;
  if (several && facts.arbitrators > 0) {
    lines.push(fill(t('reporting', facts.arbitrators === 1 ? 'mConflictOne' : 'mConflict'), {n: facts.arbitrators}));
  }
  return lines;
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

/** `aiText` is the AI-use statement, or the sentence saying none is recorded: the caller decides, after both AI reads succeeded. */
export function buildMethodsText(facts: MethodsFacts, aiText: string, screeningBeganAt: string | null): string {
  return [
    sourcesLine(facts),
    ...noRecordsLines(facts),
    fill(t('reporting', 'mIdentified'), {n: facts.counts.identified_total}),
    dedupLine(facts),
    fill(t('reporting', 'mScreened'), {n: facts.counts.screened}),
    ...reviewerLines(facts),
    ...eligibilityLines(facts, screeningBeganAt),
    ...retrievalLines(facts),
    ...externalLines(facts),
    fill(t('reporting', 'mAi'), {text: aiText}),
  ].join('\n');
}
