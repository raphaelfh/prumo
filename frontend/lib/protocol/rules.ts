/**
 * The bounds the API declares for each protocol field, nothing stricter, and the
 * resolver that applies them to the fields the user edited, not to what is stored
 * (a text saved long ago over today's limit must not block a save of something else).
 */
import {zodResolver} from '@hookform/resolvers/zod';
import type {Resolver} from 'react-hook-form';
import {z} from 'zod';

import {t} from '@/lib/copy';
import type {ProtocolFieldsCopyKey} from '@/lib/copy/protocolFields';
import {
  editsOf,
  listItems,
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

/** The most a save note holds. */
export const NOTE_LIMIT = 500;

/** The reason of an amendment holds this much, as the API declares. */
export const REASON_LIMIT = 2000;

/** What reaches the AI of the review question: where the backend's renderer cuts it (`MAX_REVIEW_CONTEXT_CHARS`). */
export const AI_CONTEXT_LIMIT = 4000;

/** The review question's own limit. */
export const QUESTION_LIMIT = 4000;

/** "Similar reviews": what "Add today's check" must not pass. */
export const CHECK_SIMILAR_LIMIT = 4000;

interface ListBound {
  /** Most items; none when the API declares none. */
  items?: number;
  /** Most characters in an item; none when the API declares none. */
  item?: number;
}

const TEXT: Partial<Record<ProtocolFieldKey, number>> = {
  'picots.population.description': 2000,
  'picots.index_models.description': 2000,
  'picots.comparator_models.description': 2000,
  'picots.outcomes.description': 2000,
  'picots.timing.description': 2000,
  'picots.setting_and_intended_use.description': 2000,
  'eligibility_criteria.notes': 2000,
  'study_design.notes': 2000,
  'protocol_metadata.original_language_title': 1000,
  'protocol_metadata.review_question': QUESTION_LIMIT,
  'protocol_metadata.check_similar': CHECK_SIMILAR_LIMIT,
  'protocol_metadata.additional_outcomes': 4000,
  'protocol_metadata.study_date_restrictions': 1000,
  'protocol_metadata.search_date_from': 50,
  'protocol_metadata.search_date_to': 50,
  'protocol_metadata.language_restrictions': 1000,
  'protocol_metadata.other_id_methods': 4000,
  'protocol_metadata.unpublished_studies': 2000,
  'protocol_metadata.published_search_url': 1000,
  'protocol_metadata.screening_plan': 4000,
  'protocol_metadata.data_extraction_plan': 4000,
  'protocol_metadata.rob_plan': 4000,
  'protocol_metadata.data_synthesis_strategy': 6000,
  'protocol_metadata.subgroups': 4000,
  'protocol_metadata.reporting_bias': 2000,
  'protocol_metadata.certainty': 2000,
  'protocol_metadata.planned_ai_use': 4000,
  'protocol_metadata.start_date': 50,
  'protocol_metadata.completion_date': 50,
  'protocol_metadata.publication_plans': 2000,
  'protocol_metadata.named_contact': 300,
  'protocol_metadata.named_contact_email': 300,
  'protocol_metadata.organisational_affiliation': 500,
  'protocol_metadata.funding': 2000,
  'protocol_metadata.conflicts_of_interest': 4000,
  'protocol_metadata.country': 300,
  'protocol_metadata.registration_id': 200,
  'protocol_metadata.published_protocol_url': 1000,
  'protocol_metadata.other_registration_details': 2000,
  'protocol_metadata.same_author_existing_review': 2000,
  'protocol_metadata.additional_info': 4000,
};

const LISTS: Partial<Record<ProtocolFieldKey, ListBound>> = {
  'eligibility_criteria.inclusion': {items: 50, item: 500},
  'eligibility_criteria.exclusion': {items: 50, item: 500},
  'study_design.types': {items: 30, item: 100},
  'protocol_metadata.databases': {items: 50, item: 120},
  review_keywords: {},
};
for (const slot of ['population', 'index_models', 'comparator_models', 'outcomes', 'timing', 'setting_and_intended_use']) {
  LISTS[`picots.${slot}.inclusion` as ProtocolFieldKey] = {items: 50, item: 500};
  LISTS[`picots.${slot}.exclusion` as ProtocolFieldKey] = {items: 50, item: 500};
}

const fill = (key: 'limitCharacters' | 'limitItems' | 'limitItemCharacters', n: number): string =>
  fillCopy(t('protocolFields', key), {n});

const hasNul = (value: string): boolean => value.includes('\u0000');

function textRule(max?: number): z.ZodType {
  const text = max === undefined ? z.string() : z.string().max(max, fill('limitCharacters', max));
  return text.refine((value) => !hasNul(value), t('protocolFields', 'noNullCharacter'));
}

// The bounds are checks on the list, not on its items, so the message lands on the field.
function listRule({items, item}: ListBound): z.ZodType {
  return z.array(z.string()).superRefine((list, ctx) => {
    const kept = listItems(list);
    if (items !== undefined && kept.length > items) ctx.addIssue({code: 'custom', message: fill('limitItems', items)});
    if (item !== undefined && kept.some((entry) => entry.length > item)) {
      ctx.addIssue({code: 'custom', message: fill('limitItemCharacters', item)});
    }
    if (kept.some(hasNul)) ctx.addIssue({code: 'custom', message: t('protocolFields', 'noNullCharacter')});
  });
}

/** The queries by database. No schema declares `inAll`: the API checks the sum by itself. */
const QUERIES = {entries: 20, name: 120, query: 50_000, base: 32, inAll: 200_000} as const;

/** A surrogate pair is two units of a JavaScript string and one character for the API. */
const charactersOf = (text: string): number => text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);

/** Whether the texts hold more than `max` characters in all. They are read only when their length leaves it open. */
function holdMoreThan(max: number, texts: string[]): boolean {
  const units = texts.reduce((sum, text) => sum + text.length, 0);
  if (units <= max || units > 2 * max) return units > max;
  return texts.reduce((sum, text) => sum + charactersOf(text), 0) > max;
}

// As for a list: each message names its database and lands on the field, whose names hold dots.
const queriesRule = z.custom<Record<string, {query: string; base: string}>>().superRefine((queries, ctx) => {
  const say = (key: ProtocolFieldsCopyKey, values: Record<string, string | number>) =>
    ctx.addIssue({code: 'custom', message: fillCopy(t('protocolFields', key), values)});
  const all = Object.entries(queries);
  if (all.length > QUERIES.entries) say('limitQueries', {n: QUERIES.entries});
  for (const [name, {query, base}] of all) {
    if (!name || holdMoreThan(QUERIES.name, [name])) {
      say('limitQueryName', {name: name && `${[...name.slice(0, 80)].slice(0, 40).join('')}...`, n: QUERIES.name});
    }
    if (!query) say('queryEmpty', {name});
    if (holdMoreThan(QUERIES.query, [query])) say('limitQueryCharacters', {name, n: QUERIES.query});
    if (holdMoreThan(QUERIES.base, [base])) say('limitQueryBase', {name, n: QUERIES.base});
    if (hasNul(name) || hasNul(query) || hasNul(base)) say('queryNullCharacter', {name});
  }
  const texts = all.map(([, {query}]) => query);
  if (holdMoreThan(QUERIES.inAll, texts)) say('limitQueriesCharacters', {n: QUERIES.inAll});
});

function ruleOf(key: ProtocolFieldKey): z.ZodType {
  switch (PROTOCOL_FIELDS[key].control) {
    case 'tags':
    case 'criteria':
      return listRule(LISTS[key] ?? {});
    case 'switch':
      return z.boolean();
    case 'stage':
      return z.record(z.string(), z.string());
    case 'reviewType':
      return z.string().nullable();
    case 'queries':
      return queriesRule;
    default:
      return textRule(TEXT[key]);
  }
}

export const PROTOCOL_RULES = Object.fromEntries(
  PROTOCOL_KEYS.map((key) => [key, ruleOf(key)]),
) as Record<ProtocolFieldKey, z.ZodType>;

type Shape = {[name: string]: z.ZodType | Shape};

function toObject(shape: Shape): z.ZodObject<Record<string, z.ZodType>> {
  return z.looseObject(
    Object.fromEntries(Object.entries(shape).map(([name, node]) => [name, node instanceof z.ZodType ? node : toObject(node)])),
  );
}

/** A loose nested schema holding only the leaves the user edited. */
function schemaOf(keys: ProtocolFieldKey[]) {
  const shape: Shape = {};
  for (const key of keys) {
    const parts = key.split('.');
    const leaf = parts.pop() as string;
    let node = shape;
    for (const part of parts) node = (node[part] ??= {}) as Shape;
    node[leaf] = PROTOCOL_RULES[key];
  }
  return toObject(shape);
}

export const protocolResolver: Resolver<ProtocolDocument, {read: ProtocolRead}> = (values, context, options) => {
  // Without the read there is nothing to measure an edit against: nothing is checked.
  if (!context) return {values, errors: {}};
  const edited = Object.keys(editsOf(values, context.read)) as ProtocolFieldKey[];
  // The schema is loose and nested by field, so it is typed as the document only here.
  const run = zodResolver(schemaOf(edited)) as unknown as Resolver<
    ProtocolDocument,
    {read: ProtocolRead}
  >;
  return run(values, context, options);
};
