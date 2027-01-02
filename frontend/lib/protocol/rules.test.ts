import {readFileSync} from 'node:fs';
import path from 'node:path';

import type {ResolverOptions} from 'react-hook-form';
import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';
import {applyEdits, PROTOCOL_FIELDS, type ProtocolDocument, type ProtocolFieldKey, type ProtocolRead} from './fields';
import {AI_CONTEXT_LIMIT, NOTE_LIMIT, PROTOCOL_RULES, protocolResolver} from './rules';

type Node = {
  $ref?: string;
  properties?: Record<string, Node>;
  anyOf?: Node[];
  additionalProperties?: Node;
  propertyNames?: Node;
  maxProperties?: number;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  items?: Node;
};
const schemas = (
  JSON.parse(readFileSync(path.resolve(process.cwd(), 'frontend/types/api/openapi.json'), 'utf8')) as {
    components: {schemas: Record<string, Node>};
  }
).components.schemas;

const deref = (node: Node): Node => (node.$ref ? deref(schemas[node.$ref.split('/').pop() as string]) : node);

function declared(key: ProtocolFieldKey): Node {
  let node = deref(schemas.ProtocolFieldsWrite);
  for (const part of key.split('.')) node = deref((node.properties as Record<string, Node>)[part]);
  return node;
}

const KEYS = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
const options = {fields: {}, names: [], shouldUseNativeValidation: false} as unknown as ResolverOptions<ProtocolDocument>;

describe('protocol rules', () => {
  it('declares for every field exactly the bounds the API declares', () => {
    const lists = KEYS.filter((key) => ['tags', 'criteria'].includes(PROTOCOL_FIELDS[key].control));
    const texts = KEYS.filter(
      (key) => !['tags', 'criteria', 'switch', 'stage', 'reviewType', 'queries'].includes(PROTOCOL_FIELDS[key].control),
    );
    expect(lists.length + texts.length).toBe(64);
    for (const key of texts) {
      const max = declared(key).maxLength;
      // no bound declared, no bound here
      const longest = max ?? 300_000;
      expect(PROTOCOL_RULES[key].safeParse('x'.repeat(longest)).success, key).toBe(true);
      if (max !== undefined) expect(PROTOCOL_RULES[key].safeParse('x'.repeat(max + 1)).success, key).toBe(false);
      expect(PROTOCOL_RULES[key].safeParse(`a\u0000b`).success, key).toBe(false);
    }
    for (const key of lists) {
      const node = declared(key);
      const item = node.items?.maxLength;
      const rule = PROTOCOL_RULES[key];
      expect(rule.safeParse(['x'.repeat(item ?? 300_000)]).success, key).toBe(true);
      if (item !== undefined) expect(rule.safeParse(['x'.repeat(item + 1)]).success, key).toBe(false);
      if (node.maxItems) {
        expect(rule.safeParse(Array.from({length: node.maxItems}, () => 'a')).success, key).toBe(true);
        expect(rule.safeParse(Array.from({length: node.maxItems + 1}, () => 'a')).success, key).toBe(false);
      } else {
        expect(rule.safeParse(Array.from({length: 500}, () => 'a')).success, key).toBe(true);
      }
    }
  });

  describe('the queries by database', () => {
    const KEY = 'protocol_metadata.database_queries';
    const node = declared(KEY);
    const fields = deref(node.additionalProperties as Node).properties as Record<string, Node>;
    const entry = (query: string, base = '') => ({query, state: 'written', base});
    const said = (value: unknown) => {
      const result = PROTOCOL_RULES[KEY].safeParse(value);
      return result.success ? [] : result.error.issues.map((issue) => issue.message);
    };
    const many = (n: number, query = 'a') => Object.fromEntries(Array.from({length: n}, (_, at) => [`Base ${at}`, entry(query)]));

    it('takes what the API takes, up to each of its bounds', () => {
      const [items, name, query, base] = [node.maxProperties, node.propertyNames?.maxLength, fields.query.maxLength, fields.base.maxLength] as number[];
      expect([items, name, query, base]).toEqual([20, 120, 50_000, 32]);
      expect(said({})).toEqual([]);
      expect(said(many(items))).toEqual([]);
      expect(said({['n'.repeat(name)]: entry('q'.repeat(query), 'b'.repeat(base))})).toEqual([]);
      expect(said(many(4, 'q'.repeat(50_000)))).toEqual([]);
    });

    it('says which database is over a bound, and which bound', () => {
      expect(said({Embase: entry('q'.repeat(50_001)), Scopus: entry('a')})).toEqual(['Embase: at most 50000 characters']);
      expect(said({Embase: entry('a', 'b'.repeat(33))})).toEqual(['Embase: its link to the PubMed strategy holds at most 32 characters']);
      expect(said({Embase: entry('a\u0000b')})).toEqual(['Embase: remove the null character (U+0000)']);
      expect(said({Embase: entry('')})).toEqual(['Embase: write a strategy, or remove it']);
      expect(said({['n'.repeat(121)]: entry('a')})).toEqual([`${'n'.repeat(40)}...: the name of a database holds 1 to 120 characters`]);
      expect(said({'': entry('a')})).toEqual([': the name of a database holds 1 to 120 characters']);
      expect(said(many(21))).toEqual(['At most 20 databases can have a strategy of their own']);
      expect(said({...many(4, 'q'.repeat(50_000)), Embase: entry('a')})).toEqual([
        'The strategies for other databases hold at most 200000 characters in all',
      ]);
    });

    it('counts characters as the server does, not the units of a JavaScript string', () => {
      const wide = (n: number) => '\u{1D538}'.repeat(n);
      expect(said({[wide(120)]: entry(wide(50_000), wide(32))})).toEqual([]);
      expect(said(many(4, wide(50_000)))).toEqual([]);
      expect(said({Embase: entry(wide(50_001))})).toEqual(['Embase: at most 50000 characters']);
      expect(said({Embase: entry('a', wide(33))})).toEqual(['Embase: its link to the PubMed strategy holds at most 32 characters']);
      // Cut between characters, never inside one.
      expect(said({[wide(121)]: entry('a')})).toEqual([`${wide(40)}...: the name of a database holds 1 to 120 characters`]);
      expect(said({...many(4, wide(50_000)), Embase: entry('a')})).toEqual([
        'The strategies for other databases hold at most 200000 characters in all',
      ]);
      // Half a pair is one character, as Python reads it.
      expect(said({Embase: entry('\uD835'.repeat(50_000))})).toEqual([]);
      expect(said({Embase: entry('\uD835'.repeat(50_001))})).toEqual(['Embase: at most 50000 characters']);
    });

    it('puts the error on the field, also for a name with dots, and only when it was edited', async () => {
      const over = {'a.b': entry('q'.repeat(50_001))};
      const read = protocolReadWith({[KEY]: over});
      expect((await protocolResolver(applyEdits(read.document, {review_title: 'New'}), {read}, options)).errors).toEqual({});
      const clean = protocolReadWith({});
      const result = await protocolResolver(applyEdits(clean.document, {[KEY]: over}), {read: clean}, options);
      expect(result.errors).toMatchObject({protocol_metadata: {database_queries: {message: 'a.b: at most 50000 characters'}}});
    });
  });

  it('holds a save note to what the API declares', () => {
    const note = schemas.ProtocolSave.properties?.note;
    expect(note?.anyOf?.find((node) => node.maxLength !== undefined)?.maxLength).toBe(NOTE_LIMIT);
  });

  it('says of the AI text the limit the renderer cuts it at', () => {
    // No schema declares it: the one source is the constant the renderer applies to the prompt.
    const renderer = readFileSync(path.resolve(process.cwd(), 'backend/app/services/project_ai_context.py'), 'utf8');
    expect(Number(/^MAX_REVIEW_CONTEXT_CHARS = (\d+)$/m.exec(renderer)?.[1])).toBe(AI_CONTEXT_LIMIT);
  });

  it('checks only edited fields', async () => {
    const read: ProtocolRead = protocolReadWith({'protocol_metadata.funding': 'x'.repeat(3000)});
    const untouched = applyEdits(read.document, {review_title: 'New'});
    expect((await protocolResolver(untouched, {read}, options)).errors).toEqual({});

    const touched = applyEdits(read.document, {'protocol_metadata.funding': 'x'.repeat(3001)});
    const result = await protocolResolver(touched, {read}, options);
    expect(result.errors).toMatchObject({protocol_metadata: {funding: {message: 'At most 2000 characters'}}});
  });

  it('puts a list bound on the list, not on an item', async () => {
    const read = protocolReadWith({});
    const values = applyEdits(read.document, {'eligibility_criteria.inclusion': ['a', 'x'.repeat(501)]});
    const result = await protocolResolver(values, {read}, options);
    expect(result.errors).toMatchObject({
      eligibility_criteria: {inclusion: {message: 'Each item holds at most 500 characters'}},
    });
  });
});
