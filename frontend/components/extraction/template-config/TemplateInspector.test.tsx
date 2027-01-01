import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
// The section pane's immediate-commit path (B-8 T6) goes through the
// service; the hook's cache refresh needs only a QueryClient.
vi.mock('@/services/templateService', () => ({
  updateSection: vi.fn(),
  republishTemplateVersion: vi.fn(),
}));
// With nothing selected the inspector renders the template
// pane, whose instruction editor reads through templateInstructionService.
// No test here renders that state (TemplateInspectorTemplatePane.test.tsx
// does), but the import alone builds the Supabase client, which throws at MODULE
// scope in any env without a .env, CI included.
vi.mock('@/services/templateInstructionService', () => ({
  getTemplateInstruction: vi.fn(),
  updateTemplateInstruction: vi.fn(),
}));

import {toast} from 'sonner';

import {TemplateWriteRefusal} from '@/services/templateRefusals';
import {updateSection} from '@/services/templateService';
import type {FieldSave} from '@/stores/templateSaves';

import {TemplateInspector} from './TemplateInspector';
import {
  buildTemplateTree,
  type GridSection,
  type MoveTargetSection,
} from './templateTree';

const tree = buildTemplateTree(
  [
    {
      id: 'sec',
      name: 'source_of_data',
      label: 'Source of Data',
      description: null,
      cardinality: 'one',
      parent_entity_type_id: null,
      sort_order: 1,
    },
  ],
  [
    {
      id: 'f1',
      entity_type_id: 'sec',
      name: 'study_design',
      label: 'Study design',
      description: 'For reviewers',
      field_type: 'select',
      is_required: true,
      allowed_values: ['Cohort', 'RCT'],
      llm_description: 'Extract the design.',
      sort_order: 1,
    },
    {
      id: 'f2',
      entity_type_id: 'sec',
      name: 'setting',
      label: 'Setting',
      description: null,
      field_type: 'text',
      is_required: false,
      allowed_values: null,
      llm_description: null,
      sort_order: 2,
    },
    {
      id: 'f3',
      entity_type_id: 'sec',
      name: 'weight',
      label: 'Weight',
      description: null,
      field_type: 'number',
      is_required: false,
      allowed_values: null,
      unit: 'kg',
      allowed_units: ['kg', 'g'],
      llm_description: null,
      sort_order: 3,
    },
    {
      id: 'f4',
      entity_type_id: 'sec',
      name: 'funding',
      label: 'Funding',
      description: null,
      field_type: 'select',
      is_required: false,
      allowed_values: ['Public', 'Private'],
      allow_other: true,
      other_label: 'Other source',
      other_placeholder: 'Type the source',
      allows_not_applicable: true,
      allows_not_evaluated: true,
      llm_description: null,
      sort_order: 4,
    },
  ],
);

const section = tree[0];
const selectField = section.fields[0];
const textField = section.fields[1];
const numberField = section.fields[2];
const otherField = section.fields[3];
/** A field whose options carry codes distinct from their labels. */
const canonicalSelectField = {
  ...selectField,
  allowedValues: [
    {value: 'coh', label: 'Cohort'},
    {value: 'rct', label: 'RCT'},
  ],
};

/** Destination list the panel threads in — ALWAYS this template's
 * sections only (the client-side guard against the RLS move hole). */
const moveTargets: MoveTargetSection[] = [
  {id: 'sec', label: 'Source of Data', depth: 0, fieldCount: 4},
  {id: 'grp', label: 'Models', depth: 0, fieldCount: 0},
  {id: 'grpChild', label: 'Performance', depth: 1, fieldCount: 2},
  {id: 'sec2', label: 'Outcomes', depth: 0, fieldCount: 1},
];

const fieldActions = () => ({
  onSaveField: vi.fn(),
  onRenameKey: vi.fn(),
  onMoveField: vi.fn(),
  onRetrySave: vi.fn(),
  onUndoSave: vi.fn(),
});

function renderInspector(
  over: Partial<Parameters<typeof TemplateInspector>[0]> = {},
) {
  const props = {
    projectId: 'p1',
    templateId: 't1',
    field: selectField,
    section: null,
    owningSection: section,
    parentGroupLabel: null,
    formKey: 'f1',
    saves: [],
    actions: fieldActions(),
    onChangeEntryKey: vi.fn(),
    focusGroup: null,
    sections: moveTargets,
    moveDisabled: false,
    instruction: {draft: null, onDraftChange: vi.fn()},
    ...over,
  };
  const view = render(<TemplateInspector {...props} />);
  return {props, view};
}

/** Group + per-model child tree for the section-pane variants (B-8 T6). */
const groupTree = buildTemplateTree(
  [
    {
      id: 'grp',
      name: 'prediction_models',
      label: 'Prediction models',
      description: null,
      cardinality: 'many',
      entry_label: 'algorithm',
      parent_entity_type_id: null,
      sort_order: 1,
    },
    {
      id: 'perf',
      name: 'performance',
      label: 'Performance',
      description: null,
      cardinality: 'one',
      parent_entity_type_id: 'grp',
      sort_order: 2,
    },
  ],
  [],
);
const groupSection = groupTree[0];
const childSection = groupSection.children[0];

/** Section-pane render: the pane owns the immediate-commit mutation, so
 * it mounts under a QueryClient (queries/mutations never retry here). */
function renderSection(
  selected: GridSection,
  over: Partial<Parameters<typeof TemplateInspector>[0]> = {},
) {
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false}, mutations: {retry: false}},
  });
  const props = {
    projectId: 'p1',
    templateId: 't1',
    field: null,
    section: selected,
    owningSection: null,
    parentGroupLabel: selected.depth > 0 ? 'Prediction models' : null,
    formKey: 'f1',
    saves: [],
    actions: fieldActions(),
    onChangeEntryKey: vi.fn(),
    focusGroup: null,
    sections: moveTargets,
    moveDisabled: false,
    instruction: {draft: null, onDraftChange: vi.fn()},
    ...over,
  };
  const view = render(
    <QueryClientProvider client={client}>
      <TemplateInspector {...props} />
    </QueryClientProvider>,
  );
  return {props, view};
}

describe('TemplateInspector question form', () => {
  it('shows what the question holds now', () => {
    renderInspector();
    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Study design');
    expect(screen.getByRole('switch', {name: 'inspectorRequiredSwitch'})).toBeChecked();
    expect(screen.getByLabelText(/inspectorAiLabel/)).toHaveValue('Extract the design.');
    expect(screen.getByLabelText('inspectorDescriptionLabel')).toHaveValue('For reviewers');
    expect(screen.getByText('Cohort')).toBeInTheDocument();
    expect(screen.getByText('RCT')).toBeInTheDocument();
  });

  it('saves a text when it is left, and only that text', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();

    await user.type(screen.getByLabelText('inspectorLabelLabel'), ' (main) ');
    expect(props.actions.onSaveField).not.toHaveBeenCalled();
    await user.tab();

    expect(props.actions.onSaveField).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({id: 'f1'}),
      {label: 'Study design (main)'},
    );
  });

  it('saves the text being typed when another question is opened', async () => {
    const user = userEvent.setup();
    const {props, view} = renderInspector();
    await user.type(screen.getByLabelText(/inspectorAiLabel/), ' Quote it.');

    view.rerender(<TemplateInspector {...props} field={textField} formKey="f2" />);

    expect(props.actions.onSaveField).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({id: 'f1'}),
      {llm_description: 'Extract the design. Quote it.'},
    );
    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Setting');
  });

  it('keeps the text being typed when the list is read again underneath', async () => {
    const user = userEvent.setup();
    const {props, view} = renderInspector();
    await user.type(screen.getByLabelText('inspectorLabelLabel'), ' DRAFT');

    view.rerender(
      <TemplateInspector {...props} field={{...selectField, isRequired: false}} />,
    );

    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Study design DRAFT');
  });

  it('keeps the text being typed while a new question gets its real id', async () => {
    const user = userEvent.setup();
    const {props, view} = renderInspector({field: {...textField, id: 'pending:1'}, formKey: 'pending:1'});
    await user.type(screen.getByLabelText('inspectorLabelLabel'), ' of care');

    view.rerender(<TemplateInspector {...props} field={{...textField, id: 'real'}} />);
    await user.tab();

    expect(props.actions.onSaveField).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({id: 'real'}),
      {label: 'Setting of care'},
    );
  });

  it('an emptied instruction is cleared; an emptied question goes back', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();

    await user.clear(screen.getByLabelText('inspectorLabelLabel'));
    await user.clear(screen.getByLabelText(/inspectorAiLabel/));
    await user.tab();

    expect(props.actions.onSaveField).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      llm_description: null,
    });
    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Study design');
  });

  it('a text left as it was saves nothing', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();
    await user.click(screen.getByLabelText('inspectorLabelLabel'));
    await user.tab();
    expect(props.actions.onSaveField).not.toHaveBeenCalled();
  });

  it('a switch saves at once', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();
    await user.click(screen.getByRole('switch', {name: 'inspectorRequiredSwitch'}));
    await user.click(screen.getByRole('switch', {name: 'dispositionAllowNotApplicableLabel'}));
    await user.click(screen.getByRole('switch', {name: 'dispositionAllowNotEvaluatedLabel'}));
    expect(vi.mocked(props.actions.onSaveField).mock.calls.map(([, updates]) => updates)).toEqual([
      {is_required: false},
      {allows_not_applicable: true},
      {allows_not_evaluated: true},
    ]);
  });

  it('removing an option saves the rest; the last one leaves no list', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({
      field: {...selectField, allowedValues: [{value: 'Cohort', label: 'Cohort'}]},
    });
    await user.click(screen.getByRole('button', {name: 'optionRemove'}));
    expect(props.actions.onSaveField).toHaveBeenCalledWith(expect.anything(), {
      allowed_values: null,
    });
  });

  it('an option typed and left is added', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({field: canonicalSelectField});
    await user.type(screen.getByPlaceholderText('placeholderOptions'), 'Case series');
    await user.click(screen.getByLabelText('inspectorLabelLabel'));
    expect(props.actions.onSaveField).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      allowed_values: [
        ...canonicalSelectField.allowedValues,
        {value: 'Case series', label: 'Case series'},
      ],
    });
  });

  it('renames an option label and keeps its code', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({field: canonicalSelectField});

    await user.click(screen.getByText('Cohort'));
    const edit = screen.getByRole('textbox', {name: 'optionLabelEdit'});
    await user.clear(edit);
    await user.type(edit, 'Cohort study{Enter}');

    expect(props.actions.onSaveField).toHaveBeenCalledWith(expect.anything(), {
      allowed_values: [
        {value: 'coh', label: 'Cohort study'},
        {value: 'rct', label: 'RCT'},
      ],
    });
  });

  it('asks for options on a choice question that has none', () => {
    renderInspector({field: {...selectField, allowedValues: [], optionCount: 0}});
    expect(screen.getByText('optionsNeeded')).toBeInTheDocument();
  });

  it('a new type goes with a clear of what it does not have', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();
    await user.selectOptions(screen.getByLabelText('inspectorTypeLabel'), 'text');
    expect(props.actions.onSaveField).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({field_type: 'text', allowed_values: null, unit: null}),
    );
  });

  it('turning “Other” off clears its name and hint', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({field: otherField});
    expect(screen.getByLabelText('otherLabelLabel')).toHaveValue('Other source');
    expect(screen.getByLabelText('placeholderLabel')).toHaveValue('Type the source');

    await user.click(screen.getByRole('switch', {name: 'allowOtherSpecifyLabel'}));

    expect(props.actions.onSaveField).toHaveBeenCalledWith(expect.anything(), {
      allow_other: false,
      other_label: null,
      other_placeholder: null,
    });
  });

  it('adds a unit, the first one staying the default', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({field: numberField});
    await user.type(screen.getByPlaceholderText('placeholderUnits'), 'mg{Enter}');
    expect(props.actions.onSaveField).toHaveBeenCalledWith(expect.anything(), {
      allowed_units: ['kg', 'g', 'mg'],
      unit: 'kg',
    });
  });

  it('shows options and units only where the type has them', () => {
    renderInspector({field: textField});
    expect(screen.queryByText('inspectorOptionsLabel')).toBeNull();
    expect(screen.queryByText('inspectorUnitsLabel')).toBeNull();
  });

  it('shows option REORDER controls', () => {
    const {view} = renderInspector();
    expect(
      view.container.querySelectorAll('[aria-roledescription="sortable"]').length,
    ).toBeGreaterThan(0);
  });

  it('a link puts the cursor on its group', () => {
    const {view} = renderInspector({focusGroup: {group: 'ai', seq: 1}});
    expect(screen.getByLabelText(/inspectorAiLabel/)).toHaveFocus();
    view.unmount();
    renderInspector({focusGroup: {group: 'options', seq: 1}}).view.unmount();
    renderInspector({field: numberField, focusGroup: {group: 'analysis', seq: 1}});
    expect(screen.getByLabelText('analysisRoleLabel')).toHaveFocus();
  });

  it('saves the place in the analysis, and its measure, each on its own', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector({field: numberField});
    await user.selectOptions(
      screen.getByLabelText('analysisRoleLabel'),
      'analysisRoleEstimate',
    );
    await user.type(screen.getByLabelText('analysisMeasureLabel'), '  c-statistic ');
    await user.tab();
    expect(vi.mocked(props.actions.onSaveField).mock.calls.map(([, updates]) => updates)).toEqual([
      {analysis_role: 'estimate'},
      {measure: 'c-statistic'},
    ]);
  });

  it('the technical name is folded away and goes through the check', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();
    const folded = screen.getByText('inspectorTechnicalName').closest('details');
    expect(folded).not.toHaveAttribute('open');

    const key = screen.getByLabelText('inspectorTechnicalName');
    await user.clear(key);
    await user.type(key, 'design{Enter}');

    expect(props.actions.onRenameKey).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({id: 'f1'}),
      'design',
    );
  });

  it('a refused change says why, and can be tried again or undone', async () => {
    const user = userEvent.setup();
    const refused: FieldSave = {
      id: 1,
      fieldId: 'f1',
      label: 'Study design',
      updates: {label: 'X'},
      status: 'failed',
      reason: 'The server did not answer.',
    };
    const {props} = renderInspector({saves: [refused, {...refused, id: 2, fieldId: 'f2'}]});

    expect(screen.getAllByText('changeNotSavedBody')).toHaveLength(1);
    await user.click(screen.getByRole('button', {name: 'changeTryAgain'}));
    await user.click(screen.getByRole('button', {name: 'changeUndo'}));

    expect(props.actions.onRetrySave).toHaveBeenCalledWith(refused);
    expect(props.actions.onUndoSave).toHaveBeenCalledWith(refused);
  });
});

describe('TemplateInspector Section combobox (B-6 T4)', () => {
  it('renders the owning section as the selected destination', () => {
    renderInspector();
    expect(screen.getByLabelText('inspectorSectionLabel')).toHaveValue('sec');
  });

  it('lists ONLY this template sections, in tree order', () => {
    renderInspector();
    const select = screen.getByLabelText(
      'inspectorSectionLabel',
    ) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      'sec',
      'grp',
      'grpChild',
      'sec2',
    ]);
  });

  it('a pick commits IMMEDIATELY: onMoveField fires with the section id', async () => {
    const user = userEvent.setup();
    const {props} = renderInspector();
    await user.selectOptions(
      screen.getByLabelText('inspectorSectionLabel'),
      'sec2',
    );
    expect(props.actions.onMoveField).toHaveBeenCalledTimes(1);
    expect(props.actions.onMoveField).toHaveBeenCalledWith(
      expect.objectContaining({id: 'f1'}),
      'sec2',
    );
  });

  it('is disabled on pending rows (no server id to move yet)', () => {
    renderInspector({moveDisabled: true});
    expect(screen.getByLabelText('inspectorSectionLabel')).toBeDisabled();
  });
});

describe('TemplateInspector section pane — group (B-8 T6, D10)', () => {
  beforeEach(() => {
    vi.mocked(updateSection).mockReset();
    vi.mocked(updateSection).mockResolvedValue({ok: true, data: {} as never});
    vi.mocked(toast.error).mockClear();
  });

  it('shows the kind line and an EDITABLE Repeats select (spec §5)', () => {
    renderSection(groupSection);
    expect(screen.getByText('inspectorGroupKindLine')).toBeInTheDocument();
    // 0069 retired the role that fixed a group's cardinality, so the pane
    // offers the select here too; a group that owns children is refused by
    // the PATCH (SectionOwnsChildrenError), not by a missing control.
    // Asserted by id: since 0059 the pane also renders the entry-key
    // select, and a bare `queryByRole('combobox')` would catch that too.
    expect(document.getElementById('inspector-section-repeats')).not.toBeNull();
  });

  it('entry-label input commits IMMEDIATELY on blur via updateSection', async () => {
    const user = userEvent.setup();
    renderSection(groupSection);
    const input = screen.getByLabelText('entryLabelLabel');
    expect(input).toHaveValue('algorithm');

    await user.clear(input);
    await user.type(input, ' scenario ');
    await user.tab();

    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'grp', {
        entry_label: 'scenario',
      }),
    );
    expect(updateSection).toHaveBeenCalledTimes(1);
  });

  it('Enter commits once (blur path), not twice', async () => {
    const user = userEvent.setup();
    renderSection(groupSection);
    const input = screen.getByLabelText('entryLabelLabel');
    await user.clear(input);
    await user.type(input, 'scenario{Enter}');
    await user.tab();

    await waitFor(() => expect(updateSection).toHaveBeenCalledTimes(1));
  });

  it('an unchanged value is a no-op — no call', async () => {
    const user = userEvent.setup();
    renderSection(groupSection);
    await user.click(screen.getByLabelText('entryLabelLabel'));
    await user.tab();
    expect(updateSection).not.toHaveBeenCalled();
  });

  it('an emptied value reverts the display and does not call', async () => {
    const user = userEvent.setup();
    renderSection(groupSection);
    const input = screen.getByLabelText('entryLabelLabel');
    await user.clear(input);
    await user.tab();

    expect(updateSection).not.toHaveBeenCalled();
    expect(input).toHaveValue('algorithm');
  });

  it('a failed save keeps what was typed', async () => {
    vi.mocked(updateSection).mockResolvedValue({
      ok: false,
      error: new Error('boom'),
    });
    const user = userEvent.setup();
    renderSection(groupSection);
    const input = screen.getByLabelText('entryLabelLabel');
    await user.clear(input);
    await user.type(input, 'scenario');
    await user.tab();

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(input).toHaveValue('scenario');
  });

  it('commit then immediate revert PATCHes BOTH (own-save baseline, not the stale prop)', async () => {
    // Between a successful commit and the refetch-driven remount the
    // `section` prop still carries the OLD noun — a revert edit must
    // compare against the last COMMITTED value, or it silently sends
    // nothing and snaps back (B-8 review finding 3).
    const user = userEvent.setup();
    renderSection(groupSection);
    const input = screen.getByLabelText('entryLabelLabel');
    await user.clear(input);
    await user.type(input, 'scenario');
    await user.tab();
    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'grp', {
        entry_label: 'scenario',
      }),
    );

    await user.click(input);
    await user.clear(input);
    await user.type(input, 'algorithm');
    await user.tab();

    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'grp', {
        entry_label: 'algorithm',
      }),
    );
    expect(updateSection).toHaveBeenCalledTimes(2);
  });
});

describe('TemplateInspector section pane — per-model section (B-8 T6, D10)', () => {
  beforeEach(() => {
    vi.mocked(updateSection).mockReset();
    vi.mocked(updateSection).mockResolvedValue({ok: true, data: {} as never});
    vi.mocked(toast.error).mockClear();
  });

  it('shows the locked placement line inside the parent group', () => {
    renderSection(childSection);
    expect(screen.getByText('inspectorInsideGroup')).toBeInTheDocument();
  });

  it('Repeats select commits cardinality IMMEDIATELY', async () => {
    const user = userEvent.setup();
    renderSection(childSection);
    const select = screen.getByLabelText('inspectorRepeatsLabel');
    expect(select).toHaveValue('one');

    await user.selectOptions(select, 'many');

    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'perf', {
        cardinality: 'many',
      }),
    );
  });

  it('the D5 many→one 409 surfaces the friendly copy and reverts the select', async () => {
    vi.mocked(updateSection).mockResolvedValue({
      ok: false,
      error: new TemplateWriteRefusal('templateConfig.errors_cardinalityInUse'),
    });
    const user = userEvent.setup();
    renderSection(childSection);
    const select = screen.getByLabelText('inspectorRepeatsLabel');

    await user.selectOptions(select, 'many');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'templateConfig.errors_cardinalityInUse',
      ),
    );
    expect(select).toHaveValue('one');
  });

  it('has no entry-label input while it does not repeat (the noun names entries)', () => {
    renderSection(childSection);
    expect(screen.queryByLabelText('entryLabelLabel')).toBeNull();
  });

  it('commit then immediate revert PATCHes BOTH (own-save baseline, not the stale prop)', async () => {
    // After a successful many-commit the prop still says 'one' until
    // the refetch remounts the pane; picking 'one' again must PATCH —
    // the stale-prop guard used to swallow it and snap the select back
    // (B-8 review finding 3).
    const user = userEvent.setup();
    renderSection(childSection);
    const select = screen.getByLabelText('inspectorRepeatsLabel');

    await user.selectOptions(select, 'many');
    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'perf', {
        cardinality: 'many',
      }),
    );

    await user.selectOptions(select, 'one');

    await waitFor(() =>
      expect(updateSection).toHaveBeenCalledWith('p1', 't1', 'perf', {
        cardinality: 'one',
      }),
    );
    expect(updateSection).toHaveBeenCalledTimes(2);
    expect(select).toHaveValue('one');
  });
});

describe('TemplateInspector section pane — root section (B-8 T6, D10)', () => {
  it('Repeats is editable and reads in ARTICLE scope, not an entry noun', () => {
    renderSection(section);
    const select = document.getElementById('inspector-section-repeats');
    expect(select).not.toBeNull();
    expect(select).toHaveValue('one');
    // A root section sits in no entry, so its options name the article —
    // interpolating an entry noun here would invent a scope.
    expect(screen.getByText('repeatsOncePerArticle')).toBeInTheDocument();
    expect(screen.getByText('repeatsPerArticle')).toBeInTheDocument();
    expect(screen.queryByLabelText('entryLabelLabel')).toBeNull();
  });

  it('Repeats line is READ-ONLY: repeats per article', () => {
    const manyTree = buildTemplateTree(
      [
        {
          id: 'authors',
          name: 'authors',
          label: 'Authors',
          description: null,
          cardinality: 'many',
          parent_entity_type_id: null,
          sort_order: 1,
        },
      ],
      [],
    );
    renderSection(manyTree[0]);
    expect(screen.getByText('repeatsPerArticle')).toBeInTheDocument();
  });
});
