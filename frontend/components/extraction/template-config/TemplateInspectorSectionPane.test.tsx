/**
 * The entry-key selector (0059).
 *
 * A repeating section needs an identity, or an AI re-run cannot tell a new
 * entry from one it already extracted. The backend refuses rather than
 * duplicating, so this control is what makes that refusal satisfiable —
 * without it a hand-built repeating section is a dead end.
 */

import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {SectionInspectorForm} from './TemplateInspectorSectionPane';
import type {GridField, GridSection} from './templateTree';

/** The section PATCH the pane fires on blur/Enter (callbacks-style `mutate`). */
const mutateSection = vi.fn();

vi.mock('@/hooks/extraction/useUpdateTemplateSection', () => ({
  useUpdateTemplateSection: () => ({mutate: mutateSection, isPending: false}),
}));

function field(id: string, label: string, isEntityKey = false): GridField {
  return {
    id,
    entityTypeId: 'et-1',
    sortOrder: 0,
    label,
    key: label.toLowerCase(),
    fieldType: 'text',
    isRequired: false,
    isEntityKey,
    description: null,
    aiInstruction: null,
    hasAiInstruction: false,
  } as GridField;
}

function section(overrides: Partial<GridSection> = {}): GridSection {
  return {
    id: 'sec-1',
    label: 'Numeric Performance',
    depth: 1,
    repeats: true,
    ownsChildren: false,
    scopeNoun: 'model',
    cardinality: 'many',
    entryNoun: 'model',
    fields: [field('f-1', 'Validation type'), field('f-2', 'AUC')],
    children: [],
    totalFieldCount: 2,
    description: null,
    ...overrides,
  } as GridSection;
}

function renderPane(s: GridSection, onChangeEntryKey = vi.fn()) {
  return render(
    <SectionInspectorForm
      projectId="p-1"
      templateId="t-1"
      section={s}
      parentGroupLabel="Prediction Models"
      onChangeEntryKey={onChangeEntryKey}
    />,
  );
}

describe('entry-key selector', () => {
  it('offers the section fields as the entry key when the section repeats', () => {
    renderPane(section());
    const select = screen.getByLabelText('Question that tells entries apart') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.textContent);
    expect(options).toContain('Validation type');
    expect(options).toContain('AUC');
  });

  it('says what the missing choice costs', () => {
    renderPane(section());
    const select = screen.getByLabelText('Question that tells entries apart') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0]).toHaveTextContent('the AI cannot read this section twice');
  });

  it('preselects the field that already holds the key', () => {
    renderPane(
      section({fields: [field('f-1', 'Validation type', true), field('f-2', 'AUC')]}),
    );
    expect((screen.getByLabelText('Question that tells entries apart') as HTMLSelectElement).value).toBe('f-1');
  });

  it('hands over the question picked, and none when the choice is taken back', async () => {
    const onChangeEntryKey = vi.fn();
    const keyed = section({fields: [field('f-1', 'Validation type', true), field('f-2', 'AUC')]});
    renderPane(keyed, onChangeEntryKey);
    const select = screen.getByLabelText('Question that tells entries apart');
    await userEvent.selectOptions(select, 'AUC');
    await userEvent.selectOptions(select, '');
    expect(onChangeEntryKey.mock.calls).toEqual([
      [keyed, 'f-2'],
      [keyed, null],
    ]);
  });

  it('is absent on a section that does not repeat', () => {
    renderPane(section({cardinality: 'one'}));
    expect(screen.queryByLabelText('Question that tells entries apart')).not.toBeInTheDocument();
  });
});

describe('entry label on every repeating section (entry-group train)', () => {
  // The noun was container-only (B-8 D3); every repeating section now names
  // its own entries, so a per-model validation table or a repeating root can
  // say what one of its entries is called.
  it('shows the section OWN noun on a repeating groupChild, not the parent group noun', () => {
    renderPane(section({ownEntryLabel: 'validation', entryNoun: 'model'}));
    const input = screen.getByLabelText('Name of one entry') as HTMLInputElement;
    expect(input.value).toBe('validation');
  });

  it('shows an empty input with the fallback noun as placeholder while unset', () => {
    renderPane(section({ownEntryLabel: null, entryNoun: 'model'}));
    const input = screen.getByLabelText('Name of one entry') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('entry');
  });

  it('advertises the same fallback placeholder on a group — the "model" default is gone', () => {
    renderPane(section({ownsChildren: true, ownEntryLabel: null}));
    const input = screen.getByLabelText('Name of one entry') as HTMLInputElement;
    expect(input.placeholder).toBe('entry');
  });

  it('commits the noun through the section PATCH on blur', async () => {
    const user = userEvent.setup();
    renderPane(section({ownEntryLabel: null}));
    const input = screen.getByLabelText('Name of one entry');
    await user.type(input, 'validation');
    await user.tab();
    await waitFor(() =>
      expect(mutateSection).toHaveBeenCalledWith(
        {sectionId: 'sec-1', changes: {entry_label: 'validation'}},
        expect.anything(),
      ),
    );
  });

  it('is offered on a repeating root section too', () => {
    renderPane(section({depth: 0, scopeNoun: null, ownEntryLabel: 'arm', cardinality: 'many'}));
    expect((screen.getByLabelText('Name of one entry') as HTMLInputElement).value).toBe('arm');
  });

  it('is absent on a section that does not repeat', () => {
    renderPane(section({cardinality: 'one'}));
    expect(screen.queryByLabelText('Name of one entry')).not.toBeInTheDocument();
  });
});

describe('section description — the AI instruction for the section', () => {
  // Before the entry-group follow-up the pane showed the description
  // read-only and the PATCH could not carry it, so a manager could not tune
  // what the identifier is told once a section existed.
  const DESCRIPTION = 'Instruction for the AI';

  it('shows the current description in an editable textarea', () => {
    renderPane(section({description: 'One entry per validation set.'}));
    const textarea = screen.getByLabelText(DESCRIPTION) as HTMLTextAreaElement;
    expect(textarea.value).toBe('One entry per validation set.');
  });

  it('commits the trimmed description through the section PATCH on blur', async () => {
    const user = userEvent.setup();
    renderPane(section({description: null}));
    const textarea = screen.getByLabelText(DESCRIPTION);
    await user.type(textarea, '  Add one entry per apparent / internal / external estimate.  ');
    await user.tab();
    await waitFor(() =>
      expect(mutateSection).toHaveBeenCalledWith(
        {
          sectionId: 'sec-1',
          changes: {
            description: 'Add one entry per apparent / internal / external estimate.',
          },
        },
        expect.anything(),
      ),
    );
  });

  it('sends a blank so the server clears it — emptying IS an edit here', async () => {
    mutateSection.mockClear();
    const user = userEvent.setup();
    renderPane(section({description: 'Stale guidance'}));
    const textarea = screen.getByLabelText(DESCRIPTION);
    await user.clear(textarea);
    await user.tab();
    await waitFor(() =>
      expect(mutateSection).toHaveBeenCalledWith(
        {sectionId: 'sec-1', changes: {description: ''}},
        expect.anything(),
      ),
    );
  });

  it('does not call when the text is unchanged up to whitespace', async () => {
    mutateSection.mockClear();
    const user = userEvent.setup();
    renderPane(section({description: 'Keep me'}));
    const textarea = screen.getByLabelText(DESCRIPTION) as HTMLTextAreaElement;
    await user.type(textarea, '   ');
    await user.tab();
    expect(mutateSection).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Keep me');
  });

  it('is offered on a section that does not repeat too', () => {
    renderPane(section({cardinality: 'one', description: null}));
    expect(screen.getByLabelText(DESCRIPTION)).toBeInTheDocument();
  });
});
