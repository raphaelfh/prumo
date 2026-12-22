import {describe, expect, it} from 'vitest';

import {protocolReadWith, protocolRead, sampleValue} from '@/test/helpers/protocolFixtures';
import {REVIEW_TYPES} from '@/types/project';

import {PROTOCOL_FIELDS, type FieldValue, type ProtocolFieldKey} from './fields';
import {prosperoMarkdown, protocolFilename} from './prosperoMarkdown';

const KEYS = (Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[]).filter((key) => key !== 'picots_enabled');
const LABELS = {
  population: 'Population',
  index_models: 'Index models',
  comparator_models: 'Comparators',
  outcomes: 'Outcomes',
  timing: 'Timing',
  setting_and_intended_use: 'Setting',
};
const full = () => protocolReadWith(Object.fromEntries(KEYS.map((key) => [key, sampleValue(key)]))).document;
const flat = (text: string) => text.replace(/\n+/g, ' ');

describe('prosperoMarkdown', () => {
  it('exports every field of the protocol', () => {
    const text = prosperoMarkdown(full(), LABELS, 'Project');
    for (const key of KEYS) {
      const value = sampleValue(key) as FieldValue;
      const control = PROTOCOL_FIELDS[key].control;
      if (Array.isArray(value)) for (const item of value) expect(text, key).toContain(item);
      else if (control === 'reviewType') expect(text, key).toContain(REVIEW_TYPES.diagnostic.label);
      else if (control === 'status') expect(text, key).toContain('Ongoing');
      else if (control === 'stage') expect(text, key).toMatch(/\| Pilot work \| Completed \|/);
      else if (control === 'switch') expect(text, key).toContain('Living systematic review:** Yes');
      else expect(text, key).toContain(value as string);
    }
    for (const label of Object.values(LABELS)) expect(text).toContain(label);
  });

  it('keeps the PROSPERO section order and falls back to the project name', () => {
    const text = prosperoMarkdown(protocolRead().document, LABELS, 'My project');
    const headings = [...text.matchAll(/^## .*$/gm)].map((m) => m[0]);
    expect(headings).toEqual([
      '## 1. Overview / Background',
      '## 2. Review Question & Eligibility',
      '## 3. Searches',
      '## 4. Methods',
      '## 5. Timeline & Stage',
      '## 6. Team, Funding & Admin',
    ]);
    expect(text.startsWith('# My project\n')).toBe(true);
    expect(text).toContain('| Pilot work | Not started |');
    expect(text).toContain('_Not specified_');
  });

  it('does not let a text break the structure', () => {
    const hostile = 'first\n# Fake heading\n## 6. Team, Funding & Admin\n---\n| a | b |';
    const read = protocolReadWith({
      review_title: 'Title\n# Injected',
      'protocol_metadata.funding': hostile,
      'protocol_metadata.named_contact': 'Ana\n## Injected',
      'protocol_metadata.review_stage': {pilot: 'a|b\nc', searching: 'started'},
      'eligibility_criteria.inclusion': ['x | y\n# z'],
    });
    const text = prosperoMarkdown(read.document, LABELS, 'P');
    expect([...text.matchAll(/^# .*$/gm)]).toHaveLength(1);
    expect([...text.matchAll(/^#{2,6} .*$/gm)].map((m) => m[0]).filter((h) => /Injected|Fake/.test(h))).toEqual([]);
    expect([...text.matchAll(/^## .*$/gm)]).toHaveLength(6);
    expect(text.split('\n').filter((l) => l === '---')).toEqual([]);
    const row = text.split('\n').find((l) => l.startsWith('| Pilot work'));
    expect(row?.match(/(?<!\\)\|/g)).toHaveLength(3);
    expect(flat(text)).toContain('Fake heading');
  });
});

describe('prosperoMarkdown setext lines', () => {
  it('escapes a body line of only = or - characters, of any length', () => {
    const read = protocolReadWith({'protocol_metadata.funding': 'Grant\n=\nmore\n-\nend\n====\n- - -\n--'});
    const text = prosperoMarkdown(read.document, LABELS, 'P');
    const body = text.split('\n').filter((row) => /^\\?[-=]/.test(row) || /^\\?- - -/.test(row));
    expect(body.length).toBeGreaterThan(0);
    for (const row of body) expect(row.startsWith('\\'), row).toBe(true);
  });
});

describe('protocolFilename', () => {
  it('slugs the project name', () => {
    expect(protocolFilename('My Project / 2026')).toBe('my-project-2026-prospero-protocol.md');
    expect(protocolFilename('')).toBe('protocol-prospero-protocol.md');
  });
});
