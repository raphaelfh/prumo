/**
 * The protocol as Markdown for pasting into PROSPERO (2025/2026 order). Pure: it writes what the
 * document it is given holds, so a text that looks like Markdown stays text.
 */
import {projectSlug} from '@/lib/projectSlug';
import {labelledQueries, queriesIn} from '@/lib/protocol/databaseQueries';
import {
  DATABASE_QUERIES,
  readValue,
  REVIEW_STATUSES,
  STAGE_STATES,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type SlotKey,
} from '@/lib/protocol/fields';
import {t} from '@/lib/copy';
import {CRITERIA_COLUMNS, emptyColumns} from '@/lib/protocol/criteria';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

const NOT_SPECIFIED = '_Not specified_';
const PHASES = [
  ['pilot', 'Pilot work'],
  ['searching', 'Formal searching'],
  ['screening', 'Screening'],
  ['extraction', 'Data extraction'],
  ['rob', 'Risk of bias / quality assessment'],
  ['synthesis', 'Data synthesis'],
] as const;

/** One line: line breaks become spaces, so a value never opens a heading or a paragraph of its own. */
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** Free text for a body: a line that would be a heading, a rule or a fence is escaped. */
function bodyText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((row) => (/^\s{0,3}(#{1,6}(\s|$)|[-=]+\s*$|([-_*])(\s*\3){2,}\s*$|```|~~~)/.test(row) ? row.replace(/\S/, '\\$&') : row))
    .join('\n')
    .trim();
}

const cell = (text: string): string => oneLine(text).replaceAll('|', '\\|');

export function prosperoMarkdown(
  document: ProtocolDocument,
  labels: Record<string, string>,
  projectName: string,
  /** The elements the review type leaves waiting: a scoping review writes only those that hold something. */
  waiting: readonly SlotKey[] = [],
): string {
  const text = (key: ProtocolFieldKey): string => (readValue(document, key) as string) ?? '';
  const list = (key: ProtocolFieldKey): string[] => (readValue(document, key) as string[]).map(oneLine).filter(Boolean);
  const line = (label: string, value: string): string => `**${label}:** ${oneLine(value) || NOT_SPECIFIED}`;
  const block = (label: string, key: ProtocolFieldKey): string => `### ${label}\n\n${bodyText(text(key)) || NOT_SPECIFIED}`;

  const title = oneLine(text('review_title')) || oneLine(projectName);
  const type = readValue(document, 'review_type') as string | null;
  const typeLabel = type ? (REVIEW_TYPES[type as ReviewType]?.label ?? type) : '';
  const status = text('protocol_metadata.review_status');
  const statusCopy = REVIEW_STATUSES.find(([value]) => value === status)?.[1];
  const stage = readValue(document, 'protocol_metadata.review_stage') as Record<string, string>;
  const stateLabel = (state: string): string => {
    const copy = STAGE_STATES.find(([value]) => value === state)?.[1];
    return cell(copy ? t('protocol', copy) : state);
  };

  const scoping = type === 'scoping';
  const leftOut = scoping ? emptyColumns(document, waiting) : [];
  const picots = CRITERIA_COLUMNS.flatMap((column) => {
    const {slot} = column;
    // The general criteria have their own heading below.
    if (!slot || !column.description || leftOut.includes(column.id)) return [];
    const description = bodyText(text(column.description));
    const include = list(column.inclusion);
    const exclude = list(column.exclusion);
    return [
      `#### ${oneLine(labels[slot] ?? slot)}`,
      description || NOT_SPECIFIED,
      ...(include.length ? [`- **Include:** ${include.join('; ')}`] : []),
      ...(exclude.length ? [`- **Exclude:** ${exclude.join('; ')}`] : []),
      '',
    ];
  });
  const criteriaNotes = text('eligibility_criteria.notes');
  const designNotes = text('study_design.notes');

  const sections = [
    `# ${title}`,
    '',
    scoping
      ? "> PROSPERO does not accept scoping reviews. OSF Registries (`https://osf.io/registries`) does. The fields below are in PROSPERO's order."
      : '> Formatted for PROSPERO 2025/2026 (`https://www.crd.york.ac.uk/PROSPERO/`).',
    '',
    '## 1. Overview / Background',
    line('Review title', title),
    line('Original language title', text('protocol_metadata.original_language_title')),
    line('Type of review', typeLabel),
    line('Living systematic review', readValue(document, 'protocol_metadata.is_living_review') ? 'Yes' : 'No'),
    line(labels.condition_studied ?? 'Condition studied', text('condition_studied')),
    '',
    block('Review question', 'protocol_metadata.review_question'),
    '',
    block('Rationale', 'review_rationale'),
    '',
    block('Context and setting', 'review_context'),
    '',
    block('Check for similar reviews', 'protocol_metadata.check_similar'),
    '',
    '## 2. Review Question & Eligibility',
    ...picots,
    '### Cross-cutting eligibility criteria',
    line('Include', list('eligibility_criteria.inclusion').join('; ')),
    line('Exclude', list('eligibility_criteria.exclusion').join('; ')),
    ...(criteriaNotes.trim() ? [line('Notes', criteriaNotes)] : []),
    '',
    '### Types of study to be included',
    line('Study designs', list('study_design.types').join('; ')),
    ...(designNotes.trim() ? [line('Notes', designNotes)] : []),
    '',
    block('Study date restrictions', 'protocol_metadata.study_date_restrictions'),
    '',
    block('Additional outcomes', 'protocol_metadata.additional_outcomes'),
    '',
    '## 3. Searches',
    line('Databases searched', list('protocol_metadata.databases').join(', ')),
    line('Search start date', text('protocol_metadata.search_date_from')),
    line('Search end date', text('protocol_metadata.search_date_to')),
    line('Language restrictions', text('protocol_metadata.language_restrictions')),
    line('Keywords', list('review_keywords').join(', ')),
    line('Link to published search strategy', text('protocol_metadata.published_search_url')),
    '',
    block('Search strategy', 'search_strategy'),
    // Nothing when there is none: a database simply has no query yet.
    ...labelledQueries(queriesIn(readValue(document, DATABASE_QUERIES))).flatMap(([label, query]) => [
      '',
      `#### ${oneLine(label)}\n\n${bodyText(query)}`,
    ]),
    '',
    block('Other study identification methods', 'protocol_metadata.other_id_methods'),
    '',
    block('Unpublished studies', 'protocol_metadata.unpublished_studies'),
    '',
    '## 4. Methods',
    block('Study selection (screening)', 'protocol_metadata.screening_plan'),
    '',
    block('Data extraction', 'protocol_metadata.data_extraction_plan'),
    '',
    block('Risk of bias (quality) assessment', 'protocol_metadata.rob_plan'),
    '',
    block('Strategy for data synthesis', 'protocol_metadata.data_synthesis_strategy'),
    '',
    block('Analysis of subgroups or subsets', 'protocol_metadata.subgroups'),
    '',
    block('Risk of bias due to missing results', 'protocol_metadata.reporting_bias'),
    '',
    block('Certainty of evidence', 'protocol_metadata.certainty'),
    // Only when it holds text: PROSPERO's text stays as it is for who leaves it empty.
    ...(text('protocol_metadata.planned_ai_use').trim() ? ['', block('Planned use of AI', 'protocol_metadata.planned_ai_use')] : []),
    '',
    '## 5. Timeline & Stage',
    line('Anticipated or actual start date', text('protocol_metadata.start_date')),
    line('Anticipated completion date', text('protocol_metadata.completion_date')),
    line('Review status', statusCopy ? t('protocol', statusCopy) : status),
    '',
    '| Stage | Status |',
    '| --- | --- |',
    ...PHASES.map(([phase, name]) => `| ${name} | ${stateLabel(stage[phase] ?? 'not_started')} |`),
    '',
    block('Publication and dissemination plans', 'protocol_metadata.publication_plans'),
    '',
    '## 6. Team, Funding & Admin',
    line('Named contact (guarantor)', text('protocol_metadata.named_contact')),
    line('Named contact email', text('protocol_metadata.named_contact_email')),
    line('Organisational affiliation', text('protocol_metadata.organisational_affiliation')),
    line('Country', text('protocol_metadata.country')),
    line('PROSPERO / OSF registration ID', text('protocol_metadata.registration_id')),
    line('Link to published protocol', text('protocol_metadata.published_protocol_url')),
    '',
    block('Funding sources / sponsors', 'protocol_metadata.funding'),
    '',
    block('Conflicts of interest', 'protocol_metadata.conflicts_of_interest'),
    '',
    block('Other registration details', 'protocol_metadata.other_registration_details'),
    '',
    block('Existing review of same topic by same authors', 'protocol_metadata.same_author_existing_review'),
    '',
    block('Additional information', 'protocol_metadata.additional_info'),
  ];
  return sections.join('\n') + '\n';
}

export function protocolFilename(projectName: string): string {
  return `${projectSlug(projectName) || 'protocol'}-prospero-protocol.md`;
}
