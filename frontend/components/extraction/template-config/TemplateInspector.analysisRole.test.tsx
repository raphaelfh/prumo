import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
// Same reason as TemplateInspector.test.tsx: the inspector's imports reach the
// API client, which needs env this suite does not have.
vi.mock('@/services/templateService', () => ({
  updateSection: vi.fn(),
  republishTemplateVersion: vi.fn(),
}));
vi.mock('@/services/extractionFieldService', () => ({updateField: vi.fn()}));
vi.mock('@/services/templateInstructionService', () => ({
  getTemplateInstruction: vi.fn(),
  updateTemplateInstruction: vi.fn(),
}));

import {TemplateInspector, type SaveFieldHandler} from './TemplateInspector';
import {buildTemplateTree} from './templateTree';

const [section] = buildTemplateTree(
  [
    {
      id: 'sec',
      name: 'performance',
      label: 'Performance',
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
      name: 'auc',
      label: 'AUC',
      description: null,
      field_type: 'number',
      is_required: false,
      allowed_values: null,
      llm_description: null,
      sort_order: 1,
    },
  ],
);
const selectField = section.fields[0];

function renderInspector(field = selectField) {
  const props = {
    projectId: 'p1',
    templateId: 't1',
    field,
    section: null,
    owningSection: section,
    parentGroupLabel: null,
    onSaveField: vi.fn() as SaveFieldHandler,
    saving: false,
    focusGroup: null,
    sections: [{id: 'sec', label: 'Performance', depth: 0, fieldCount: 1}],
    onMoveField: vi.fn(),
    moveDisabled: false,
    instruction: {draft: null, onDraftChange: vi.fn()},
  };
  render(<TemplateInspector {...props} />);
  return props;
}

const lastUpdates = (onSaveField: SaveFieldHandler) =>
  (onSaveField as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];

describe('TemplateInspector analysis role', () => {
  it('saves the chosen role and a trimmed measure', async () => {
    const user = userEvent.setup();
    const props = renderInspector();

    await user.selectOptions(
      screen.getByRole('combobox', {name: 'analysisRoleLabel'}),
      'analysisRoleEstimate',
    );
    await user.type(
      screen.getByRole('textbox', {name: 'analysisMeasureLabel'}),
      '  c-statistic ',
    );
    await user.click(screen.getByRole('button', {name: 'inspectorSave'}));

    expect(lastUpdates(props.onSaveField)).toMatchObject({
      analysis_role: 'estimate',
      measure: 'c-statistic',
    });
  });

  it('clears the mapping with null when the role is unset', async () => {
    const user = userEvent.setup();
    const mapped = {...selectField, analysisRole: 'estimate' as const, measure: 'sensitivity'};
    const props = renderInspector(mapped);

    await user.selectOptions(
      screen.getByRole('combobox', {name: 'analysisRoleLabel'}),
      'analysisRoleUnmapped',
    );
    await user.clear(screen.getByRole('textbox', {name: 'analysisMeasureLabel'}));
    await user.click(screen.getByRole('button', {name: 'inspectorSave'}));

    expect(lastUpdates(props.onSaveField)).toMatchObject({
      analysis_role: null,
      measure: null,
    });
  });

  it('blocks Save while the measure is over 80 characters', async () => {
    const user = userEvent.setup();
    renderInspector();
    await user.click(screen.getByRole('textbox', {name: 'analysisMeasureLabel'}));
    await user.paste('x'.repeat(81));
    expect(screen.getByRole('button', {name: 'inspectorSave'})).toBeDisabled();
  });

  it('reads the stored mapping from the grid field', () => {
    renderInspector({...selectField, analysisRole: 'se', measure: 'SE'});
    expect(screen.getByRole('combobox', {name: 'analysisRoleLabel'})).toHaveValue('se');
    expect(screen.getByRole('textbox', {name: 'analysisMeasureLabel'})).toHaveValue('SE');
  });
});
