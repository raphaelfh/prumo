/**
 * TemplateConfigGridPanel — template focus (spec 2026-09-13 §4.3).
 *
 * A link elsewhere on the page asks the panel to open something: the form's own
 * pane, one question, or the number questions alone. A NEW sequence asks again.
 */
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/templateService', () => ({updateSection: vi.fn()}));
vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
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
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: vi.fn(() => false)}));
vi.mock('./useMoveFieldTo', () => ({useMoveFieldTo: ({tree}: {tree: unknown}) => ({moveFieldTo: () => null, announcement: null, displayTree: tree})}));
vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({
  TemplateInstructionPane: ({templateId}: {templateId: string}) => <div data-testid={`instruction-pane-${templateId}`} />,
}));

import {TooltipProvider} from '@/components/ui/tooltip';
import {useTemplateEntityTypes} from '@/hooks/extraction/useTemplateEntityTypes';
import {useInsertTemplateField} from '@/hooks/extraction/useInsertTemplateField';
import {useFieldSaves} from '@/hooks/extraction/useFieldSaves';
import {useContainerNarrow} from '@/hooks/shared/useContainerNarrow';
import {stubStructuralHistory} from '@/test/helpers/structuralHistoryStub';

import {TemplateConfigGridPanel} from './TemplateConfigGridPanel';
import type {TemplateSectionActions} from './TemplateGrid';
import type {TemplateFocusTarget} from './useTemplateFocus';

const field = (id: string, entityTypeId: string, name: string, label: string, sortOrder: number) => ({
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

const sectionActions: TemplateSectionActions = {
  onDelete: vi.fn(),
  onAddPerGroupSection: vi.fn(),
};

function stubInsertQueue() {
  const enqueueInsert = vi.fn(() => ({clientKey: 'pending-1', name: 'peso'}));
  const enqueueUpdate = vi.fn();
  vi.mocked(useInsertTemplateField).mockReturnValue({enqueueInsert, enqueueUpdate});
}

beforeEach(() => {
  vi.clearAllMocks();
  stubInsertQueue();
  vi.mocked(useContainerNarrow).mockReturnValue(false);
});

const entityTypes = [
  {id: 'sec', name: 'sec_a', label: 'Section A', description: null, cardinality: 'one', parent_entity_type_id: null, sort_order: 1, fields: [field('f1', 'sec', 'q1', 'Study design', 1), {...field('f2', 'sec', 'q2', 'Events', 2), field_type: 'number'}]},
];

const panel = (seq: number, target: TemplateFocusTarget = {kind: 'template'}) => (
  <TooltipProvider>
    <TemplateConfigGridPanel
      projectId="p1"
      templateId="t1"
      onDeleteField={vi.fn()}
      history={stubStructuralHistory()}
      sectionActions={sectionActions}
      onAddSection={vi.fn()}
      onAddGroup={vi.fn()}
      instruction={{draft: null, onDraftChange: vi.fn()}}
      focusRequest={{seq, target}}
    />
  </TooltipProvider>
);

describe('TemplateConfigGridPanel — template focus', () => {
  beforeEach(() => {
    vi.mocked(useTemplateEntityTypes).mockReturnValue({entityTypes: entityTypes as never, isLoading: false, isPending: false, isError: false, error: null});
    vi.mocked(useFieldSaves).mockReturnValue({
      saves: [],
      save: vi.fn(async () => true),
      saveSection: vi.fn(),
      retry: vi.fn(),
      undo: vi.fn(),
    });
  });

  it('a new sequence clears the selection and shows the template pane', async () => {
    const {rerender} = render(panel(0));
    await userEvent.click(screen.getByRole('button', {name: 'Study design'}));
    expect(screen.queryByTestId('instruction-pane-t1')).toBeNull();

    rerender(panel(1));
    expect(screen.getByTestId('instruction-pane-t1')).toBeInTheDocument();
  });

  it('opens the narrow sheet host on a new sequence', () => {
    vi.mocked(useContainerNarrow).mockReturnValue(true);
    const {rerender} = render(panel(0));
    expect(screen.queryByTestId('instruction-pane-t1')).toBeNull();
    rerender(panel(1));
    expect(screen.getByTestId('instruction-pane-t1')).toBeInTheDocument();
  });

  it('does not re-open on a rerender with the same sequence', async () => {
    const {rerender} = render(panel(1));
    expect(screen.getByTestId('instruction-pane-t1')).toBeInTheDocument();
    // Esc must start inside the grid (the table itself is not focusable):
    // focusing — not clicking — a cell selects nothing; rung 2 closes the
    // open docked inspector.
    act(() => screen.getByRole('button', {name: 'Study design'}).focus());
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('instruction-pane-t1')).toBeNull();

    rerender(panel(1));
    expect(screen.queryByTestId('instruction-pane-t1')).toBeNull();
  });

  it('a link to one question opens its details with the cursor in place', () => {
    const {rerender} = render(panel(0));
    rerender(panel(1, {kind: 'field', fieldId: 'f1', group: 'ai'}));
    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Study design');
    expect(screen.getByLabelText(/inspectorAiLabel/)).toHaveFocus();
  });

  it('arriving from Analysis shows the number questions, the first one open', async () => {
    render(panel(1, {kind: 'numbers'}));
    expect(screen.queryByRole('button', {name: 'Study design'})).toBeNull();
    expect(screen.getByLabelText('inspectorLabelLabel')).toHaveValue('Events');
    expect(screen.getByLabelText('analysisRoleLabel')).toHaveFocus();

    await userEvent.click(screen.getByRole('button', {name: 'onlyNumbersChip'}));
    expect(screen.getByRole('button', {name: 'Study design'})).toBeInTheDocument();
  });

  it('a form without number questions says so and gives the whole form back', async () => {
    vi.mocked(useTemplateEntityTypes).mockReturnValue({
      entityTypes: [{...entityTypes[0], fields: [entityTypes[0].fields[0]]}] as never,
      isLoading: false, isPending: false, isError: false, error: null,
    });
    render(panel(1, {kind: 'numbers'}));
    expect(screen.getByText('onlyNumbersNone')).toBeInTheDocument();
    expect(screen.queryByText('gridNoMatches')).toBeNull();

    await userEvent.click(screen.getByRole('button', {name: 'onlyNumbersShowAll'}));
    expect(screen.getByRole('button', {name: 'Study design'})).toBeInTheDocument();
  });
});
