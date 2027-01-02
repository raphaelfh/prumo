import {describe, expect, it} from 'vitest';

import {protocolRead, protocolReadWith, readBeforeQueries, sampleValue} from '@/test/helpers/protocolFixtures';
import {
  applyEdits,
  contentCount,
  editsOf,
  fieldId,
  fieldLabel,
  fieldsOf,
  openNeeds,
  PROTOCOL_FIELDS,
  readValue,
  sideOf,
  sameValue,
  type ProtocolFieldKey,
} from './fields';

const KEYS = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
const STAGE = {pilot: 'completed', searching: 'started', screening: 'not_started', extraction: 'not_started', rob: 'not_started', synthesis: 'not_started'};

describe('protocol fields', () => {
  it('has a place for all 69 fields, in the sections of the spec', () => {
    const count = (section: string) => KEYS.filter((key) => PROTOCOL_FIELDS[key].section === section).length;
    expect(KEYS).toHaveLength(69);
    expect({
      question: count('question'),
      eligibility: count('eligibility'),
      searches: count('searches'),
      methods: count('methods'),
      registration: count('registration'),
    }).toEqual({question: 9, eligibility: 27, searches: 9, methods: 8, registration: 16});
  });

  it('nests only the edited leaves and sends the stage whole', () => {
    const body = fieldsOf({
      'picots.population.inclusion': ['Adults', ' '],
      'protocol_metadata.review_stage': STAGE,
    });
    expect(body).toEqual({
      picots: {population: {inclusion: ['Adults']}},
      protocol_metadata: {review_stage: STAGE},
    });
    expect(Object.keys(body.protocol_metadata?.review_stage ?? {})).toHaveLength(6);
  });

  it('round-trips every field through applyEdits, editsOf and readValue', () => {
    const read = protocolRead();
    const edits = Object.fromEntries(KEYS.map((key) => [key, sampleValue(key)]));
    const document = applyEdits(read.document, edits);
    for (const key of KEYS) expect(readValue(document, key)).toEqual(sampleValue(key));
    expect(editsOf(document, read)).toEqual(edits);
    expect(editsOf(read.document, read)).toEqual({});
    // the document given is left alone
    expect(readValue(read.document, 'review_title')).toBe('');
  });

  it('counts a needed field emptied or filled before saving', () => {
    const read = protocolReadWith({review_keywords: ['one', 'two'], review_title: 'Title'});
    const open = (edits: Parameters<typeof openNeeds>[0]) => openNeeds(edits, read).map((need) => need.key);
    expect(open({})).toContain('review_keywords');
    expect(open({review_keywords: ['one', 'two', '  ']})).toContain('review_keywords');
    expect(open({review_keywords: ['one', 'two', 'three']})).not.toContain('review_keywords');
    expect(open({})).not.toContain('review_title');
    expect(open({review_title: '   '})).toContain('review_title');
    expect(openNeeds({}, read)).toHaveLength(22);
  });

  it('counts a field that holds a blank of a starting text, needed or not, and no other bracket', () => {
    const plan = 'protocol_metadata.screening_plan';
    const other = 'protocol_metadata.other_id_methods';
    const read = protocolReadWith({[plan]: 'By two reviewers.'});
    const open = (edits: Parameters<typeof openNeeds>[0]) => openNeeds(edits, read).map((need) => need.key);
    expect(open({[plan]: 'Or with [a third reviewer].'})).toContain(plan);
    expect(open({[plan]: 'As in others [12].'})).not.toContain(plan);
    expect(open({[other]: 'Only two, [name the two].'})).toContain(other);
    expect(open({[other]: 'Experts.'})).not.toContain(other);
  });

  it('an unedited field takes the server\'s word, an edited one is counted', () => {
    const read = protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false});
    read.needs = read.needs.map((need) => (need.key === 'review_type' ? {...need, missing: true} : need));
    const typeOpen = (edits: Parameters<typeof openNeeds>[0]) => openNeeds(edits, read).some((need) => need.key === 'review_type');
    expect(typeOpen({})).toBe(true);
    expect(typeOpen({review_type: 'diagnostic'})).toBe(false);
    expect(typeOpen({review_type: null})).toBe(true);
  });

  it('compares by content: blank and padded list items and the stage key order are ignored', () => {
    expect(sameValue(['a', ' ', ' b '], ['a', 'b'])).toBe(true);
    expect(sameValue(['a'], ['a', 'b'])).toBe(false);
    expect(sameValue({pilot: 'started', rob: 'not_started'}, {rob: 'not_started', pilot: 'started'})).toBe(true);
    expect(sameValue('a ', 'a')).toBe(false);
    expect(contentCount({pilot: 'not_started'})).toBe(0);
    expect(contentCount(STAGE)).toBe(1);
  });

  it('compares a slot description stripped, as the server stores it, and other text exactly', () => {
    expect(sameValue('a ', 'a', 'picots.population.description')).toBe(true);
    expect(sameValue(' a', 'a', 'picots.timing.description')).toBe(true);
    expect(sameValue('a ', 'a', 'review_title')).toBe(false);
    expect(sameValue('a ', 'a', 'eligibility_criteria.notes')).toBe(false);
    const read = protocolReadWith({'picots.population.description': 'a'});
    expect(editsOf(applyEdits(read.document, {'picots.population.description': 'a '}), read)).toEqual({});
  });

  it('labels a slot by the server and its lists with the slot in front', () => {
    const labels = {population: 'Population'};
    expect(fieldLabel('picots.population.description', labels)).toBe('Population');
    expect(fieldLabel('picots.population.inclusion', labels)).toBe('Population: Include');
    expect(fieldLabel('eligibility_criteria.exclusion', labels)).toBe('General criteria: Exclude');
    // No label from the server: the side alone, never a colon with no owner before it.
    expect(fieldLabel('picots.outcomes.inclusion', labels)).toBe('Include');
    expect(fieldId('protocol_metadata.funding')).toBe('protocol-protocol_metadata-funding');
  });
});

describe('the queries by database', () => {
  const KEY = 'protocol_metadata.database_queries';
  const entry = (query: string, state = 'written', base = '') => ({query, state, base});
  const stored = {Embase: entry('a', 'converted', 'f1'), 'Web.of.Science': entry('b'), ['__proto__']: entry('c')};

  it('an untouched form is not edited, whatever the order of the keys', () => {
    const read = protocolReadWith({[KEY]: stored});
    const other = {['__proto__']: {base: '', state: 'written', query: 'c'}, 'Web.of.Science': entry('b'), Embase: entry('a', 'converted', 'f1')};
    expect(editsOf(structuredClone(read.document), read)).toEqual({});
    expect(editsOf(applyEdits(read.document, {[KEY]: other}), read)).toEqual({});
  });

  it.each([
    ['a text', {...stored, Embase: entry('A', 'converted', 'f1')}],
    ['a state', {...stored, Embase: entry('a', 'edited', 'f1')}],
    ['a base', {...stored, Embase: entry('a', 'converted', 'f2')}],
    ['one more', {...stored, CINAHL: entry('d')}],
    ['another name', {EMBASE: stored.Embase, 'Web.of.Science': entry('b'), ['__proto__']: entry('c')}],
    ['one less, named as a built-in', {Embase: stored.Embase, 'Web.of.Science': entry('b')}],
    ['none', {}],
  ])('%s that differs is an edit, sent whole', (_what, mine) => {
    const read = protocolReadWith({[KEY]: stored});
    const edits = editsOf(applyEdits(read.document, {[KEY]: mine}), read);
    expect(Object.keys(edits)).toEqual([KEY]);
    expect(Object.entries(fieldsOf(edits).protocol_metadata?.database_queries ?? {})).toEqual(Object.entries(mine));
  });

  it('copies deep: the document and the body hold nothing of the value given', () => {
    const mine = {Embase: entry('a')};
    const read = protocolRead();
    const document = applyEdits(read.document, {[KEY]: mine});
    const body = fieldsOf({[KEY]: mine});
    mine.Embase.query = 'changed';
    expect(readValue(document, KEY)).toEqual({Embase: entry('a')});
    expect(body.protocol_metadata?.database_queries).toEqual({Embase: entry('a')});
  });

  it('counts its entries; none is empty', () => {
    expect(contentCount({})).toBe(0);
    expect(contentCount({Embase: entry('a')})).toBe(1);
    expect(contentCount(stored)).toBe(3);
  });

  it('an API without the key reads as no query, and a save of another field never sends it', () => {
    const read = readBeforeQueries();
    expect(readValue(read.document, KEY)).toEqual({});
    const edits = editsOf(applyEdits(read.document, {'protocol_metadata.funding': 'None'}), read);
    expect(fieldsOf(edits)).toEqual({protocol_metadata: {funding: 'None'}});
  });
});

describe('sideOf', () => {
  it('says which side a criteria list is on', () => {
    expect(sideOf('picots.outcomes.inclusion')).toBe('include');
    expect(sideOf('eligibility_criteria.exclusion')).toBe('exclude');
  });
});
