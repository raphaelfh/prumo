/**
 * The protocol page's fields: which there are, in page order, and how a value is read,
 * compared, counted and written. Pure; the page's state is built on these.
 *
 * A field's key is its path in `ProtocolDocument`, and also the name RHF reads it by.
 * Lists, the review stage and the queries by database are one value each: always replaced whole.
 */
import {t} from '@/lib/copy';
import type {ProtocolFieldsCopyKey} from '@/lib/copy/protocolFields';
import {firstBlank} from '@/lib/protocol/blanks';
import type {components} from '@/types/api/schema';

export type ProtocolDocument = components['schemas']['ProtocolDocument'];
export type ProtocolRead = components['schemas']['ProtocolRead'];
export type ProtocolVersionRead = components['schemas']['ProtocolVersionRead'];
export type ProtocolNeed = components['schemas']['ProtocolNeed'];
export type ProtocolClash = components['schemas']['ProtocolClash'];
export type ProtocolSave = components['schemas']['ProtocolSave'];
export type ProtocolFieldsWrite = components['schemas']['ProtocolFieldsWrite'];

type Leaf = string | boolean | null | undefined | readonly unknown[];
type LeafPaths<V, P extends string> = V extends Leaf
  ? P
  : string extends keyof V
    ? P
    : {
        [K in keyof V & string]-?: LeafPaths<NonNullable<V[K]>, P extends '' ? K : `${P}.${K}`>;
      }[keyof V & string];

/** Every leaf path of the document. A new field on the server fails the typecheck until it has a place here. */
export type ProtocolFieldKey = LeafPaths<ProtocolDocument, ''>;
export type FieldValue = string | boolean | string[] | Record<string, string> | Record<string, Record<string, string>> | null;
export type ProtocolSectionId = 'question' | 'eligibility' | 'searches' | 'methods' | 'registration';
export type SlotKey =
  | 'population'
  | 'index_models'
  | 'comparator_models'
  | 'outcomes'
  | 'timing'
  | 'setting_and_intended_use';
export type FieldControl =
  | 'title'
  | 'line'
  | 'email'
  | 'url'
  | 'prose'
  | 'date'
  | 'tags'
  | 'criteria'
  | 'switch'
  | 'reviewType'
  | 'status'
  | 'stage'
  | 'queries';

export interface FieldSpec {
  section: ProtocolSectionId;
  control: FieldControl;
  label: ProtocolFieldsCopyKey;
  ask?: ProtocolFieldsCopyKey;
  slot?: SlotKey;
  rare?: true;
}

export type Edits = Partial<Record<ProtocolFieldKey, FieldValue>>;

export const REVIEW_PHASES = ['pilot', 'searching', 'screening', 'extraction', 'rob', 'synthesis'] as const;
const NOT_STARTED = 'not_started';

export const PHASE_LABELS = {
  pilot: 'stagePilot',
  searching: 'stageSearching',
  screening: 'stageScreening',
  extraction: 'stageExtraction',
  rob: 'stageRob',
  synthesis: 'stageSynthesis',
} as const;

export const STAGE_STATES = [
  ['not_started', 'stageNotStarted'],
  ['started', 'stageStarted'],
  ['completed', 'stageCompleted'],
] as const;

export const REVIEW_STATUSES = [
  ['ongoing', 'statusOngoing'],
  ['completed_not_published', 'statusCompletedNotPublished'],
  ['completed_published', 'statusCompletedPublished'],
  ['completed_published_being_updated', 'statusCompletedUpdating'],
  ['discontinued', 'statusDiscontinued'],
] as const;

const field = (
  section: ProtocolSectionId,
  control: FieldControl,
  label: ProtocolFieldsCopyKey,
  ask?: ProtocolFieldsCopyKey,
  more: {slot?: SlotKey; rare?: true} = {},
): FieldSpec => ({section, control, label, ...(ask ? {ask} : {}), ...more});

const rare = {rare: true} as const;

/** Per slot: its description, then what to include and exclude. */
export const PROTOCOL_FIELDS: Record<ProtocolFieldKey, FieldSpec> = {
  review_title: field('question', 'title', 'reviewTitleLabel', 'reviewTitleAsk'),
  'protocol_metadata.review_question': field('question', 'prose', 'reviewQuestionLabel', 'reviewQuestionAsk'),
  review_type: field('question', 'reviewType', 'reviewTypeLabel', 'reviewTypeAsk'),
  condition_studied: field('question', 'line', 'conditionStudiedLabel', 'conditionStudiedAsk'),
  review_rationale: field('question', 'prose', 'reviewRationaleLabel', 'reviewRationaleAsk'),
  review_keywords: field('question', 'tags', 'reviewKeywordsLabel', 'reviewKeywordsAsk'),
  'protocol_metadata.check_similar': field('question', 'prose', 'checkSimilarLabel', 'checkSimilarAsk'),
  'protocol_metadata.original_language_title': field(
    'question',
    'title',
    'originalLanguageTitleLabel',
    'originalLanguageTitleAsk',
    rare,
  ),
  'protocol_metadata.is_living_review': field('question', 'switch', 'isLivingReviewLabel', undefined, rare),

  'picots.population.description': field('eligibility', 'prose', 'descriptionLabel', 'populationAsk', {slot: 'population'}),
  'picots.population.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'population'}),
  'picots.population.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'population'}),
  'picots.index_models.description': field('eligibility', 'prose', 'descriptionLabel', 'indexModelsAsk', {slot: 'index_models'}),
  'picots.index_models.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'index_models'}),
  'picots.index_models.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'index_models'}),
  'picots.comparator_models.description': field('eligibility', 'prose', 'descriptionLabel', 'comparatorModelsAsk', {slot: 'comparator_models'}),
  'picots.comparator_models.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'comparator_models'}),
  'picots.comparator_models.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'comparator_models'}),
  'picots.outcomes.description': field('eligibility', 'prose', 'descriptionLabel', 'outcomesAsk', {slot: 'outcomes'}),
  'picots.outcomes.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'outcomes'}),
  'picots.outcomes.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'outcomes'}),
  'picots.timing.description': field('eligibility', 'prose', 'descriptionLabel', 'timingAsk', {slot: 'timing'}),
  'picots.timing.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'timing'}),
  'picots.timing.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'timing'}),
  'picots.setting_and_intended_use.description': field('eligibility', 'prose', 'descriptionLabel', 'settingAndIntendedUseAsk', {slot: 'setting_and_intended_use'}),
  'picots.setting_and_intended_use.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk', {slot: 'setting_and_intended_use'}),
  'picots.setting_and_intended_use.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk', {slot: 'setting_and_intended_use'}),
  'eligibility_criteria.inclusion': field('eligibility', 'criteria', 'inclusionLabel', 'inclusionAsk'),
  'eligibility_criteria.exclusion': field('eligibility', 'criteria', 'exclusionLabel', 'exclusionAsk'),
  'eligibility_criteria.notes': field('eligibility', 'prose', 'criteriaNotesLabel', 'criteriaNotesAsk', rare),
  'study_design.types': field('eligibility', 'tags', 'typesLabel', 'typesAsk'),
  'study_design.notes': field('eligibility', 'prose', 'designNotesLabel', 'designNotesAsk', rare),
  review_context: field('eligibility', 'prose', 'reviewContextLabel', 'reviewContextAsk', rare),
  'protocol_metadata.study_date_restrictions': field('eligibility', 'line', 'studyDateRestrictionsLabel', 'studyDateRestrictionsAsk', rare),
  'protocol_metadata.additional_outcomes': field('eligibility', 'prose', 'additionalOutcomesLabel', 'additionalOutcomesAsk', rare),
  picots_enabled: field('eligibility', 'switch', 'picotsEnabledLabel'),

  'protocol_metadata.databases': field('searches', 'tags', 'databasesLabel', 'databasesAsk'),
  'protocol_metadata.search_date_from': field('searches', 'date', 'searchDateFromLabel', 'searchDateFromAsk'),
  'protocol_metadata.search_date_to': field('searches', 'date', 'searchDateToLabel', 'searchDateToAsk'),
  'protocol_metadata.language_restrictions': field('searches', 'line', 'languageRestrictionsLabel', 'languageRestrictionsAsk'),
  search_strategy: field('searches', 'prose', 'searchStrategyLabel', 'searchStrategyAsk'),
  'protocol_metadata.database_queries': field('searches', 'queries', 'databaseQueriesLabel'),
  'protocol_metadata.other_id_methods': field('searches', 'prose', 'otherIdMethodsLabel', 'otherIdMethodsAsk', rare),
  'protocol_metadata.unpublished_studies': field('searches', 'prose', 'unpublishedStudiesLabel', 'unpublishedStudiesAsk', rare),
  'protocol_metadata.published_search_url': field('searches', 'url', 'publishedSearchUrlLabel', 'publishedSearchUrlAsk', rare),

  'protocol_metadata.screening_plan': field('methods', 'prose', 'screeningPlanLabel', 'screeningPlanAsk'),
  'protocol_metadata.data_extraction_plan': field('methods', 'prose', 'dataExtractionPlanLabel', 'dataExtractionPlanAsk'),
  'protocol_metadata.rob_plan': field('methods', 'prose', 'robPlanLabel', 'robPlanAsk'),
  'protocol_metadata.data_synthesis_strategy': field('methods', 'prose', 'dataSynthesisStrategyLabel', 'dataSynthesisStrategyAsk'),
  'protocol_metadata.subgroups': field('methods', 'prose', 'subgroupsLabel', 'subgroupsAsk', rare),
  'protocol_metadata.reporting_bias': field('methods', 'prose', 'reportingBiasLabel', 'reportingBiasAsk', rare),
  'protocol_metadata.certainty': field('methods', 'prose', 'certaintyLabel', 'certaintyAsk', rare),
  'protocol_metadata.planned_ai_use': field('methods', 'prose', 'plannedAiUseLabel', 'plannedAiUseAsk'),

  'protocol_metadata.start_date': field('registration', 'date', 'startDateLabel', 'startDateAsk'),
  'protocol_metadata.completion_date': field('registration', 'date', 'completionDateLabel', 'completionDateAsk'),
  'protocol_metadata.named_contact': field('registration', 'line', 'namedContactLabel', 'namedContactAsk'),
  'protocol_metadata.named_contact_email': field('registration', 'email', 'namedContactEmailLabel', 'namedContactEmailAsk'),
  'protocol_metadata.organisational_affiliation': field('registration', 'line', 'organisationalAffiliationLabel', 'organisationalAffiliationAsk'),
  'protocol_metadata.country': field('registration', 'line', 'countryLabel', 'countryAsk'),
  'protocol_metadata.funding': field('registration', 'prose', 'fundingLabel', 'fundingAsk'),
  'protocol_metadata.conflicts_of_interest': field('registration', 'prose', 'conflictsOfInterestLabel', 'conflictsOfInterestAsk'),
  'protocol_metadata.review_stage': field('registration', 'stage', 'reviewStageLabel', undefined, rare),
  'protocol_metadata.review_status': field('registration', 'status', 'reviewStatusLabel', 'reviewStatusAsk', rare),
  'protocol_metadata.publication_plans': field('registration', 'prose', 'publicationPlansLabel', 'publicationPlansAsk', rare),
  'protocol_metadata.registration_id': field('registration', 'line', 'registrationIdLabel', 'registrationIdAsk', rare),
  'protocol_metadata.published_protocol_url': field('registration', 'url', 'publishedProtocolUrlLabel', 'publishedProtocolUrlAsk', rare),
  'protocol_metadata.other_registration_details': field('registration', 'prose', 'otherRegistrationDetailsLabel', 'otherRegistrationDetailsAsk', rare),
  'protocol_metadata.same_author_existing_review': field('registration', 'prose', 'sameAuthorExistingReviewLabel', 'sameAuthorExistingReviewAsk', rare),
  'protocol_metadata.additional_info': field('registration', 'prose', 'additionalInfoLabel', 'additionalInfoAsk', rare),
};

/** The query of each database other than PubMed, by name: one value, as the names hold dots. */
export const DATABASE_QUERIES = 'protocol_metadata.database_queries' satisfies ProtocolFieldKey;

/** Every field in page order: the one place the order is read from. */
export const PROTOCOL_KEYS = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];

export function isFieldKey(key: string): key is ProtocolFieldKey {
  return Object.hasOwn(PROTOCOL_FIELDS, key);
}

const notStartedStage = (): Record<string, string> =>
  Object.fromEntries(REVIEW_PHASES.map((phase) => [phase, NOT_STARTED]));

function emptyValue(control: FieldControl): FieldValue {
  switch (control) {
    case 'tags':
    case 'criteria':
      return [];
    case 'switch':
      return false;
    case 'reviewType':
      return null;
    case 'stage':
      return notStartedStage();
    case 'queries':
      return {};
    default:
      return '';
  }
}

/** The value of a field in a document; a part the document leaves out reads as empty. */
export function readValue(document: ProtocolDocument, key: ProtocolFieldKey): FieldValue {
  let node: unknown = document;
  for (const part of key.split('.')) {
    node = node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
  }
  const control = PROTOCOL_FIELDS[key].control;
  if (node === undefined) return emptyValue(control);
  if (control === 'stage') return {...notStartedStage(), ...(node as Record<string, string>)};
  return node as FieldValue;
}

/** The one rule for a list as it is stored: items stripped, blank ones dropped. */
export const listItems = (items: string[]): string[] => items.map((item) => item.trim()).filter(Boolean);

/** The same names, each with the same texts; the order of the keys says nothing. */
function sameEntries(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => {
      if (!Object.hasOwn(b, name)) return false;
      const [left, right] = [a[name], b[name]];
      if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return left === right;
      return sameEntries(left as Record<string, unknown>, right as Record<string, unknown>);
    })
  );
}

/**
 * Equal as the server stores it (`canonical_value`): list items stripped and blank ones dropped, a
 * PICOTS slot description stripped, the key order of the stage and of the queries by database
 * ignored; every other text exactly.
 * `key` says which field the values are of.
 */
export function sameValue(a: FieldValue, b: FieldValue, key?: ProtocolFieldKey): boolean {
  const spec = key ? PROTOCOL_FIELDS[key] : undefined;
  if (spec?.slot && spec.control === 'prose' && typeof a === 'string' && typeof b === 'string') {
    return a.trim() === b.trim();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const left = listItems(a);
    const right = listItems(b);
    return left.length === right.length && left.every((item, index) => item === right[index]);
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    if (spec?.control === 'queries') return sameEntries(a, b);
    const names = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...names].every((name) => (a[name] ?? NOT_STARTED) === (b[name] ?? NOT_STARTED));
  }
  return a === b;
}

/** How much a value holds, for a need's minimum: filled text 1, non-blank list items, true 1, a started stage 1, the queries by database. */
export function contentCount(value: FieldValue): number {
  if (typeof value === 'string') return value.trim() ? 1 : 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (Array.isArray(value)) return listItems(value).length;
  if (value !== null && typeof value === 'object') {
    const held: unknown[] = Object.values(value);
    const entries = held.filter((entry) => typeof entry === 'object').length;
    return entries || (held.some((state) => state !== NOT_STARTED) ? 1 : 0);
  }
  return 0;
}

function setPath(target: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split('.');
  const leaf = parts.pop() as string;
  let node = target;
  for (const part of parts) {
    const next = node[part];
    node = next !== null && typeof next === 'object' ? (next as Record<string, unknown>) : (node[part] = {}) as Record<string, unknown>;
  }
  node[leaf] = value;
}

/** The document with the edits laid over it. The document given is not touched. */
export function applyEdits(document: ProtocolDocument, edits: Edits): ProtocolDocument {
  const result = structuredClone(document) as unknown as Record<string, unknown>;
  for (const key of PROTOCOL_KEYS) {
    const value = edits[key];
    if (value !== undefined) setPath(result, key, structuredClone(value));
  }
  return result as unknown as ProtocolDocument;
}

/** The leaves of the form that differ from what was read. */
export function editsOf(values: ProtocolDocument, read: ProtocolRead): Edits {
  const edits: Edits = {};
  for (const key of PROTOCOL_KEYS) {
    const mine = readValue(values, key);
    if (!sameValue(mine, readValue(read.document, key), key)) edits[key] = mine;
  }
  return edits;
}

/** The nested body of a save: edited leaves only, lists as they are stored, the stage and the queries whole. */
export function fieldsOf(edits: Edits): ProtocolFieldsWrite {
  const body: Record<string, unknown> = {};
  for (const key of PROTOCOL_KEYS) {
    const value = edits[key];
    if (value === undefined) continue;
    setPath(body, key, Array.isArray(value) ? listItems(value) : structuredClone(value));
  }
  // The generated type marks the leaves with a default as required; the server takes any subset.
  return body as unknown as ProtocolFieldsWrite;
}

/** Whose list it is: the element's server label, or "General criteria". */
export function ownerLabel(key: ProtocolFieldKey, labels: Record<string, string>): string {
  const {slot} = PROTOCOL_FIELDS[key];
  return slot ? (labels[slot] ?? '') : t('protocol', 'generalCriteria');
}

/** "Population: Include" for a list, the slot's server label for its description. */
export function fieldLabel(key: ProtocolFieldKey, labels: Record<string, string>): string {
  const spec = PROTOCOL_FIELDS[key];
  const own = t('protocolFields', spec.label);
  if (spec.control === 'criteria') return [ownerLabel(key, labels), own].filter(Boolean).join(': ');
  // The one field that is no element and still takes the read's name ("Target condition").
  if (key === 'condition_studied') return labels.condition_studied ?? own;
  return (spec.slot && labels[spec.slot]) || own;
}

/** Which side of a criterion a list is on; the one place that reads it from the field's spec. */
export const sideOf = (key: ProtocolFieldKey): 'include' | 'exclude' =>
  PROTOCOL_FIELDS[key].label === 'inclusionLabel' ? 'include' : 'exclude';

export const fieldId = (key: ProtocolFieldKey, prefix = ''): string => `${prefix}protocol-${key.replaceAll('.', '-')}`;

/** The `prefix` of the fields drawn in the panel of the Search view, which are in the document too. */
export const PLAN_PREFIX = 'search-';

/**
 * The needs still open. An edited field is counted from what is typed and not yet saved, blanks of a
 * starting text included; for any other the server's word stands, which content cannot tell (an
 * unconfirmed review type). A field nobody needs is open while it holds such a blank.
 */
export function openNeeds(edits: Edits, read: ProtocolRead): ProtocolNeed[] {
  const listed = new Set(read.needs.map((need) => need.key));
  const typed = (Object.keys(edits) as ProtocolFieldKey[])
    .filter((key) => !listed.has(key))
    .map((key) => ({key, section: PROTOCOL_FIELDS[key].section, minimum: 0, missing: false}));
  return [...read.needs, ...typed].filter((need) => {
    const key = need.key as ProtocolFieldKey;
    if (!(key in edits)) return need.missing;
    const value = edits[key] as FieldValue;
    return contentCount(value) < need.minimum || firstBlank(value) !== undefined;
  });
}

/** A need of the registration, which is counted apart from what is left of the protocol. */
export const isToRegister = (need: ProtocolNeed): boolean => need.section === 'registration';
