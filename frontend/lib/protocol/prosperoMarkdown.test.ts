import {describe, expect, it} from 'vitest';

import {protocolReadWith, protocolRead, readBeforeQueries, readBeforeTexts, sampleValue} from '@/test/helpers/protocolFixtures';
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
      else if (control === 'queries') {
        for (const [name, {query}] of Object.entries(value as Record<string, {query: string}>)) {
          expect(text, key).toContain(name);
          expect(text, key).toContain(query);
        }
      } else expect(text, key).toContain(value as string);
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

  it('writes the query of each database after the search strategy, by name, with where it came from', () => {
    const entry = (query: string, state = 'written', base = '') => ({query, state, base});
    const long = `${'x'.repeat(49_990)} the end`;
    const written = protocolReadWith({
      search_strategy: 'asthma[tiab]',
      'protocol_metadata.database_queries': {
        Scopus: entry('TITLE-ABS-KEY(asthma)', 'edited', 'f1'),
        'My\nbase': entry(long),
        Embase: entry('asthma:ti,ab,kw\n# Injected', 'converted', 'f1'),
      },
    });
    expect(prosperoMarkdown(written.document, LABELS, 'P')).toContain(
      [
        '### Search strategy\n\nasthma[tiab]',
        '#### Embase (converted from PubMed, not run on the site)\n\nasthma:ti,ab,kw\n\\# Injected',
        `#### My base\n\n${long}`,
        '#### Scopus (converted from PubMed, then edited, not run on the site)\n\nTITLE-ABS-KEY(asthma)',
        '### Other study identification methods',
      ].join('\n\n'),
    );
  });

  it('writes nothing of the other databases when none has a query, or the API has no such key', () => {
    const none = prosperoMarkdown(protocolReadWith({search_strategy: 'a'}).document, LABELS, 'P');
    expect(none).toContain('### Search strategy\n\na\n\n### Other study identification methods');
    expect(prosperoMarkdown(readBeforeQueries(protocolReadWith({search_strategy: 'a'})).document, LABELS, 'P')).toBe(none);
  });

  it('writes the planned use of AI when there is one, and no heading when there is none or no key', () => {
    const written = protocolReadWith({
      'protocol_metadata.certainty': 'GRADE',
      'protocol_metadata.planned_ai_use': 'Screening\n# Injected',
    });
    expect(prosperoMarkdown(written.document, LABELS, 'P')).toContain(
      '### Certainty of evidence\n\nGRADE\n\n### Planned use of AI\n\nScreening\n\\# Injected\n\n## 5. Timeline & Stage',
    );
    const blank = protocolReadWith({'protocol_metadata.planned_ai_use': '  '});
    for (const read of [protocolRead(), blank, readBeforeTexts()]) {
      const text = prosperoMarkdown(read.document, LABELS, 'P');
      expect(text).not.toContain('Planned use of AI');
      expect(text).toContain('### Certainty of evidence\n\n_Not specified_\n\n## 5. Timeline & Stage');
    }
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

describe('prosperoMarkdown by review type', () => {
  const WAITING = ['comparator_models', 'outcomes', 'timing'] as const;
  const SCOPING_LINE =
    '> PROSPERO does not accept scoping reviews. OSF Registries (`https://osf.io/registries`) does. The fields below are in PROSPERO\'s order.';

  it('a scoping review says where it can be registered, and leaves out an empty waiting element only', () => {
    const read = protocolReadWith({review_type: 'scoping', 'picots.comparator_models.exclusion': ['Surgery']});
    const text = prosperoMarkdown(read.document, {...LABELS, index_models: 'Concept'}, 'P', WAITING);
    expect(text.split('\n')[2]).toBe(SCOPING_LINE);
    expect(text).not.toContain('Formatted for PROSPERO');
    expect(text).toContain('#### Comparators\n_Not specified_\n- **Exclude:** Surgery');
    expect(text).toContain('#### Concept');
    expect(text).not.toContain('#### Outcomes');
    expect(text).not.toContain('#### Timing');
    expect(text).toContain('#### Population');
  });

  it('another type on screen keeps every element, whatever the read says waits', () => {
    const read = protocolReadWith({review_type: 'interventional'});
    const text = prosperoMarkdown(read.document, LABELS, 'P', WAITING);
    expect(text).toContain('#### Outcomes');
    expect(text).toContain('Formatted for PROSPERO');
  });

  it('a diagnostic review names the Target condition', () => {
    const read = protocolReadWith({review_type: 'diagnostic', condition_studied: 'Stroke'});
    const text = prosperoMarkdown(read.document, {...LABELS, condition_studied: 'Target condition'}, 'P');
    expect(text).toContain('**Target condition:** Stroke');
    expect(text).not.toContain('Condition studied');
  });

  it("an interventional review reads as today's", () => {
    const read = protocolReadWith({review_type: 'interventional', condition_studied: 'Stroke'});
    expect(prosperoMarkdown(read.document, LABELS, 'P')).toMatchInlineSnapshot(`
      "# P

      > Formatted for PROSPERO 2025/2026 (\`https://www.crd.york.ac.uk/PROSPERO/\`).

      ## 1. Overview / Background
      **Review title:** P
      **Original language title:** _Not specified_
      **Type of review:** Interventions
      **Living systematic review:** No
      **Condition studied:** Stroke

      ### Review question

      _Not specified_

      ### Rationale

      _Not specified_

      ### Context and setting

      _Not specified_

      ### Check for similar reviews

      _Not specified_

      ## 2. Review Question & Eligibility
      #### Population
      _Not specified_

      #### Index models
      _Not specified_

      #### Comparators
      _Not specified_

      #### Outcomes
      _Not specified_

      #### Timing
      _Not specified_

      #### Setting
      _Not specified_

      ### Cross-cutting eligibility criteria
      **Include:** _Not specified_
      **Exclude:** _Not specified_

      ### Types of study to be included
      **Study designs:** _Not specified_

      ### Study date restrictions

      _Not specified_

      ### Additional outcomes

      _Not specified_

      ## 3. Searches
      **Databases searched:** _Not specified_
      **Search start date:** _Not specified_
      **Search end date:** _Not specified_
      **Language restrictions:** _Not specified_
      **Keywords:** _Not specified_
      **Link to published search strategy:** _Not specified_

      ### Search strategy

      _Not specified_

      ### Other study identification methods

      _Not specified_

      ### Unpublished studies

      _Not specified_

      ## 4. Methods
      ### Study selection (screening)

      _Not specified_

      ### Data extraction

      _Not specified_

      ### Risk of bias (quality) assessment

      _Not specified_

      ### Strategy for data synthesis

      _Not specified_

      ### Analysis of subgroups or subsets

      _Not specified_

      ### Risk of bias due to missing results

      _Not specified_

      ### Certainty of evidence

      _Not specified_

      ## 5. Timeline & Stage
      **Anticipated or actual start date:** _Not specified_
      **Anticipated completion date:** _Not specified_
      **Review status:** _Not specified_

      | Stage | Status |
      | --- | --- |
      | Pilot work | Not started |
      | Formal searching | Not started |
      | Screening | Not started |
      | Data extraction | Not started |
      | Risk of bias / quality assessment | Not started |
      | Data synthesis | Not started |

      ### Publication and dissemination plans

      _Not specified_

      ## 6. Team, Funding & Admin
      **Named contact (guarantor):** _Not specified_
      **Named contact email:** _Not specified_
      **Organisational affiliation:** _Not specified_
      **Country:** _Not specified_
      **PROSPERO / OSF registration ID:** _Not specified_
      **Link to published protocol:** _Not specified_

      ### Funding sources / sponsors

      _Not specified_

      ### Conflicts of interest

      _Not specified_

      ### Other registration details

      _Not specified_

      ### Existing review of same topic by same authors

      _Not specified_

      ### Additional information

      _Not specified_
      "
    `);
  });
});
