/**
 * Capturing and replaying a deleted section subtree (B-9d part 2).
 *
 * Deleting a section CASCADES: `extraction_fields_entity_type_id_fkey` and
 * `extraction_entity_types_parent_entity_type_id_fkey` are both ON DELETE
 * CASCADE, so removing a repeating group destroys its child sections and
 * every field beneath them. There is no soft-delete and no tombstone, so
 * Undo has to replay the whole subtree from a snapshot taken BEFORE the
 * delete — which is what makes these tests the load-bearing ones: a
 * snapshot that drops a property is a silent data loss the user asked to
 * reverse.
 */
import {describe, expect, it, vi} from 'vitest';

import {captureSection, replaySection, type ReplayProgress} from './sectionRestore';
import type {TemplateEntityTypeWithFields} from '@/hooks/extraction/useTemplateEntityTypes';

const GROUP = {
  id: 'grp',
  name: 'models',
  label: 'Models',
  description: 'the group',
  cardinality: 'many',
  is_required: true,
  parent_entity_type_id: null,
  entry_label: 'model',
  sort_order: 0,
  fields: [
    {
      id: 'f-grp',
      entity_type_id: 'grp',
      name: 'model_name',
      label: 'Model name',
      description: null,
      field_type: 'text',
      is_required: true,
      allowed_values: null,
      unit: null,
      allowed_units: null,
      // Non-defaults for every property the first B-9d ship dropped: a
      // capture that loses any of these is a lossy undo.
      llm_description: 'Quote the model name verbatim from the abstract',
      allow_other: true,
      other_label: 'Other model',
      other_placeholder: 'Name the model',
      allows_not_applicable: true,
      allows_not_evaluated: true,
      // Deliberately ABSENT: pre-0062 rows carry no such key, and the capture
      // must read that as "the marker was available", not as off.
      validation_schema: {minLength: 2},
      analysis_role: 'estimate',
      measure: 'c-statistic',
      is_entity_key: true,
      sort_order: 0,
    },
  ],
} as unknown as TemplateEntityTypeWithFields;

const CHILD = {
  id: 'child',
  name: 'performance',
  label: 'Performance',
  description: null,
  cardinality: 'one',
  is_required: false,
  parent_entity_type_id: 'grp',
  entry_label: null,
  sort_order: 1,
  fields: [
    {
      id: 'f-child',
      entity_type_id: 'child',
      name: 'auc',
      label: 'AUC',
      description: null,
      field_type: 'number',
      is_required: false,
      allowed_values: null,
      unit: null,
      allowed_units: null,
      sort_order: 0,
    },
  ],
} as unknown as TemplateEntityTypeWithFields;

const UNRELATED = {
  id: 'other',
  name: 'other',
  label: 'Other',
  cardinality: 'one',
  is_required: false,
  parent_entity_type_id: null,
  entry_label: null,
  sort_order: 2,
  fields: [],
} as unknown as TemplateEntityTypeWithFields;

// A THIRD level: a repeating group's child can itself own a subsection,
// and a two-level fixture cannot tell breadth-first from depth-first.
const GRANDCHILD = {
  id: 'gchild',
  name: 'calibration',
  label: 'Calibration',
  description: null,
  cardinality: 'one',
  is_required: false,
  parent_entity_type_id: 'child',
  entry_label: null,
  sort_order: 0,
  fields: [],
} as unknown as TemplateEntityTypeWithFields;

const TREE = [GROUP, CHILD, GRANDCHILD, UNRELATED];

describe('captureSection', () => {
  it('captures the section, its descendants and every field', () => {
    const snapshot = captureSection(TREE, 'grp');

    expect(snapshot).not.toBeNull();
    expect(snapshot!.sections.map((s) => s.id)).toEqual(['grp', 'child', 'gchild']);
    expect(snapshot!.sections[0]!.fields.map((f) => f.name)).toEqual(['model_name']);
    expect(snapshot!.sections[1]!.fields.map((f) => f.name)).toEqual(['auc']);
  });

  it('never captures a sibling the cascade would not have touched', () => {
    const snapshot = captureSection(TREE, 'grp');
    expect(snapshot!.sections.map((s) => s.id)).not.toContain('other');
  });

  it('captures is_required — the property the tree read used to drop', () => {
    // A replay that defaults this to false silently downgrades a required
    // section, which is exactly the "lossy undo" this slice refused to
    // ship until the read carried the column.
    const snapshot = captureSection(TREE, 'grp');
    expect(snapshot!.sections[0]!.isRequired).toBe(true);
    expect(snapshot!.sections[1]!.isRequired).toBe(false);
  });

  it('returns null for an unknown id rather than an empty snapshot', () => {
    // An empty snapshot would "restore" nothing and report success.
    expect(captureSection(TREE, 'ghost')).toBeNull();
  });

  it('captures the AI instruction, other-option, disposition flags and validation schema', () => {
    // All seven are present on the raw row at capture time and accepted by
    // the create endpoint — dropping any of them makes the restore lossy
    // while still reporting success.
    const snapshot = captureSection(TREE, 'grp');
    expect(snapshot!.sections[0]!.fields[0]).toMatchObject({
      aiInstruction: 'Quote the model name verbatim from the abstract',
      allowOther: true,
      otherLabel: 'Other model',
      otherPlaceholder: 'Name the model',
      allowsNotApplicable: true,
      allowsNotEvaluated: true,
      // Absent on the raw row, captured as TRUE — pre-0062 rows have no such
      // key and the marker WAS available then.
      allowsNoInformation: true,
      // 0101: the analysis mapping is captured, or Undo would unmap the field.
      analysisRole: 'estimate',
      measure: 'c-statistic',
      validationSchema: {minLength: 2},
    });
    // A row that never set them captures the server defaults, not undefined.
    expect(snapshot!.sections[1]!.fields[0]).toMatchObject({
      aiInstruction: null,
      allowOther: false,
      otherLabel: null,
      otherPlaceholder: null,
      allowsNotApplicable: false,
      allowsNotEvaluated: false,
      allowsNoInformation: true,
      analysisRole: null,
      measure: null,
      validationSchema: {},
    });
  });
});

describe('replaySection', () => {
  const fresh = (): ReplayProgress => ({sections: new Map(), fields: new Set()});
  function deps(overrides: Partial<Parameters<typeof replaySection>[1]> = {}) {
    return {
      createSection: vi.fn(async (_params: {parentEntityTypeId?: string | null}) => ({
        ok: true as const,
        data: {id: `new-${Math.random().toString(36).slice(2, 7)}`},
      })),
      insertField: vi.fn(async () => ({ok: true as const, data: {id: 'nf'}})),
      ...overrides,
    } as Parameters<typeof replaySection>[1];
  }

  it('recreates parents BEFORE children, re-parenting onto the new ids', async () => {
    // The child's captured parent id is dead — the cascade took it. It has
    // to be rewritten to the id the replayed parent just received.
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    const created: string[] = [];
    vi.mocked(d.createSection).mockImplementation(async (params) => {
      created.push(`${params.name}:${params.parentEntityTypeId ?? 'root'}`);
      return {ok: true, data: {id: `new-${params.name}`}};
    });

    const restoredRootId = await replaySection(snapshot, d, fresh());

    // The ROOT's new id comes back — Redo has no other handle on rows
    // that were re-created rather than un-tombstoned.
    expect(restoredRootId).toBe('new-models');
    expect(created).toEqual([
      'models:root',
      'performance:new-models',
      'calibration:new-performance',
    ]);
  });

  it('inserts each field into its OWN replayed section', async () => {
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    vi.mocked(d.createSection).mockImplementation(async (params) => ({
      ok: true,
      data: {id: `new-${params.name}`},
    }));

    await replaySection(snapshot, d, fresh());

    const targets = vi
      .mocked(d.insertField)
      .mock.calls.map((call) => `${call[0].name}->${call[0].entity_type_id}`);
    expect(targets).toEqual(['model_name->new-models', 'auc->new-performance']);
  });

  it('hands insertField the FULL captured payload — nothing silently dropped', async () => {
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    vi.mocked(d.createSection).mockImplementation(async (params) => ({
      ok: true,
      data: {id: `new-${params.name}`},
    }));

    await replaySection(snapshot, d, fresh());

    expect(d.insertField).toHaveBeenCalledWith({
      entity_type_id: 'new-models',
      name: 'model_name',
      label: 'Model name',
      description: null,
      field_type: 'text',
      is_required: true,
      allowed_values: null,
      unit: null,
      allowed_units: null,
      llm_description: 'Quote the model name verbatim from the abstract',
      allow_other: true,
      other_label: 'Other model',
      other_placeholder: 'Name the model',
      allows_not_applicable: true,
      allows_not_evaluated: true,
      allows_no_information: true,
      analysis_role: 'estimate',
      measure: 'c-statistic',
      is_entity_key: true,
      validation_schema: {minLength: 2},
      sort_order: 0,
    });
  });

  it('replays a legacy string[] option list as {value, label}[] — the field POST rejects bare strings', async () => {
    const legacy = {
      id: 'sel',
      name: 'design',
      label: 'Design',
      cardinality: 'one',
      is_required: false,
      parent_entity_type_id: null,
      entry_label: null,
      sort_order: 0,
      fields: [
        {
          id: 'f-sel',
          entity_type_id: 'sel',
          name: 'answer',
          label: 'Answer',
          field_type: 'select',
          allowed_values: ['Yes', 'No'],
          sort_order: 0,
        },
      ],
    } as unknown as TemplateEntityTypeWithFields;
    const snapshot = captureSection([legacy], 'sel')!;
    const d = deps();

    await replaySection(snapshot, d, fresh());

    expect(vi.mocked(d.insertField).mock.calls[0][0].allowed_values).toEqual([
      {value: 'Yes', label: 'Yes'},
      {value: 'No', label: 'No'},
    ]);
  });

  it('stops and reports failure when a section cannot be recreated', async () => {
    // Reporting success on a partial replay would leave the user believing
    // their subtree came back.
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    vi.mocked(d.createSection).mockResolvedValueOnce({
      ok: false,
      error: new Error('nope'),
    } as never);

    expect(await replaySection(snapshot, d, fresh())).toBeNull();
    expect(d.insertField).not.toHaveBeenCalled();
  });

  it('reports failure when a field cannot be restored', async () => {
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    vi.mocked(d.insertField).mockResolvedValueOnce({
      ok: false,
      error: new Error('nope'),
    } as never);

    expect(await replaySection(snapshot, d, fresh())).toBeNull();
  });

  it('goes on from where it failed: nothing is made twice', async () => {
    const snapshot = captureSection(TREE, 'grp')!;
    const d = deps();
    vi.mocked(d.createSection).mockImplementation(async (params) => ({ok: true, data: {id: `new-${params.name}`}}));
    vi.mocked(d.insertField).mockResolvedValueOnce({ok: true, data: {}}).mockResolvedValueOnce({ok: false, error: new Error('nope')});
    const progress = fresh();

    expect(await replaySection(snapshot, d, progress)).toBeNull();
    expect(await replaySection(snapshot, d, progress)).toBe('new-models');
    expect(vi.mocked(d.createSection).mock.calls.map(([params]) => params.name)).toEqual(['models', 'performance', 'calibration']);
    expect(vi.mocked(d.insertField).mock.calls.map(([payload]) => payload.name)).toEqual(['model_name', 'auc', 'auc']);
  });

  it('asks for the place that each section had', async () => {
    const d = deps();
    await replaySection(captureSection(TREE, 'grp')!, d, fresh());
    expect(vi.mocked(d.createSection).mock.calls.map(([params]) => params.sortOrder)).toEqual([0, 1, 0]);
  });

  it('posts the fallback noun for a legacy repeating section whose row carried none', async () => {
    // Every clone made before 0068 still has NULL on final_predictors /
    // numeric_performance; the create rule now requires a noun, so the
    // replay must supply the one every reader already falls back to —
    // otherwise Undo 422s and the deleted subtree is gone for good.
    const legacy = {
      ...GROUP,
      id: 'legacy',
      name: 'final_predictors',
      parent_entity_type_id: null,
      entry_label: null,
      fields: [],
    } as unknown as TemplateEntityTypeWithFields;
    const snapshot = captureSection([legacy], 'legacy')!;
    const d = deps();

    await replaySection(snapshot, d, fresh());

    expect(d.createSection).toHaveBeenCalledWith(
      expect.objectContaining({cardinality: 'many', entryLabel: 'entry'}),
    );
  });
});
