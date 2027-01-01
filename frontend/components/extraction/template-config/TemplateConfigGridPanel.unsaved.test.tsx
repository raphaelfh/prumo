/** Changes the server refused: kept, marked, and asked about before the person leaves. */
import {render, screen} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/templateService', () => ({updateSection: vi.fn()}));
vi.mock('@/hooks/extraction/useTemplateEntityTypes', () => ({useTemplateEntityTypes: vi.fn()}));
vi.mock('@/hooks/extraction/useFieldSaves', () => ({useFieldSaves: vi.fn(), keepRefusedEdit: vi.fn()}));
vi.mock('@/hooks/extraction/useInsertTemplateField', () => ({
  useInsertTemplateField: () => ({enqueueInsert: vi.fn(), enqueueUpdate: vi.fn()}),
}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => false}));
vi.mock('./useMoveFieldTo', () => ({
  useMoveFieldTo: ({tree}: {tree: unknown}) => ({
    moveFieldTo: () => null,
    announcement: null,
    displayTree: tree,
  }),
}));
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: () => null}));
vi.mock('@/hooks/useLeaveGuard', () => ({useLeaveGuard: vi.fn()}));

import {TooltipProvider} from '@/components/ui/tooltip';
import {useFieldSaves} from '@/hooks/extraction/useFieldSaves';
import {useTemplateEntityTypes} from '@/hooks/extraction/useTemplateEntityTypes';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import type {FieldSave} from '@/stores/templateSaves';
import {stubStructuralHistory} from '@/test/helpers/structuralHistoryStub';

import {TemplateConfigGridPanel} from './TemplateConfigGridPanel';
import {NO_FOCUS_REQUEST} from './useTemplateFocus';

function renderPanel(saves: FieldSave[], draft: string | null = null) {
  vi.mocked(useFieldSaves).mockReturnValue({saves, save: vi.fn(), retry: vi.fn(), undo: vi.fn()});
  render(
    <TooltipProvider>
      <TemplateConfigGridPanel
        projectId="p1"
        templateId="t1"
        onDeleteField={vi.fn()}
        history={stubStructuralHistory()}
        sectionActions={{onCommitRename: vi.fn(), onDelete: vi.fn(), onAddPerGroupSection: vi.fn()}}
        onAddSection={vi.fn()}
        onAddGroup={vi.fn()}
        instruction={{draft, onDraftChange: vi.fn()}}
        focusRequest={NO_FOCUS_REQUEST}
      />
    </TooltipProvider>,
  );
}

const asksBeforeLeaving = () => vi.mocked(useLeaveGuard).mock.lastCall?.[0];

const save = (status: FieldSave['status']): FieldSave => ({
  id: 1,
  fieldId: 'f1',
  label: 'Design',
  updates: {label: 'Study design'},
  status,
  reason: status === 'failed' ? 'The server did not answer.' : null,
});

describe('TemplateConfigGridPanel — changes that are not saved', () => {
  beforeEach(() => {
    vi.mocked(useTemplateEntityTypes).mockReturnValue({
      entityTypes: [
        {
          id: 'sec',
          name: 'sec',
          label: 'Study',
          description: null,
          cardinality: 'one',
          parent_entity_type_id: null,
          sort_order: 1,
          fields: [
            {
              id: 'f1',
              entity_type_id: 'sec',
              name: 'design',
              label: 'Design',
              description: null,
              field_type: 'text',
              is_required: false,
              allowed_values: null,
              llm_description: null,
              sort_order: 1,
            },
          ],
        },
      ] as never,
      isLoading: false,
      isPending: false,
      isError: false,
      error: null,
    });
  });

  it('a refused change stays on screen, marked, and leaving asks', () => {
    renderPanel([save('failed')]);
    expect(screen.getByRole('button', {name: /^Study design ?Not saved$/})).toBeInTheDocument();
    expect(asksBeforeLeaving()).toBe(true);
  });

  it('a change on its way is shown at once and asks nothing', () => {
    renderPanel([save('saving')]);
    expect(screen.getByRole('button', {name: 'Study design'})).toBeInTheDocument();
    expect(asksBeforeLeaving()).toBe(false);
  });

  it('an AI instruction not saved asks too', () => {
    renderPanel([], 'Read the appendix.');
    expect(asksBeforeLeaving()).toBe(true);
  });
});
