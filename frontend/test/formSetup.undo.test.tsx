/**
 * Undo in Form setup gives back what was taken, where it was, and can be pressed again when it did not work.
 * The form and its server: `helpers/formSetup`.
 */
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({select: () => ({eq: () => ({order: async () => {
            const {form} = await import('@/test/helpers/formSetup');
            const data = structuredClone(form.sections);
            await form.answers;
            return form.unread ? {data: null, error: {message: 'no connection'}} : {data, error: null};
          }})})}),
    auth: {getSession: async () => ({data: {session: {access_token: 'a', user: {id: 'u1'}}}, error: null})},
  },
}));
const nothing = vi.hoisted(() => () => null);
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: nothing}));
vi.mock('@/components/extraction/TemplateInstructionControl', () => ({TemplateInstructionControl: nothing}));
vi.mock('@/components/extraction/template-config/TemplateExportButton', () => ({TemplateExportButton: nothing}));
vi.mock('@/components/extraction/dialogs', () => ({AddSectionDialog: nothing, ImportTemplateDialog: nothing}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => false}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn()}),
}));

import {t} from '@/lib/copy';
import {
  fields,
  form,
  help,
  inOrder,
  labels,
  messageUndo,
  ofKind,
  open,
  question,
  readAgain,
  removeQuestion,
  removeSection,
  resetForm,
  section,
  select,
  settled,
  undoButton,
  type User,
} from '@/test/helpers/formSetup';
import {server} from '@/test/mocks/server';

const ALL = ['Country', 'Dose', 'Age', 'Effect'];
const undo = async (user: User) => {
  await waitFor(() => expect(undoButton()).toBeEnabled());
  await user.click(undoButton());
};
const moveDown = (label: string) =>
  fireEvent.keyDown(screen.getByRole('button', {name: label}), {key: 'ArrowDown', shiftKey: true, metaKey: true});

beforeEach(resetForm);

describe('a move that is still on its way', () => {
  it('is taken back by an Undo pressed meanwhile', async () => {
    let go!: () => void;
    form.moves = new Promise((done) => (go = done));
    const user = await open();
    await select(user, 'Dose');
    await user.type(help(), 'Daily');
    await user.tab();
    await settled();
    act(() => screen.getByRole('button', {name: 'Country'}).focus());
    moveDown('Country');
    await user.click(undoButton());
    expect(inOrder()).toEqual(ALL);
    await act(async () => go());

    await waitFor(() => expect(ofKind('REORDER')).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', {name: new RegExp(`^${t('templateConfig', 'historyRedo')}`)})).toBeEnabled());
    expect(inOrder()).toEqual(ALL);
  });
});

describe('a deleted question comes back where it was', () => {
  it('between its neighbours, when one before it was deleted too', async () => {
    const user = await open();
    await removeQuestion(user, 'Country');
    await waitFor(() => expect(labels()).not.toContain('Country'));
    await removeQuestion(user, 'Age');
    await waitFor(() => expect(labels()).not.toContain('Age'));
    await undo(user);
    await waitFor(() => expect(inOrder()).toEqual(['Dose', 'Age', 'Effect']));
  });

  it('when another question took its number meanwhile', async () => {
    const user = await open();
    await removeQuestion(user, 'Dose');
    await waitFor(() => expect(labels()).not.toContain('Dose'));
    Object.assign(fields()[1], {sort_order: 2});
    await readAgain();
    await undo(user);
    await waitFor(() => expect(inOrder()).toEqual(ALL));
    expect(new Set(fields().slice(0, 3).map((row) => row.sort_order)).size).toBe(3);
  });
});

describe('what names the entries of a repeating group', () => {
  beforeEach(() => {
    form.sections.push({
      ...section('s3', 'Arms', [question('f5', 'Arm', {entity_type_id: 's3', is_entity_key: true})]),
      cardinality: 'many',
      entry_label: 'arm',
    });
  });

  it('comes back with its question', async () => {
    const user = await open();
    await removeQuestion(user, 'Arm');
    await waitFor(() => expect(labels()).not.toContain('Arm'));
    await undo(user);
    await waitFor(() => expect(fields().find(({label}) => label === 'Arm')).toMatchObject({is_entity_key: true}));
  });

  it('comes back with its group', async () => {
    const user = await open();
    await removeSection(user, 'Arms');
    await waitFor(() => expect(labels()).not.toContain('Arm'));
    await undo(user);
    await waitFor(() => expect(fields().find(({label}) => label === 'Arm')).toMatchObject({is_entity_key: true}));
  });

  it('is not claimed by a question that comes back after another one took it', async () => {
    (form.sections[2].fields as object[]).push(question('f6', 'Code', {entity_type_id: 's3'}));
    const user = await open();
    await removeQuestion(user, 'Arm');
    await waitFor(() => expect(labels()).not.toContain('Arm'));
    Object.assign(fields().at(-1) ?? {}, {is_entity_key: true});
    await readAgain();
    await undo(user);
    await waitFor(() => expect(fields().find(({label}) => label === 'Arm')).toMatchObject({is_entity_key: false}));
  });
});

it('a deleted section comes back in its place', async () => {
  const user = await open();
  await removeSection(user, 'Study');
  await waitFor(() => expect(labels()).toEqual(['Effect']));
  await undo(user);
  await waitFor(() => expect(inOrder()).toEqual(ALL));
});

describe('an Undo of a delete that did not work', () => {
  it('can be pressed again for a question', async () => {
    const user = await open();
    await removeQuestion(user, 'Dose');
    await waitFor(() => expect(labels()).not.toContain('Dose'));
    form.fails = [{method: 'POST', how: 'offline', times: 2}];
    await undo(user);
    await waitFor(() => expect(form.fails[0].times).toBe(0), {timeout: 3000});
    await undo(user);
    await waitFor(() => expect(inOrder()).toEqual(ALL));
  });

  it('shows the question when only the answer was lost, and makes no second one', async () => {
    const user = await open();
    await removeQuestion(user, 'Dose');
    await waitFor(() => expect(labels()).not.toContain('Dose'));
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}];
    await undo(user);
    expect(await screen.findByRole('button', {name: 'Dose'}, {timeout: 3000})).toBeInTheDocument();
    await undo(user);
    await waitFor(() => expect(undoButton()).toBeDisabled());
    expect(inOrder()).toEqual(ALL);
  });

  it('goes on where it stopped for a section', async () => {
    const user = await open();
    await removeSection(user, 'Study');
    await waitFor(() => expect(labels()).toEqual(['Effect']));
    await waitFor(() => expect(undoButton()).toBeEnabled());
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}];
    await undo(user);
    await waitFor(() => expect(form.fails[1].times).toBe(0), {timeout: 3000});
    await undo(user);
    await waitFor(() => expect(inOrder()).toEqual(ALL));
    expect(form.sections).toHaveLength(2);
  });
});

describe('the form goes back to another version', () => {
  const discard = async (user: User) => {
    await user.click(screen.getByRole('button', {name: t('templateConfig', 'discardButtonAria')}));
    await user.click(await screen.findByRole('button', {name: t('templateConfig', 'discardConfirmAction')}));
  };

  it('Discard leaves nothing to undo, in the toolbar or in the message', async () => {
    const before = structuredClone(form.sections);
    server.use(
      http.post('*/api/v1/projects/p1/templates/t1/discard-draft', () => {
        form.sections = before;
        return HttpResponse.json({ok: true, data: {kept: [], instruction_reset: false}});
      }),
    );
    const user = await open();
    await removeSection(user, 'Study');
    await waitFor(() => expect(undoButton()).toBeEnabled());
    await discard(user);
    await waitFor(() => expect(undoButton()).toBeDisabled());
    messageUndo();
    await act(async () => {});
    expect(ofKind('SECTION')).toEqual([]);
    expect(form.sections).toHaveLength(2);
  });
});
