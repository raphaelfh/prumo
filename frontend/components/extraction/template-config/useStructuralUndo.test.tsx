/**
 * B-6 T5: single-slot Undo on structural moves (panel decision 1).
 *
 * NEW file by design (decision 10) — the panel test file sits at its
 * file-size ratchet ceiling. Two layers:
 *
 * 1. Hook contract (renderHook harness): the toast arms only AFTER
 *    `settled` resolves true, under ONE fixed toast id (same-id push
 *    REPLACES the live toast — the single-slot dismiss); the Undo click
 *    re-dispatches through the RAW dispatcher with the gesture-time
 *    `from` slot and the field re-resolved BY ID from the LATEST tree;
 *    an undo arms no second Undo toast; a field deleted meanwhile
 *    downgrades the click to a gentle info toast.
 * 2. Panel wiring: BOTH chokepoints (⌘⇧ chord and the inspector Section
 *    combobox) dispatch through the wrapper, and a full undo round-trip
 *    re-enters the real serialized dispatcher (inverse renumber write +
 *    the SAME live region announcing — no double-announce).
 *
 * Copy is deliberately NOT mocked — the tests pin the real strings.
 */
import {act, fireEvent, render, renderHook, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

// The panel mounts TemplateInspector, whose section pane reaches
// templateService -> apiClient -> the supabase client, which throws on
// import when env is absent (CI). Mocking the service keeps the module
// tree out of these grid tests.
vi.mock('@/services/templateService', () => ({updateSection: vi.fn()}));
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: () => null}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    // useStructuralHistory clears the shared slot when a button or the
    // toast action consumes it.
    dismiss: vi.fn(),
  }),
}));
vi.mock('@/hooks/extraction/useTemplateEntityTypes', () => ({
  useTemplateEntityTypes: vi.fn(),
}));
vi.mock('@/hooks/extraction/useFieldSaves', () => ({
  useFieldSaves: vi.fn(),
  keepRefusedEdit: vi.fn(),
}));
vi.mock('@/hooks/extraction/useInsertTemplateField', () => ({
  useInsertTemplateField: vi.fn(),
}));
vi.mock('@/hooks/extraction/useMoveTemplateField', () => ({
  useMoveTemplateField: vi.fn(),
}));
vi.mock('@/hooks/extraction/useReorderTemplateFields', () => ({
  useReorderTemplateFields: vi.fn(),
}));
vi.mock('@/hooks/extraction/useTemplateRepublish', () => ({
  useTemplateConfigCaches: vi.fn(),
}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({
  useContainerNarrow: vi.fn(() => false),
}));

import {toast} from 'sonner';

import {TooltipProvider} from '@/components/ui/tooltip';
import {useInsertTemplateField} from '@/hooks/extraction/useInsertTemplateField';
import {useMoveTemplateField} from '@/hooks/extraction/useMoveTemplateField';
import {useReorderTemplateFields} from '@/hooks/extraction/useReorderTemplateFields';
import {useTemplateEntityTypes} from '@/hooks/extraction/useTemplateEntityTypes';
import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {useFieldSaves} from '@/hooks/extraction/useFieldSaves';

import {TemplateConfigGridPanel} from './TemplateConfigGridPanel';

import type {TemplateSectionActions} from './TemplateGrid';
import {buildTemplateTree, findField, type GridField, type GridSection} from './templateTree';
import type {FieldMoveRecord} from './useMoveFieldTo';
import {
  STRUCTURAL_UNDO_TOAST_ID,
  useStructuralHistory,
} from './useStructuralHistory';
import {useStructuralUndo, type FieldWrite} from './useStructuralUndo';
import {NO_FOCUS_REQUEST} from './useTemplateFocus';

const field = (
  id: string,
  entityTypeId: string,
  name: string,
  label: string,
  sortOrder: number,
) => ({
  id,
  entity_type_id: entityTypeId,
  name,
  label,
  description: null,
  field_type: 'text',
  is_required: false,
  allowed_values: null,
  llm_description: null,
  sort_order: sortOrder,
});

const sections = [
  {id: 'sec1', name: 'basics', label: 'Basics', sort_order: 1},
  {id: 'sec2', name: 'outcomes', label: 'Outcomes', sort_order: 2},
];

const treeOf = (fields: ReturnType<typeof field>[]) =>
  buildTemplateTree(sections, fields);

const baseFields = [
  field('f1', 'sec1', 'k_alpha', 'Alpha', 1),
  field('f2', 'sec1', 'k_beta', 'Beta', 2),
  field('f3', 'sec1', 'k_gamma', 'Gamma', 3),
  field('f4', 'sec2', 'k_delta', 'Delta', 1),
];

const mustField = (tree: GridSection[], id: string) => {
  const found = findField(tree, id);
  if (!found) throw new Error(`test tree is missing field ${id}`);
  return found;
};

/** The toast mock's nth call, with the action narrowed for clicking. */
const toastCall = (index = 0) => {
  const call = vi.mocked(toast).mock.calls[index] as unknown as [
    string,
    {id?: string; duration?: number; action?: {label: string; onClick: (event: unknown) => void}},
  ];
  return {message: call[0], data: call[1]};
};

const clickUndo = (index = 0) => {
  const {data} = toastCall(index);
  if (!data.action) throw new Error('toast call carries no action');
  act(() => data.action?.onClick({}));
};

/** Flush pending microtasks (settled chains). */
const flush = () => act(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Layer 1 — hook contract (renderHook + a mocked dispatcher)
// ---------------------------------------------------------------------------

const record = (ok: boolean, from = {sectionId: 'sec1', index: 1}): FieldMoveRecord => ({
  from,
  to: {sectionId: 'sec2', index: 1},
  settled: Promise.resolve(ok),
});

/** Writes the edits of one choice; the tests of an edit read its calls. */
const saveFields = vi.fn(async (_edits: readonly FieldWrite[]) => true);

function renderUndo(dispatcher: (
  field: ReturnType<typeof mustField>,
  toSectionId: string,
  toIndex: number,
) => FieldMoveRecord | null) {
  // The REAL slot, not a stub: the toast's action delegates to it, so a
  // stub would leave every "clicking Undo re-dispatches" assertion below
  // testing nothing but the delegation.
  return renderHook(
    ({tree}: {tree: GridSection[]}) => {
      const history = useStructuralHistory();
      return {...useStructuralUndo({tree, moveFieldTo: dispatcher, saveFields, history}), history};
    },
    {initialProps: {tree: treeOf(baseFields)}},
  );
}

describe('useStructuralUndo — hook contract', () => {
  it('arms the 6s single-slot toast only AFTER settled resolves true', async () => {
    const dispatcher = vi.fn(() => record(true));
    const {result} = renderUndo(dispatcher);
    const beta = mustField(treeOf(baseFields), 'f2');
    const returned = result.current.moveFieldWithUndo(beta, 'sec2', 1);
    expect(returned).not.toBeNull(); // the record passes through to callers
    expect(toast).not.toHaveBeenCalled(); // never before the write lands
    await flush();
    expect(toast).toHaveBeenCalledTimes(1);
    const {message, data} = toastCall();
    expect(message).toBe('Moved Beta');
    expect(data.id).toContain(STRUCTURAL_UNDO_TOAST_ID);
    expect(data.duration).toBe(6000);
    expect(data.action?.label).toBe('Undo');
  });

  it('a failed write (settled=false) arms NO undo toast — the hooks own the error', async () => {
    const dispatcher = vi.fn(() => record(false));
    const {result} = renderUndo(dispatcher);
    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f2'), 'sec2', 1);
    await flush();
    expect(toast).not.toHaveBeenCalled();
  });

  it('a NEW structural mutation replaces the live toast — same slot id both times', async () => {
    const dispatcher = vi.fn(() => record(true));
    const {result} = renderUndo(dispatcher);
    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f2'), 'sec2', 1);
    await flush();
    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f3'), 'sec2', 0);
    await flush();
    expect(toast).toHaveBeenCalledTimes(2);
    expect(toastCall(0).data.id).toContain(STRUCTURAL_UNDO_TOAST_ID);
    expect(toastCall(1).data.id).toBe(toastCall(0).data.id);
  });

  it('undo re-dispatches the RAW dispatcher: from-slot + the CURRENT field by id, no second toast', async () => {
    const dispatcher = vi.fn(() => record(true, {sectionId: 'sec1', index: 1}));
    const {result, rerender} = renderUndo(dispatcher);
    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f2'), 'sec2', 1);
    await flush();
    // The tree refetched meanwhile: same id, DIFFERENT object (renamed).
    const renamed = baseFields.map((f) =>
      f.id === 'f2' ? {...f, label: 'Beta v2'} : f,
    );
    rerender({tree: treeOf(renamed)});
    clickUndo();
    expect(dispatcher).toHaveBeenCalledTimes(2);
    // exactIndex: the restore lands at the CAPTURED slot even when the
    // destination collapsed meanwhile (no append-to-end on undo).
    expect(dispatcher).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({id: 'f2', label: 'Beta v2'}),
      'sec1',
      1,
      {exactIndex: true},
    );
    await flush();
    // An undo is not a new undoable: the revert armed NO fresh toast.
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('undo of a field deleted meanwhile downgrades to a gentle info toast', async () => {
    const dispatcher = vi.fn(() => record(true));
    const {result, rerender} = renderUndo(dispatcher);
    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f2'), 'sec2', 1);
    await flush();
    rerender({tree: treeOf(baseFields.filter((f) => f.id !== 'f2'))});
    clickUndo();
    expect(dispatcher).toHaveBeenCalledTimes(1); // no write dispatched
    expect(toast.info).toHaveBeenCalledWith(
      'This question is no longer in the form, so there is nothing to undo',
    );
    expect(toast).toHaveBeenCalledTimes(1); // and no new undo toast either
  });
});

// ---------------------------------------------------------------------------
// Layer 2 — panel wiring (both chokepoints + a full undo round-trip)
// ---------------------------------------------------------------------------

const entityTypesOf = (fields: ReturnType<typeof field>[]) =>
  sections.map((section) => ({
    ...section,
    description: null,
    cardinality: 'one',
    parent_entity_type_id: null,
    fields: fields.filter((f) => f.entity_type_id === section.id),
  }));

const sectionActions: TemplateSectionActions = {
  onDelete: vi.fn(),
  onAddPerGroupSection: vi.fn(),
};

/** DOM .focus() runs the grid's focusin sync — act-wrap outside userEvent. */
const focusEl = (el: HTMLElement) => act(() => el.focus());

const chord = (el: Element, key: 'ArrowUp' | 'ArrowDown') =>
  fireEvent.keyDown(el, {key, shiftKey: true, metaKey: true});

let currentEntityTypes: ReturnType<typeof entityTypesOf>;
let moveMutateAsync: ReturnType<typeof vi.fn>;
let reorderMutateAsync: ReturnType<typeof vi.fn>;

beforeEach(() => {
  currentEntityTypes = entityTypesOf(baseFields);
  moveMutateAsync = vi.fn(async () => ({}) as never);
  reorderMutateAsync = vi.fn(async () => undefined);
  vi.mocked(useMoveTemplateField).mockReturnValue({
    mutateAsync: moveMutateAsync,
  } as unknown as ReturnType<typeof useMoveTemplateField>);
  vi.mocked(useReorderTemplateFields).mockReturnValue({
    mutateAsync: reorderMutateAsync,
  } as unknown as ReturnType<typeof useReorderTemplateFields>);
  vi.mocked(useTemplateConfigCaches).mockReturnValue({
    confirmStructure: async () => undefined,
    readStructure: () => undefined,
    isListed: () => true,
    invalidateStructure: vi.fn(async () => undefined),
    invalidateAll: vi.fn(async () => undefined),
    invalidateAfterDiscard: vi.fn(async () => undefined),
    invalidateAfterImport: vi.fn(async () => undefined),
  });
  // Implementation (not value): the round-trip test refetches a MOVED
  // order after the write, exactly like the real invalidation would.
  vi.mocked(useTemplateEntityTypes).mockImplementation(
    () =>
      ({
        entityTypes: currentEntityTypes as never,
        isLoading: false,
        isError: false,
        error: null,
      }) as unknown as ReturnType<typeof useTemplateEntityTypes>,
  );
  vi.mocked(useFieldSaves).mockReturnValue({
    saves: [],
    save: vi.fn(async () => true),
    saveSection: vi.fn(),
    retry: vi.fn(),
    undo: vi.fn(),
  });
  vi.mocked(useInsertTemplateField).mockReturnValue({
    enqueueInsert: vi.fn(() => ({clientKey: 'pending-1', name: 'x'})),
    enqueueUpdate: vi.fn(),
  } as unknown as ReturnType<typeof useInsertTemplateField>);
});

/** The panel with the REAL slot behind it: these tests click the toast's
 * Undo, which now routes through the history, so a stub would short the
 * very wiring under test. */
function PanelWithHistory() {
  const history = useStructuralHistory();
  return (
    <TemplateConfigGridPanel
      projectId="p1"
      templateId="t1"
      onDeleteField={vi.fn()}
      history={history}
      sectionActions={sectionActions}
      onAddSection={vi.fn()}
      onAddGroup={vi.fn()}
      instruction={{draft: null, onDraftChange: vi.fn()}}
      focusRequest={NO_FOCUS_REQUEST}
    />
  );
}

function renderPanel() {
  // dnd-kit's DndContext (T6) contributes its own role="status" live
  // region portaled to document.body — panel-region queries scope to
  // the render container.
  return render(
    <TooltipProvider>
      <PanelWithHistory />
    </TooltipProvider>,
  );
}

describe('TemplateConfigGridPanel — undo wiring', () => {
  it('the chord chokepoint arms the undo toast on success', async () => {
    renderPanel();
    const beta = screen.getByRole('button', {name: 'Beta'});
    focusEl(beta);
    chord(beta, 'ArrowDown');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toastCall().message).toBe('Moved Beta');
    expect(toastCall().data.id).toContain(STRUCTURAL_UNDO_TOAST_ID);
  });

  it('the combobox chokepoint arms the same single-slot toast', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', {name: 'Beta'}));
    await user.selectOptions(screen.getByLabelText('Section'), 'sec2');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toastCall().message).toBe('Moved Beta');
    expect(toastCall().data.id).toContain(STRUCTURAL_UNDO_TOAST_ID);
  });

  it('a failed write arms no undo toast', async () => {
    reorderMutateAsync.mockRejectedValueOnce(new Error('rls said no'));
    renderPanel();
    const beta = screen.getByRole('button', {name: 'Beta'});
    focusEl(beta);
    chord(beta, 'ArrowDown');
    await flush();
    expect(toast).not.toHaveBeenCalled();
  });

  it('undo into a meanwhile-collapsed source restores the CAPTURED index — never append-to-end', async () => {
    const user = userEvent.setup();
    // The cross-section move "lands": Beta leaves Basics for Outcomes' end.
    moveMutateAsync.mockImplementationOnce(async () => {
      currentEntityTypes = entityTypesOf([
        field('f1', 'sec1', 'k_alpha', 'Alpha', 1),
        field('f3', 'sec1', 'k_gamma', 'Gamma', 2),
        field('f4', 'sec2', 'k_delta', 'Delta', 1),
        field('f2', 'sec2', 'k_beta', 'Beta', 2),
      ]);
      return {} as never;
    });
    renderPanel();
    await user.click(screen.getByRole('button', {name: 'Beta'}));
    await user.selectOptions(screen.getByLabelText('Section'), 'sec2');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    // The SOURCE section collapses before the user reaches for Undo.
    await user.click(screen.getByRole('button', {name: /Collapse section — Basics/}));
    clickUndo();
    await waitFor(() => expect(moveMutateAsync).toHaveBeenCalledTimes(2));
    // from = {sec1, index 1}: the restore lands at sort_order 2 — the
    // collapsed-destination append (sort_order 3) must NOT apply to undo.
    expect(moveMutateAsync).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fieldId: 'f2',
        entityTypeId: 'sec1',
        sortOrder: 2,
      }),
    );
  });

  it('undo round-trip: the inverse write re-enters the dispatcher and announces — no new toast', async () => {
    // The chord's renumber "lands": the refetched order is [A, C, B].
    reorderMutateAsync.mockImplementationOnce(async () => {
      currentEntityTypes = entityTypesOf([
        field('f1', 'sec1', 'k_alpha', 'Alpha', 1),
        field('f3', 'sec1', 'k_gamma', 'Gamma', 2),
        field('f2', 'sec1', 'k_beta', 'Beta', 3),
        field('f4', 'sec2', 'k_delta', 'Delta', 1),
      ]);
    });
    const {container} = renderPanel();
    const beta = screen.getByRole('button', {name: 'Beta'});
    focusEl(beta);
    chord(beta, 'ArrowDown');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    // The announcement re-render served the refetched (moved) tree.
    await waitFor(() =>
      expect(within(container).getByRole('status')).toHaveTextContent(
        'Moved Beta to Basics, position 3 of 3',
      ),
    );
    clickUndo();
    await waitFor(() => expect(reorderMutateAsync).toHaveBeenCalledTimes(2));
    // Inverse planned from the LATEST order [A,C,B]: back to [A,B,C].
    expect(reorderMutateAsync).toHaveBeenNthCalledWith(2, {
      updates: [
        {id: 'f1', sort_order: 1},
        {id: 'f2', sort_order: 2},
        {id: 'f3', sort_order: 3},
      ],
    });
    expect(moveMutateAsync).not.toHaveBeenCalled();
    // The undo announces through the SAME single live region (an undo is
    // a move — it rides the dispatcher's announcement, nothing doubles).
    await waitFor(() =>
      expect(within(container).getByRole('status')).toHaveTextContent(
        'Moved Beta to Basics, position 2 of 3',
      ),
    );
    expect(within(container).getAllByRole('status')).toHaveLength(1);
    // And it armed NO fresh undo toast — an undo is not a new undoable.
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe('useStructuralUndo — details', () => {
  const dispatcher = vi.fn(() => record(true));

  it('one change is one step; Undo writes back what was there', async () => {
    const {result} = renderUndo(dispatcher);
    void result.current.editFieldsWithUndo([{fieldId: 'f2', updates: {label: 'Beta 2'}}], 'Beta');
    await flush();
    // Said by the toolbar's Undo, not by a message over the pane.
    expect(toast).not.toHaveBeenCalled();
    expect(result.current.history.undoStep?.label).toBe('Changed Beta');

    act(() => result.current.history.undo());
    await flush();
    expect(saveFields.mock.calls.map(([[{updates}]]) => updates)).toEqual([
      {label: 'Beta 2'},
      {label: 'Beta'},
    ]);
  });

  it('a change of type says so: it takes the options away', async () => {
    const {result} = renderUndo(dispatcher);
    void result.current.editFieldsWithUndo(
      [{fieldId: 'f2', updates: {field_type: 'number', allowed_values: null}}],
      'Beta',
    );
    await flush();
    expect(toastCall().message).toBe('Changed Beta');
  });

  it('a refused change offers no Undo', async () => {
    saveFields.mockResolvedValueOnce(false);
    const {result} = renderUndo(dispatcher);
    void result.current.editFieldsWithUndo([{fieldId: 'f2', updates: {label: 'X'}}], 'Beta');
    await flush();
    expect(result.current.history.undoStep).toBeNull();
  });

  it('two writes of one choice go back together, in the opposite order', async () => {
    const {result} = renderUndo(dispatcher);
    void result.current.editFieldsWithUndo(
      [
        {fieldId: 'f1', updates: {is_entity_key: false}},
        {fieldId: 'f2', updates: {is_entity_key: true}},
      ],
      'Basics',
    );
    await flush();

    act(() => result.current.history.undo());
    await flush();
    expect(saveFields.mock.calls[1][0].map(({field, updates}) => [field.id, updates])).toEqual([
      ['f2', {is_entity_key: false}],
      ['f1', {is_entity_key: false}],
    ]);
  });
});

describe('useStructuralUndo — delete (B-9d)', () => {
  function renderDeleteUndo(
    deleteField: (fieldId: string) => Promise<boolean>,
    restoreField: (
      field: GridField,
      sectionId: string,
      index: number,
    ) => Promise<string | null>,
  ) {
    return renderHook(
      ({tree}: {tree: GridSection[]}) => {
        const history = useStructuralHistory();
        return {
          ...useStructuralUndo({
            tree,
            moveFieldTo: vi.fn(() => record(true)),
            saveFields,
            deleteField,
            restoreField,
            history,
          }),
          history,
        };
      },
      {initialProps: {tree: treeOf(baseFields)}},
    );
  }

  it('arms the undo toast only after the delete actually lands', async () => {
    const deleteField = vi.fn(async (_fieldId: string) => true);
    const restoreField = vi.fn(
      async (_field: GridField, _sectionId: string, _index: number) => 'f2-restored',
    );
    const {result} = renderDeleteUndo(deleteField, restoreField);
    const beta = mustField(treeOf(baseFields), 'f2');

    void result.current.deleteFieldWithUndo(beta);
    expect(toast).not.toHaveBeenCalled();
    await flush();

    expect(deleteField).toHaveBeenCalledWith('f2');
    expect(toast).toHaveBeenCalledTimes(1);
    const {message, data} = toastCall();
    expect(message).toBe('Deleted Beta');
    expect(data.id).toContain(STRUCTURAL_UNDO_TOAST_ID);
    expect(data.duration).toBe(6000);
  });

  it('a refused delete arms NO undo — the mutation hook owns that error', async () => {
    // The six ON DELETE RESTRICT field_id FKs mean a field holding
    // recorded work cannot be deleted at all. There is nothing to undo,
    // and offering Undo on a delete that never happened would be a lie.
    const deleteField = vi.fn(async (_fieldId: string) => false);
    const restoreField = vi.fn(
      async (_field: GridField, _sectionId: string, _index: number) => 'f2-restored',
    );
    const {result} = renderDeleteUndo(deleteField, restoreField);

    void result.current.deleteFieldWithUndo(mustField(treeOf(baseFields), 'f2'));
    await flush();

    expect(toast).not.toHaveBeenCalled();
    expect(restoreField).not.toHaveBeenCalled();
  });

  it('Undo restores the field into the exact slot it was deleted from', async () => {
    const deleteField = vi.fn(async (_fieldId: string) => true);
    const restoreField = vi.fn(
      async (_field: GridField, _sectionId: string, _index: number) => 'f2-restored',
    );
    const {result} = renderDeleteUndo(deleteField, restoreField);
    // Beta sits at index 1 of sec1 in the fixture tree.
    const beta = mustField(treeOf(baseFields), 'f2');

    void result.current.deleteFieldWithUndo(beta);
    await flush();
    clickUndo();
    await flush();

    expect(restoreField).toHaveBeenCalledTimes(1);
    const [restored, sectionId, index] = restoreField.mock.calls[0];
    expect(restored.id).toBe('f2');
    expect(restored.label).toBe('Beta');
    expect(sectionId).toBe('sec1');
    expect(index).toBe(1);
  });

  it('Undo hands restoreField the select field with its {value, label} options intact', async () => {
    const deleteField = vi.fn(async (_fieldId: string) => true);
    const restoreField = vi.fn(
      async (_field: GridField, _sectionId: string, _index: number) => 'f5-restored',
    );
    const select = {
      ...field('f5', 'sec2', 'k_design', 'Design', 2),
      field_type: 'select',
      allowed_values: [{value: 'coh', label: 'Cohort'}],
    };
    const tree = buildTemplateTree(sections, [...baseFields, select]);
    const {result} = renderHook(
      ({tree: t}: {tree: GridSection[]}) => {
        const history = useStructuralHistory();
        return useStructuralUndo({
          tree: t,
          moveFieldTo: vi.fn(() => record(true)),
          saveFields,
          deleteField,
          restoreField,
          history,
        });
      },
      {initialProps: {tree}},
    );

    void result.current.deleteFieldWithUndo(mustField(tree, 'f5'));
    await flush();
    clickUndo();
    await flush();

    expect(restoreField.mock.calls[0][0].allowedValues).toEqual([{value: 'coh', label: 'Cohort'}]);
  });

  it('a delete retires a live move undo — still one slot, never a stack', async () => {
    const deleteField = vi.fn(async (_fieldId: string) => true);
    const restoreField = vi.fn(
      async (_field: GridField, _sectionId: string, _index: number) => 'f2-restored',
    );
    const dispatcher = vi.fn(() => record(true));
    const {result} = renderHook(
      ({tree}: {tree: GridSection[]}) => {
        const history = useStructuralHistory();
        return {
          ...useStructuralUndo({tree, moveFieldTo: dispatcher, saveFields, deleteField, restoreField, history}),
          history,
        };
      },
      {initialProps: {tree: treeOf(baseFields)}},
    );

    result.current.moveFieldWithUndo(mustField(treeOf(baseFields), 'f1'), 'sec2', 0);
    await flush();
    void result.current.deleteFieldWithUndo(mustField(treeOf(baseFields), 'f2'));
    await flush();

    // Both toasts share the one id, so sonner replaced the first.
    expect(toast).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(toast).mock.calls) {
      expect((call[1] as {id?: string}).id).toContain(STRUCTURAL_UNDO_TOAST_ID);
    }
    // The LAST toast is the delete: it replaced the move's slot.
    expect(toastCall(1).message).toBe('Deleted Beta');
  });
})
