import {describe, expect, it} from 'vitest';

import type {TemplateEntityTypeWithFields} from '@/hooks/extraction/useTemplateEntityTypes';
import type {FieldSave} from '@/stores/templateSaves';

import {publishBlockersOf} from './publishBlockers';

const field = (id: string, label: string, fieldType: string, options: string[] | null = null) => ({
  id,
  entity_type_id: 'sec',
  name: id,
  label,
  description: null,
  field_type: fieldType,
  is_required: false,
  allowed_values: options,
  llm_description: null,
  sort_order: 1,
});

const entityTypes = (fields: object[]) =>
  [
    {id: 'sec', name: 'sec', label: 'Study', cardinality: 'one', parent_entity_type_id: null, sort_order: 1, fields},
  ] as unknown as TemplateEntityTypeWithFields[];

const save = (overrides: Partial<FieldSave>): FieldSave => ({
  id: 1,
  choice: 1,
  kind: 'question',
  rowId: 'f1',
  label: 'Design',
  updates: {label: 'Study design'},
  status: 'failed',
  reason: 'offline',
  ...overrides,
});

describe('publishBlockersOf', () => {
  it('a complete form with everything saved has none', () => {
    expect(
      publishBlockersOf({
        entityTypes: entityTypes([field('f1', 'Design', 'select', ['RCT']), field('f2', 'Country', 'text')]),
        saves: [save({rowId: 'f2', status: 'saving'})],
        instructionUnsaved: false,
      }),
    ).toEqual([]);
  });

  it('names a choice without options, one choice or several', () => {
    const blockers = publishBlockersOf({
      entityTypes: entityTypes([field('f1', 'Design', 'select'), field('f2', 'Outcomes', 'multiselect', [])]),
      saves: [],
      instructionUnsaved: false,
    });
    expect(blockers.map((blocker) => blocker.text)).toEqual([
      '“Design” is a choice question without options. Add its options, or change its type.',
      '“Outcomes” is a choice question without options. Add its options, or change its type.',
    ]);
    expect(blockers[0].target).toEqual({kind: 'field', fieldId: 'f1', group: 'options'});
  });

  it('counts what was just typed, before the list is read again', () => {
    expect(
      publishBlockersOf({
        entityTypes: entityTypes([field('f1', 'Design', 'select')]),
        saves: [save({updates: {allowed_values: [{value: 'RCT', label: 'RCT'}]}, status: 'saved'})],
        instructionUnsaved: false,
      }),
    ).toEqual([]);
  });

  it('a refused change and an unsaved instruction both wait for the person', () => {
    const blockers = publishBlockersOf({
      entityTypes: entityTypes([field('f1', 'Design', 'text')]),
      saves: [save({}), save({id: 2, updates: {description: 'x'}})],
      instructionUnsaved: true,
    });
    expect(blockers.map((blocker) => blocker.target)).toEqual([
      {kind: 'template'},
      {kind: 'field', fieldId: 'f1'},
    ]);
    expect(blockers[1].text).toBe(
      'Your last change to “Study design” is not saved. Try again or undo it.',
    );
  });

  it('a refused change of a section names the section, and leads to it', () => {
    const blockers = publishBlockersOf({
      entityTypes: entityTypes([field('f1', 'Design', 'text')]),
      saves: [{id: 1, choice: 1, kind: 'section', rowId: 'sec', label: 'Study', updates: {label: 'Studies'}, status: 'failed', reason: 'offline'}],
      instructionUnsaved: false,
    });
    expect(blockers).toEqual([
      expect.objectContaining({
        text: 'Your last change to “Studies” is not saved. Try again or undo it.',
        target: {kind: 'section', sectionId: 'sec'},
      }),
    ]);
  });
});
