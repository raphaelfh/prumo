/**
 * PRISMA 2020 flow model: a pure layout over the server's counts. It prints the
 * numbers it is given; whether they add up is the server's `invariant_violations`,
 * checked before this runs. Of its own it only takes the exclusions by AI from the
 * total for those by a person, and adds the reports selected outside prumo to those included.
 */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {wrapText} from '@/lib/reporting/wrapText';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {isRegister} from '@/lib/search/sourceGroups';
import type {PrismaCountsRead} from '@/services/screeningService';

export interface FlowBox {
  id: string;
  title: string;
  lines: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FlowArrow {
  from: string;
  to: string;
}

export interface FlowModel {
  boxes: FlowBox[];
  arrows: FlowArrow[];
  width: number;
  height: number;
  /** One sentence per box, for the text alternative. */
  alt: string[];
}

const WIDTH = 760;
const LEFT = {x: 20, w: 300};
const RIGHT = {x: 400, w: 340};
const LINE = 16;
const PAD = 12;
const GAP = 28;
/** The size the figure draws a box line at. */
const LINE_FONT = 12;
/** Sets a line in under the one it is a part of; no-break spaces, or the SVG drops them. */
const INDENT = '\u00a0\u00a0\u00a0';
/** Three Arial spaces at `LINE_FONT`, rounded up. */
const INDENT_WIDTH = 11;

/**
 * A box line. `full` is what the text alternative says instead, where the two
 * differ; a `wrap` one is drawn whole, over as many rows as the box needs, all
 * of them set in when it is `indented`.
 */
type Line = string | {box: string; full: string} | {wrap: string; full: string; indented?: boolean};

function boxRows(l: Line, width: number): string[] {
  if (typeof l === 'string') return [l];
  if ('box' in l) return [l.box];
  if (!l.indented) return wrapText(l.wrap, width, LINE_FONT);
  return wrapText(l.wrap, width - INDENT_WIDTH, LINE_FONT).map((row) => INDENT + row);
}
const fullText = (l: Line): string => (typeof l === 'string' ? l : l.full);

interface Spec {
  id: string;
  title: string;
  lines: Line[];
  col: 'left' | 'right';
  row: number;
}

/** `indented`: under a line that they are a part of. */
function reasonLines(items: {reason: string; count: number}[], indented = false): Line[] {
  return items.map((i) => {
    const full = fill(t('reporting', 'lineReasonCount'), {reason: i.reason, n: i.count});
    return {wrap: full, full, indented};
  });
}

function sourceLine(source: string, n: number): Line {
  const full = fill(t('reporting', 'lineSource'), {source, n});
  return {wrap: full, full};
}

/** Who excluded the records, as PRISMA 2020 asks where automation tools did; nothing where people excluded all. People come last: the reasons, all of them theirs, stand under them. */
export function excludedBy({excluded, excluded_by_automation: ai = 0}: PrismaCountsRead): {key: 'byPerson' | 'byAutomation'; count: number}[] {
  if (ai === 0) return [];
  return [
    {key: 'byAutomation' as const, count: ai},
    {key: 'byPerson' as const, count: excluded - ai},
  ].filter(({count}) => count > 0);
}

/** Why people excluded at title/abstract. Nothing when nobody gave a reason: PRISMA asks none there, and "No reason given" alone reads as a fault. */
export function exclusionReasons(c: PrismaCountsRead): {id: string; reason: string; count: number}[] {
  if (c.excluded_by_reason.length === 0 && c.excluded_reasons_differ === 0) return [];
  return [
    ...c.excluded_by_reason.map(({reason, count}) => ({id: `reason:${reason}`, reason, count})),
    {id: 'reasons-differ', reason: t('screening', 'prismaReasonsDiffer'), count: c.excluded_reasons_differ},
    {id: 'no-reason', reason: t('screening', 'prismaNoReason'), count: c.excluded_without_reason},
  ].filter(({count}) => count > 0);
}

/** A named count that is never a reason: it is drawn whole. */
const namedLine = (key: 'byPerson' | 'byAutomation' | 'keptByAutomation', n: number): Line =>
  fill(t('reporting', 'lineReasonCount'), {reason: t('reporting', key), n});

type Identified = PrismaCountsRead['identified'];

const GROUPS = [
  ['database', 'groupDatabases'],
  ['register', 'groupRegisters'],
  ['other', 'groupOther'],
] as const;

/** Files and libraries: without a logged search nobody said where their records were found. */
const UNNAMED = ['ris', 'zotero'];

function groupOf({source, kind}: Identified[number]): (typeof GROUPS)[number][0] {
  if (isRegister(source, kind)) return 'register';
  return kind || source === 'pubmed' ? 'database' : 'other';
}

/** One line per source, under a heading per kind once a logged search names a source of the project. */
function identifiedLines(identified: Identified): Line[] {
  const lines = (rows: Identified) => rows.map((s) => sourceLine(prismaSourceLabel(s.source, s.label), s.count));
  // No logged search names a source of the project, or an older server sends no kind.
  if (!identified.some((s) => s.kind)) return lines(identified);
  const isUnnamed = ({source}: Identified[number]) => UNNAMED.includes(source);
  const grouped = GROUPS.flatMap(([group, key]) => {
    const rows = identified.filter((s) => !isUnnamed(s) && groupOf(s) === group);
    if (rows.length === 0) return [];
    const heading = t('reporting', key);
    // The text alternative ends each line with a full stop, so its heading has no colon.
    return [{box: heading, full: heading.replace(/:$/, '')}, ...lines(rows)];
  });
  // Before the first heading: after a group it would read as one of its sources.
  return [...lines(identified.filter(isUnnamed)), ...grouped];
}

/**
 * What the review includes: all of it, as in PRISMA 2020, so the reports that an arrow brings from
 * outside prumo are in the total. Studies are counted among the reports by screening alone, and only once a
 * manager answered whether two reports are one study: before that the figure would be a guess.
 */
function includedBox(c: PrismaCountsRead, inProgress: boolean): Pick<Spec, 'title' | 'lines'> {
  const {studies_included: studies, externally_selected: outside} = c;
  const screened = (c.reports_assessed === null ? c.ta_included : c.reports_included) ?? 0;
  const reports = fill(t('reporting', 'lineReports'), {
    n: inProgress ? t('screening', 'prismaInProgress') : screened + outside,
  });
  if (outside === 0) {
    return studies === null
      ? {title: t('reporting', 'boxReportsIncluded'), lines: [reports]}
      : {title: t('reporting', 'boxIncluded'), lines: [fill(t('reporting', 'lineStudies'), {n: studies}), reports]};
  }
  const byScreening =
    studies === null
      ? fill(t('reporting', 'lineIncludedByScreening'), {n: screened})
      : fill(t('reporting', 'lineIncludedOfStudies'), {
          n: screened,
          studies: studies === 1 ? t('reporting', 'lineOfStudiesOne') : fill(t('reporting', 'lineOfStudies'), {n: studies}),
        });
  const part = (full: string): Line => ({wrap: full, full, indented: true});
  return {
    title: t('reporting', 'boxReportsIncluded'),
    lines: [
      reports,
      ...(inProgress ? [] : [part(byScreening)]),
      part(fill(t('reporting', 'lineIncludedOutside'), {n: outside})),
    ],
  };
}

function specs(c: PrismaCountsRead): Spec[] {
  const ftOn = c.reports_assessed !== null;
  const inProgress = c.full_text_in_progress === true;
  // While full text runs the Counts view prints "In progress", never a partial figure.
  const ftNum = (n: number | null): number | string => (inProgress ? t('screening', 'prismaInProgress') : (n ?? 0));
  const reportReasons = c.reports_excluded_by_reason ?? [];
  const reportsExcludedTotal = reportReasons.reduce((sum, r) => sum + r.count, 0);

  const out: Spec[] = [
    {
      id: 'identification', title: t('reporting', 'boxIdentification'), col: 'left', row: 0,
      lines: [
        ...identifiedLines(c.identified),
        fill(t('reporting', 'lineTotal'), {n: c.identified_total}),
      ],
    },
    {
      id: 'removed', title: t('reporting', 'boxRemoved'), col: 'right', row: 0,
      lines: [
        fill(t('reporting', 'lineDuplicates'), {n: c.duplicates_removed}),
        // Before screening began nobody removed them. An older server sends no flag.
        fill(t('reporting', c.screening_began === false ? 'lineNotScreened' : 'lineOther'), {n: c.other_removed}),
        fill(t('reporting', 'lineNotFound'), {n: c.records_not_found}),
      ],
    },
    {
      id: 'screened', title: t('reporting', 'boxScreened'), col: 'left', row: 1,
      lines: [
        fill(t('reporting', 'lineScreened'), {n: c.screened}),
        ...(c.screened_decided === c.screened ? [] : [fill(t('reporting', 'lineDecided'), {n: c.screened_decided})]),
        ...(c.not_yet_screened > 0 ? [fill(t('reporting', 'lineNotYetScreened'), {n: c.not_yet_screened})] : []),
      ],
    },
    {
      id: 'excluded', title: t('reporting', 'boxExcluded'), col: 'right', row: 1,
      lines: [
        fill(t('reporting', 'lineRecords'), {n: c.excluded}),
        ...excludedBy(c).map(({key, count}) => namedLine(key, count)),
        ...reasonLines(exclusionReasons(c), Boolean(c.excluded_by_automation)),
      ],
    },
  ];

  let includedRow = 2;
  if (ftOn) {
    out.push(
      {id: 'sought', title: t('reporting', 'boxSought'), col: 'left', row: 2,
        lines: [
          fill(t('reporting', 'lineReports'), {n: ftNum(c.sought_for_retrieval)}),
          ...(!inProgress && c.kept_by_automation ? [namedLine('keptByAutomation', c.kept_by_automation)] : []),
        ]},
      {id: 'not_retrieved', title: t('reporting', 'boxNotRetrieved'), col: 'right', row: 2,
        lines: [fill(t('reporting', 'lineReports'), {n: ftNum(c.reports_not_retrieved)})]},
      {id: 'assessed', title: t('reporting', 'boxAssessed'), col: 'left', row: 3,
        lines: [
          fill(t('reporting', 'lineReports'), {n: ftNum(c.reports_assessed)}),
          ...(inProgress ? [t('reporting', 'lineInProgress')] : []),
        ]},
      {id: 'reports_excluded', title: t('reporting', 'boxReportsExcluded'), col: 'right', row: 3,
        lines: [
          fill(t('reporting', 'lineReports'), {n: ftNum(reportsExcludedTotal)}),
          ...(inProgress ? [] : reasonLines(reportReasons.filter((r) => r.count > 0))),
        ]},
    );
    includedRow = 4;
  }

  out.push({id: 'included', col: 'left', row: includedRow, ...includedBox(c, ftOn && inProgress)});

  if (c.externally_selected > 0) {
    out.push({
      id: 'external', title: t('reporting', 'boxExternal'), col: 'right', row: includedRow,
      lines: [
        fill(t('reporting', 'lineReports'), {n: c.externally_selected}),
        ...c.externally_selected_groups.map((g) => sourceLine(g.source, g.count)),
        t('reporting', 'lineBeforeSelection'),
      ],
    });
  }
  return out;
}

export function buildFlow(c: PrismaCountsRead): FlowModel {
  const list = specs(c).map((s) => {
    const {x, w} = s.col === 'left' ? LEFT : RIGHT;
    return {...s, x, w, shown: s.lines.flatMap((l) => boxRows(l, w - PAD * 2))};
  });
  const rows = Math.max(...list.map((s) => s.row)) + 1;
  const heights = Array.from({length: rows}, (_, r) =>
    Math.max(...list.filter((s) => s.row === r).map((s) => PAD * 2 + LINE * (1 + s.shown.length))),
  );
  const tops: number[] = [];
  heights.reduce((y, h, r) => {
    tops[r] = y;
    return y + h + GAP;
  }, 20);

  const boxes: FlowBox[] = list.map((s) => ({
    id: s.id,
    title: s.title,
    lines: s.shown,
    x: s.x,
    y: tops[s.row],
    w: s.w,
    h: heights[s.row],
  }));

  const left = boxes.filter((b) => b.x === LEFT.x);
  const arrows: FlowArrow[] = [
    ...left.slice(1).map((b, i) => ({from: left[i].id, to: b.id})),
    ...boxes
      .filter((b) => b.x === RIGHT.x)
      .map((b) => {
        const sameRow = left.find((l) => l.y === b.y);
        // The external selection joins the included set; every other side box branches off.
        return b.id === 'external' ? {from: b.id, to: sameRow?.id ?? left[0].id} : {from: sameRow?.id ?? left[0].id, to: b.id};
      }),
  ];

  return {
    boxes,
    arrows,
    width: WIDTH,
    height: tops[rows - 1] + heights[rows - 1] + 20,
    alt: list.map((s) => `${s.title}. ${s.lines.map(fullText).join('. ')}.`),
  };
}
