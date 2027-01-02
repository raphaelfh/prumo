import type {ComponentProps} from 'react';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';

import {TemplateGrid} from './TemplateGrid';
import {buildTemplateTree, type GridSection} from './templateTree';

const section = (id: string, label: string, order: number) => ({
  id,
  name: id,
  label,
  description: null,
  cardinality: 'one',
  parent_entity_type_id: null,
  sort_order: order,
});

const question = (id: string, fieldType: string, options: string[] | null) => ({
  id,
  entity_type_id: 'sec',
  name: id,
  label: `Question ${id}`,
  description: null,
  field_type: fieldType,
  is_required: false,
  allowed_values: options,
  llm_description: null,
  sort_order: 1,
});

const REFUSED = {clientKey: 'k1', sectionId: 'sec', label: 'Country', reason: 'No connection.'};

function renderGrid(
  sections: GridSection[],
  unsavedFieldIds?: ReadonlySet<string>,
  refused?: ComponentProps<typeof TemplateGrid>['refused'],
) {
  const onInsertField = vi.fn();
  render(
    <TooltipProvider>
      <TemplateGrid
        sections={sections}
        selection={null}
        onSelect={vi.fn()}
        onDeleteField={vi.fn()}
        onCommitField={vi.fn()}
        onInsertField={onInsertField}
        onToggleRequired={vi.fn()}
        onChangeType={vi.fn()}
        onDeepLink={vi.fn()}
        sectionActions={{onCommitRename: vi.fn(), onDelete: vi.fn(), onAddPerGroupSection: vi.fn()}}
        onAddSection={vi.fn()}
        onAddGroup={vi.fn()}
        onEscapeEscalate={vi.fn()}
        collapsed={new Set()}
        onToggleCollapse={vi.fn()}
        showKeyColumn={false}
        showOptionsColumn={false}
        isFiltering={false}
        unsavedFieldIds={unsavedFieldIds}
        refused={refused}
      />
    </TooltipProvider>,
  );
  return {onInsertField};
}

describe('TemplateGrid on a form without questions', () => {
  it('opens on writing the first question', async () => {
    const {onInsertField} = renderGrid(buildTemplateTree([section('sec', 'Study information', 1)], []));
    expect(screen.getByRole('textbox', {name: 'New question'})).toHaveFocus();
    await userEvent.keyboard('Country{Enter}');
    expect(onInsertField).toHaveBeenCalledWith('sec', 'Country');
  });

  it('leaves the cursor alone once there is a question', () => {
    renderGrid(
      buildTemplateTree([section('sec', 'Study information', 1)], [question('f1', 'text', null)]),
    );
    expect(screen.queryByRole('textbox', {name: 'New question'})).toBeNull();
  });
});

describe('TemplateGrid and a question that was not added', () => {
  const sections = buildTemplateTree([section('sec', 'Study information', 1)], [question('f1', 'text', null)]);

  it('keeps the text in its field with the reason, and sends it again', async () => {
    const refused = {questions: [REFUSED], onChange: vi.fn(), onDrop: vi.fn()};
    const {onInsertField} = renderGrid(sections, undefined, refused);
    expect(screen.getByRole('textbox', {name: 'New question'})).toHaveValue('Country');
    expect(screen.getByRole('alert')).toHaveTextContent('No connection.');
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(refused.onDrop).toHaveBeenCalledWith(REFUSED);
    expect(onInsertField).toHaveBeenCalledWith('sec', 'Country');
  });

  it('can be changed or removed', async () => {
    const refused = {questions: [REFUSED], onChange: vi.fn(), onDrop: vi.fn()};
    const {onInsertField} = renderGrid(sections, undefined, refused);
    await userEvent.type(screen.getByRole('textbox', {name: 'New question'}), 's');
    expect(refused.onChange).toHaveBeenCalledWith({...REFUSED, label: 'Countrys'});
    await userEvent.click(screen.getByRole('button', {name: 'Remove this question'}));
    expect(refused.onDrop).toHaveBeenCalledWith(REFUSED);
    expect(onInsertField).not.toHaveBeenCalled();
  });
});

describe('TemplateGrid row marks', () => {
  const sections = buildTemplateTree(
    [section('sec', 'Study information', 1)],
    [question('f1', 'select', null), question('f2', 'select', ['RCT'])],
  );

  it('says which choice question has no options', () => {
    renderGrid(sections);
    expect(screen.getAllByText('No options')).toHaveLength(1);
  });

  it('says which question holds a change that is not saved', () => {
    renderGrid(sections, new Set(['f2']));
    expect(screen.getAllByText('Not saved')).toHaveLength(1);
  });
});
