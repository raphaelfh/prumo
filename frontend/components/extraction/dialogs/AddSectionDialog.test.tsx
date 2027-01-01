/**
 * AddSectionDialog — the three create variants (B-8 D3).
 *
 * ONE dialog, mode-driven: root keeps the B-7 study-section form
 * (cardinality select and all); group mode asks Label + Entry label +
 * Description and hard-codes role model_container / cardinality many (the
 * server enforces the same, 422 — the form just never offers the
 * impossible); per-model mode presets the invoking group as parent and
 * keeps the cardinality select with per-{noun} wording. Copy is
 * deliberately NOT mocked.
 */
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/templateService', () => ({createSection: vi.fn()}));
vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));

import {createSection} from '@/services/templateService';

import {AddSectionDialog, type AddSectionMode} from './AddSectionDialog';

function renderDialog(mode: AddSectionMode) {
  const onOpenChange = vi.fn();
  const onSectionAdded = vi.fn();
  render(
    <AddSectionDialog
      projectId="p1"
      templateId="t1"
      open
      mode={mode}
      takenNames={['study_information']}
      onOpenChange={onOpenChange}
      onSectionAdded={onSectionAdded}
    />,
  );
  return {onOpenChange, onSectionAdded};
}

const labelInput = () => screen.getByPlaceholderText('For example: Participants');
const submit = () => userEvent.click(screen.getByRole('button', {name: /Create section/}));

beforeEach(() => {
  vi.clearAllMocks();
  // createSection returns the created row since B-9d part 2 (the undo
  // replay needs its id). This dialog ignores it, but the type is real.
  vi.mocked(createSection).mockResolvedValue({
    ok: true,
    data: {
      id: 'sec-new',
      name: 'outcomes',
      label: 'Outcomes',
      cardinality: 'one',
      is_required: false,
      project_template_id: 't1',
      created_at: '2026-01-01T00:00:00Z',
      sort_order: 0,
    },
  });
});

describe('AddSectionDialog — root mode (unchanged B-7 contract)', () => {
  it('keeps the cardinality select and posts a parentless section', async () => {
    const {onSectionAdded} = renderDialog({kind: 'root'});
    expect(screen.getByText('How often is it filled in? *')).toBeInTheDocument();
    expect(screen.queryByText('Name of one entry')).toBeNull();
    await userEvent.type(labelInput(), 'Study basics');
    await submit();
    await waitFor(() => expect(createSection).toHaveBeenCalledTimes(1));
    expect(createSection).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        templateId: 't1',
        name: 'study_basics',
        label: 'Study basics',
        cardinality: 'one',
        parentEntityTypeId: null,
      }),
    );
    expect(onSectionAdded).toHaveBeenCalledTimes(1);
  });

  it('asks for the entry label once the section repeats, requires it, and posts it', async () => {
    const user = userEvent.setup();
    renderDialog({kind: 'root'});
    expect(screen.queryByText('Name of one entry')).toBeNull();
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', {name: /Several times for each article/}));
    const entryLabel = await screen.findByPlaceholderText('entry');
    await user.type(labelInput(), 'Study arms');
    await submit();
    expect(
      await screen.findByText('Write what one entry is called, for example model'),
    ).toBeInTheDocument();
    expect(createSection).not.toHaveBeenCalled();
    await user.type(entryLabel, ' arm ');
    await submit();
    await waitFor(() => expect(createSection).toHaveBeenCalledTimes(1));
    expect(createSection).toHaveBeenCalledWith(
      expect.objectContaining({cardinality: 'many', entryLabel: 'arm'}),
    );
  });

  it('makes the technical name itself, apart from the ones in use', async () => {
    renderDialog({kind: 'root'});
    await userEvent.type(labelInput(), 'Study information');
    await submit();
    await waitFor(() =>
      expect(createSection).toHaveBeenCalledWith(
        expect.objectContaining({label: 'Study information', name: 'study_information_2'}),
      ),
    );
  });
});

describe('AddSectionDialog — group mode (Add repeating group…)', () => {
  it('asks Label + Entry label, no cardinality select, and posts a many-container', async () => {
    renderDialog({kind: 'group'});
    expect(screen.getByText('Add repeating group')).toBeInTheDocument();
    // NO cardinality choice — a group ALWAYS repeats (D3).
    expect(screen.queryByText('How often is it filled in? *')).toBeNull();
    expect(screen.queryByText('Required section')).toBeNull();
    const entryLabel = screen.getByPlaceholderText('entry');
    await userEvent.type(labelInput(), 'Models compared');
    await userEvent.type(entryLabel, 'algorithm');
    await submit();
    await waitFor(() => expect(createSection).toHaveBeenCalledTimes(1));
    expect(createSection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'models_compared',
        label: 'Models compared',
        cardinality: 'many',
        entryLabel: 'algorithm',
        parentEntityTypeId: null,
        isRequired: false,
      }),
    );
  });

  it('refuses a blank entry label — there is no server default to fall back to', async () => {
    renderDialog({kind: 'group'});
    await userEvent.type(labelInput(), 'Models compared');
    await submit();
    expect(
      await screen.findByText('Write what one entry is called, for example model'),
    ).toBeInTheDocument();
    expect(createSection).not.toHaveBeenCalled();
  });

  it('offers the description and posts it — the identifier has to be told something', async () => {
    // The group form used to drop the description, so a UI-created group
    // reached the AI with no identification instruction at all.
    renderDialog({kind: 'group'});
    await userEvent.type(labelInput(), 'Models compared');
    await userEvent.type(screen.getByPlaceholderText('entry'), 'model');
    await userEvent.type(
      screen.getByPlaceholderText('For example: Use the numbers of the development data only.'),
      '  One entry per model the paper reports.  ',
    );
    await submit();
    await waitFor(() => expect(createSection).toHaveBeenCalledTimes(1));
    expect(createSection).toHaveBeenCalledWith(
      expect.objectContaining({
        entryLabel: 'model',
        description: 'One entry per model the paper reports.',
      }),
    );
  });
});

describe('AddSectionDialog — per-model mode (New section for each {noun})', () => {
  const mode: AddSectionMode = {
    kind: 'perGroup',
    parentId: 'grp',
    parentLabel: 'Prediction models',
    entryNoun: 'algorithm',
  };

  it('presets the invoking group as parent', async () => {
    renderDialog(mode);
    expect(screen.getByText('New section for each algorithm')).toBeInTheDocument();
    await userEvent.type(labelInput(), 'Calibration');
    await submit();
    await waitFor(() => expect(createSection).toHaveBeenCalledTimes(1));
    expect(createSection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'calibration',
        label: 'Calibration',
        parentEntityTypeId: 'grp',
        cardinality: 'one',
        entryLabel: undefined,
      }),
    );
  });

  it('keeps the cardinality select, worded per-{noun} (Once / Repeats)', () => {
    renderDialog(mode);
    expect(screen.getByText('How often is it filled in? *')).toBeInTheDocument();
    // The default (cardinality 'one') renders in the closed trigger.
    expect(screen.getByRole('combobox')).toHaveTextContent('Once per algorithm');
    expect(screen.queryByText('Name of one entry')).toBeNull();
  });
});

describe('AddSectionDialog — inline validation feedback', () => {
  // These messages regressed silently under babel-plugin-react-compiler: the
  // submit was blocked correctly but nothing rendered. Root cause and the
  // shared-primitive guard live in components/ui/form.validation.test.tsx.
  // Every <FormMessage/> here is bare, so the message text can only have come
  // from the shared useFormField.
  it('shows the label-required message on an empty submit', async () => {
    renderDialog({kind: 'root'});
    await submit();

    expect(await screen.findByText('Write a name')).toBeInTheDocument();
    expect(labelInput()).toHaveAttribute('aria-invalid', 'true');
    expect(createSection).not.toHaveBeenCalled();
  });

  it('shows the label min-length message on a one-character label', async () => {
    renderDialog({kind: 'root'});
    await userEvent.type(labelInput(), 'a');
    await submit();

    expect(await screen.findByText('Write at least 2 characters')).toBeInTheDocument();
    expect(labelInput()).toHaveAttribute('aria-invalid', 'true');
    expect(createSection).not.toHaveBeenCalled();
  });

  it('clears the message and creates once the label is valid', async () => {
    renderDialog({kind: 'root'});
    await userEvent.type(labelInput(), 'a');
    await submit();
    expect(await screen.findByText('Write at least 2 characters')).toBeInTheDocument();

    await userEvent.type(labelInput(), 'bc');

    await waitFor(() =>
      expect(screen.queryByText('Write at least 2 characters')).toBeNull(),
    );
    expect(labelInput()).toHaveAttribute('aria-invalid', 'false');

    await submit();

    // The payload contract is covered exhaustively by the mode suites above;
    // here the only question is whether the form is unblocked.
    await waitFor(() => expect(createSection).toHaveBeenCalled());
  });
});
