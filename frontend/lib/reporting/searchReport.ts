/**
 * What the search report says, in order: the only place that decides it. The page, the text and the
 * Markdown draw this one document, so they cannot disagree. Found, imported and identified are three
 * figures that are never compared, subtracted or summed. A fact that is not kept is said so, never guessed.
 */
import {t} from '@/lib/copy';
import {formatCalendarDate, formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {limitLines} from '@/lib/search/reviewText';
import {notRead, notReturned, repeatedNotes} from '@/lib/search/rowStatus';
import {isRegister, keyOf} from '@/lib/search/sourceGroups';
import {namesHeldIn, sourceOfName} from '@/lib/search/sourceNames';
import {searchSourceLabel} from '@/lib/search/sources';
import type {SearchReportRead} from '@/services/reportingService';

export type ReportItem =
  | {kind: 'line'; text: string; attention?: boolean}
  | {kind: 'query'; label: string; text: string}
  | {kind: 'entry'; title: string; summary: string; items: ReportItem[]};

export interface ReportSection {
  id: 'sources' | 'planned' | 'strategy' | 'other' | 'ai';
  title: string;
  /** The closed row on the page: never a fact that `items` lacks. */
  summary: string;
  items: ReportItem[];
}

export interface SearchReport {
  sections: ReportSection[];
  /** Why found, imported and identified differ. */
  note: string;
  /** What is missing, and where it is added: on the page only. */
  gaps: {text: string; to: 'sources' | 'search'}[];
  /** In the copy only. */
  closing: string;
}

type Run = SearchReportRead['searches'][number];
type Identified = SearchReportRead['identified'][number];

/** A source with its live searches, oldest first; `row` is its place in the PRISMA counts. */
interface Source {
  name: string;
  row: Identified | null;
  runs: Run[];
}

const number = (n: number) => n.toLocaleString('en-US');
const line = (text: string): ReportItem => ({kind: 'line', text});
const counted = (n: number, one: string, many: string) => (n === 1 ? one : fill(many, {n: number(n)}));

const madeOutside = (run: Run) => run.query_origin !== 'run_here';

function platformLine(run: Run): string {
  if (!madeOutside(run)) {
    return t('searchReport', run.source === 'clinicaltrials' ? 'platformRegister' : 'platformPubmed');
  }
  return run.platform
    ? fill(t('searchReport', 'platform'), {name: run.platform})
    : t('searchReport', 'platformNone');
}

const ORIGIN_COPY = {
  run_here: 'originRunHere',
  as_copied: 'originAsCopied',
  changed: 'originChanged',
  pasted: 'originPasted',
} as const;

function queryItems(run: Run): ReportItem[] {
  if (run.query_text === null) return [line(t('search', 'noQuery'))];
  return [
    ...(run.query_origin === 'not_recorded' ? [] : [line(t('searchReport', ORIGIN_COPY[run.query_origin]))]),
    {kind: 'query', label: t('searchReport', 'query'), text: run.query_text},
    ...(run.reading ? [{kind: 'query' as const, label: t('search', 'readAs'), text: run.reading}] : []),
    ...(run.skipped.length > 0 ? [line(fill(t('searchReport', 'skipped'), {parts: run.skipped.join('; ')}))] : []),
  ];
}

function registerLines(run: NonNullable<Run['register_run']>): string[] {
  return [
    fill(t('register', 'usedConcepts'), {names: run.concepts.join(', ')}),
    ...(run.left_out.length > 0 ? [fill(t('register', 'notSent'), {words: run.left_out.join(', ')})] : []),
    fill(t('register', 'dataOf'), {date: formatCalendarDate(run.data_timestamp.slice(0, 10)), version: run.api_version}),
  ];
}

const LIMITS_COPY = {
  none: 'limitsNone',
  not_sent: 'limitsNotSent',
  in_query: 'limitsInQuery',
  not_recorded: 'limitsNotRecorded',
  unreadable: 'limitsUnreadable',
} as const;

/** The limits that this search kept, never those of the strategy as it is now. */
function limitsLines({limits_state: state, limits, limits_note: note}: Run): string[] {
  if (state === 'listed') return [t('searchReport', 'limitsListed'), ...limitLines(limits ?? {})];
  if (state === 'note') return [fill(t('searchReport', 'limitsNote'), {note: note ?? ''})];
  return [t('searchReport', LIMITS_COPY[state])];
}

/** What was not counted or did not come in, each only when there is some. */
function missedLines(run: Run): string[] {
  const source = searchSourceLabel(run.source, run.source_label);
  return [
    ...repeatedNotes(run),
    ...(run.refused > 0 ? [counted(run.refused, t('search', 'statusRefusedOne'), t('search', 'statusRefused'))] : []),
    ...(run.not_found > 0 ? [notReturned(source, run.not_found)] : []),
    ...(run.unreadable > 0 ? [notRead(source, run.unreadable)] : []),
  ];
}

/** A register is sent an expression of its own, never the query of the protocol. */
function protocolLines({protocol_version: n, register_run: register}: Run): string[] {
  return n === null ? [] : [fill(t('searchReport', register ? 'protocolVersionRegister' : 'protocolVersion'), {n})];
}

function searchEntry(run: Run): ReportItem {
  const notImported = run.imported === 0 && run.not_imported_reason;
  return {
    kind: 'entry',
    title: formatCalendarDate(run.searched_on),
    summary: run.found === null ? t('searchReport', 'foundNone') : fill(t('searchReport', 'foundCount'), {n: number(run.found)}),
    items: [
      line(platformLine(run)),
      line(run.found === null ? t('searchReport', 'foundNone') : fill(t('searchReport', 'found'), {n: number(run.found)})),
      line(
        notImported
          ? fill(t('search', 'statusNotImported'), {reason: notImported})
          : fill(t('searchReport', 'imported'), {n: number(run.imported)}),
      ),
      ...missedLines(run).map(line),
      ...(run.unfinished ? [{kind: 'line' as const, text: t('searchReport', 'unfinished'), attention: true}] : []),
      ...queryItems(run),
      ...(run.register_run ? registerLines(run.register_run).map(line) : []),
      ...limitsLines(run).map(line),
      ...protocolLines(run).map(line),
    ],
  };
}

/** The identified sources in the server's order, then those with a live search only. */
function sourcesOf(read: SearchReportRead): Map<string, Source> {
  const sources = new Map<string, Source>();
  for (const row of read.identified) {
    sources.set(keyOf(row.source, row.label), {name: prismaSourceLabel(row.source, row.label), row, runs: []});
  }
  for (const run of read.searches) {
    const key = keyOf(run.source, run.source_label);
    const source = sources.get(key) ?? {name: prismaSourceLabel(run.source, run.source_label), row: null, runs: []};
    source.runs.push(run);
    sources.set(key, source);
  }
  return sources;
}

/** Of a source's records, those that no logged search found; an older server sends no such figure. */
const unsearchedOf = ({row, runs}: Source): number =>
  (runs.length === 0 ? row?.count : row?.unsearched_count) ?? 0;

/** The dates of the live searches, also of one that brought nothing. */
function searchedLine(runs: Run[]): string {
  const n = runs.length;
  const first = formatCalendarDate(runs[0].searched_on);
  const last = formatCalendarDate(runs[n - 1].searched_on);
  if (n === 1) return fill(t('searchReport', 'searchedDay'), {date: last});
  return first === last
    ? fill(t('searchReport', 'searchedDayTimes'), {date: last, n: number(n)})
    : fill(t('searchReport', 'searchedLast'), {last, n: number(n), first});
}

function unsearchedLine(source: Source): string {
  const n = unsearchedOf(source);
  const {first_unsearched_import: first, last_unsearched_import: last} = source.row ?? {};
  if (!first || !last) return counted(n, t('searchReport', 'unsearchedOne'), t('searchReport', 'unsearched'));
  // Imports are moments, so their days are the reader's own.
  const [from, to] = [formatLocalDate(first), formatLocalDate(last)];
  const dates = from === to ? from : fill(t('reporting', 'mDateRange'), {from, to});
  return fill(counted(n, t('searchReport', 'unsearchedDatedOne'), t('searchReport', 'unsearchedDated')), {dates});
}

function sourceEntry(source: Source): ReportItem {
  const {name, row, runs} = source;
  const count = row?.count ?? 0;
  const last = runs.at(-1);
  const told = last ?? row;
  return {
    kind: 'entry',
    title: name,
    summary: last
      ? fill(t('searchReport', 'sumSearched'), {n: number(count), date: formatCalendarDate(last.searched_on)})
      : fill(t('searchReport', 'sumNoSearch'), {n: number(count)}),
    items: [
      line(counted(count, t('searchReport', 'identifiedOne'), t('searchReport', 'identified'))),
      line(last ? searchedLine(runs) : t('searchReport', 'noSearch')),
      ...(last && unsearchedOf(source) > 0 ? [line(unsearchedLine(source))] : []),
      ...(told && isRegister(told.source, told.kind) ? [line(t('searchReport', 'isRegister'))] : []),
      ...runs.map(searchEntry),
    ],
  };
}

function sourcesSection(read: SearchReportRead, sources: Source[]): ReportSection {
  const n = number(read.identified_total);
  return {
    id: 'sources',
    title: t('searchReport', 'sources'),
    summary: fill(t('searchReport', 'sumTotal'), {n}),
    items: [...sources.map(sourceEntry), line(fill(t('searchReport', 'total'), {n}))],
  };
}

const letters = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Whether one name stands inside the other: under 4 letters it says nothing. */
function holdOneAnother(one: string, other: string): boolean {
  const [a, b] = [letters(one), letters(other)];
  return Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a));
}

/** The protocol's databases that no live search covers: those to check, and those with none. */
function plannedOf(databases: string[], sources: Map<string, Source>) {
  const live = [...sources].filter(([, {runs}]) => runs.length > 0);
  const others = live.filter(([, {runs}]) => runs[0].source === 'other').map(([, {name}]) => name);
  const told = new Set(live.map(([key]) => key));
  const missing: string[] = [];
  const toCheck: {name: string; source: string}[] = [];
  for (const written of databases) {
    const name = written.trim();
    const {source, label} = sourceOfName(name);
    const key = keyOf(source, label);
    if (!name || told.has(key)) continue;
    told.add(key);
    const near = [
      ...namesHeldIn(name).flatMap((known) => (sources.get(known)?.runs.length ? [searchSourceLabel(known)] : [])),
      ...others.filter((other) => holdOneAnother(name, other)),
    ];
    if (near.length > 0) toCheck.push({name, source: near.join(', ')});
    else missing.push(name);
  }
  return {missing, toCheck};
}

type Planned = ReturnType<typeof plannedOf>;

function plannedSection({missing, toCheck}: Planned): ReportSection[] {
  if (missing.length + toCheck.length === 0) return [];
  return [
    {
      id: 'planned',
      title: t('searchReport', 'planned'),
      summary: [
        missing.length > 0 && fill(t('searchReport', 'sumMissing'), {n: missing.length}),
        toCheck.length > 0 && fill(t('searchReport', 'sumCheck'), {n: toCheck.length}),
      ]
        .filter(Boolean)
        .join(' · '),
      items: [
        ...(missing.length > 0 ? [fill(t('searchReport', 'plannedMissing'), {names: missing.join('; ')})] : []),
        ...toCheck.map((one) => fill(t('searchReport', 'plannedCheck'), one)),
      ].map(line),
    },
  ];
}

type Strategy = NonNullable<SearchReportRead['strategy']>;

function reusedLines({reused, reused_from: from}: Strategy): string[] {
  if (reused.length === 0) return [t('searchReport', 'reusedNone')];
  return [
    fill(t('searchReport', 'reused'), {from: t('searchReport', from === 'protocol' ? 'fromProtocol' : 'fromWorking')}),
    ...reused.flatMap(({kind, note, reference}) => [
      fill(t('searchReport', kind === 'strategy' ? 'reusedStrategy' : 'reusedFilter'), {note}),
      fill(t('searchReport', 'reusedReference'), {reference}),
    ]),
  ];
}

/** Compared with what was run, not with the protocol: a later query is not a reviewed one. */
function reviewLines(review: Strategy['peer_review'], searches: Run[]): string[] {
  if (!review) return [t('searchReport', 'reviewNone')];
  const ran = searches.filter(({id}) => review.ran_in.includes(id)).map((run) => formatCalendarDate(run.searched_on));
  return [
    fill(t('searchReport', 'review'), {date: formatCalendarDate(review.reviewed_on), name: review.name}),
    ran.length > 0
      ? fill(t('searchReport', 'reviewRan'), {dates: [...new Set(ran)].join('; ')})
      : t('searchReport', 'reviewNotRan'),
  ];
}

const NOTHING_KEPT: Strategy = {known_articles: 0, reused: [], reused_from: 'protocol', peer_review: null};

function strategySection({strategy, strategy_unreadable: unreadable, searches}: SearchReportRead): ReportSection {
  const title = t('searchReport', 'strategy');
  if (unreadable) {
    return {id: 'strategy', title, summary: t('searchReport', 'sumUnreadable'), items: [line(t('searchReport', 'unreadable'))]};
  }
  const kept = strategy ?? NOTHING_KEPT;
  const {known_articles: known, peer_review: review} = kept;
  return {
    id: 'strategy',
    title,
    summary: [
      known === 0 ? t('searchReport', 'sumKnownNone') : fill(t('searchReport', 'sumKnown'), {n: number(known)}),
      t('searchReport', review ? 'sumReviewed' : 'sumNotReviewed'),
    ].join(' · '),
    items: [
      known === 0
        ? t('searchReport', 'knownNone')
        : counted(known, t('searchReport', 'knownOne'), t('searchReport', 'known')),
      ...reusedLines(kept),
      ...reviewLines(review, searches),
    ].map(line),
  };
}

/** What the protocol says of the other methods, as written. That it was done is never said: prumo cannot know. */
function otherSection({other_methods: other, unpublished_studies: unpublished}: SearchReportRead): ReportSection {
  // Each under the name of its field: a "No" alone would read as the answer to another question.
  const written = ([['otherIdMethodsLabel', other], ['unpublishedStudiesLabel', unpublished]] as const).flatMap(
    ([field, text]) => {
      const lines = (text ?? '').split(/\r\n|[\n\r]/).filter((one) => one.trim());
      return lines.length > 0 ? [`${t('protocolFields', field)}:`, ...lines] : [];
    },
  );
  return {
    id: 'other',
    title: t('searchReport', 'other'),
    summary: t('searchReport', written.length > 0 ? 'sumOther' : 'sumOtherNone'),
    items: [
      ...(written.length > 0 ? [t('searchReport', 'otherWritten'), ...written] : [t('searchReport', 'otherNone')]),
      t('searchReport', 'otherUnknown'),
    ].map(line),
  };
}

function aiLine(use: SearchReportRead['ai_use'][number]): string {
  const {model, offered: n} = use;
  const question = t('searchReport', use.question_sent ? 'aiQuestionSent' : 'aiQuestionNotSent');
  if (n === 0) return fill(t('searchReport', 'aiOfferedNone'), {question, model});
  return fill(t('searchReport', n === 1 ? 'aiOfferedOne' : 'aiOffered'), {
    n: number(n),
    a: number(use.accepted),
    d: number(use.dismissed),
    u: number(use.undecided),
    question,
    model,
  });
}

function aiSection({ai_use: uses}: SearchReportRead): ReportSection {
  return {
    id: 'ai',
    title: t('searchReport', 'ai'),
    summary: [...new Set(uses.map(({model}) => model))].join('; ') || t('searchReport', 'sumAiNone'),
    items: [
      ...(uses.length > 0 ? uses.map(aiLine) : [t('searchReport', 'aiNone')]),
      ...(uses.some(({accepted}) => accepted > 0) ? [t('searchReport', 'aiAccepted')] : []),
    ].map(line),
  };
}

/** One line for each kind of gap, with its number: never one per search. */
function gapsOf(read: SearchReportRead, sources: Source[], {missing, toCheck}: Planned): SearchReport['gaps'] {
  const outside = read.searches.filter(madeOutside);
  const unfinished = read.searches.filter((run) => run.unfinished).length;
  // An article added by hand comes from no search: nobody could ever record one.
  const unsearched = sources
    .filter(({row}) => row?.source !== 'manual')
    .reduce((sum, source) => sum + unsearchedOf(source), 0);
  const planned = missing.length + toCheck.length;
  const known = read.strategy?.known_articles ?? 0;
  const fields = (
    [
      ['gapPlatform', (run: Run) => !run.platform],
      ['gapFound', (run: Run) => run.found === null],
      ['gapQuery', (run: Run) => run.query_text === null],
      ['gapLimits', (run: Run) => run.limits_state === 'not_recorded'],
    ] as const
  ).flatMap(([copy, lacks]) => {
    const n = outside.filter(lacks).length;
    return n > 0 ? [fill(t('searchReport', copy), {n: number(n)})] : [];
  });
  const gaps: SearchReport['gaps'] = [];
  const ask = (text: string, to: 'sources' | 'search') => gaps.push({text, to});
  if (unfinished > 0) ask(fill(t('searchReport', 'gapUnfinished'), {n: number(unfinished)}), 'sources');
  if (unsearched > 0) ask(fill(t('searchReport', 'gapUnsearched'), {n: number(unsearched)}), 'sources');
  if (fields.length > 0) ask(fill(t('searchReport', 'gapFields'), {fields: fields.join(', ')}), 'sources');
  if (planned > 0) ask(fill(t('searchReport', 'gapPlanned'), {n: number(planned)}), 'sources');
  if (known > 0) ask(fill(t('searchReport', 'gapKnown'), {n: number(known)}), 'search');
  // Always: prumo cannot know what was done.
  ask(t('searchReport', 'gapOther'), 'search');
  return gaps;
}

export function buildSearchReport(read: SearchReportRead): SearchReport {
  const sources = sourcesOf(read);
  const planned = plannedOf(read.databases, sources);
  return {
    sections: [
      sourcesSection(read, [...sources.values()]),
      ...plannedSection(planned),
      strategySection(read),
      otherSection(read),
      aiSection(read),
    ],
    note: t('searchReport', 'note'),
    gaps: gapsOf(read, [...sources.values()], planned),
    closing: t('searchReport', 'closing'),
  };
}
