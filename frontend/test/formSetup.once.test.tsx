/**
 * What is typed in a small box of Form setup is saved once, on the question it was typed for.
 * The form and its server: `helpers/formSetup`.
 */
import {act, screen, waitFor} from '@testing-library/react';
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
// Of the publish controls, only what they read.
vi.mock('@/components/extraction/template-config/TemplateConfigPublishControls', async () => {
  const {useTemplateConfigStatus} = await import('@/hooks/extraction/useTemplateConfigStatus');
  return {TemplateConfigPublishControls: () => void useTemplateConfigStatus('p1', 't1')};
});
vi.mock('@/components/extraction/dialogs', () => ({AddSectionDialog: nothing, ImportTemplateDialog: nothing}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => false}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn()}),
}));

import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {anyUnsavedTemplate} from '@/stores/templateSaves';
import {
  add,
  choices,
  fields,
  fieldsOf,
  form,
  help,
  labels,
  leavesFreely,
  messageUndo,
  ofKind,
  open,
  optionBox,
  question,
  readAgain,
  refuseOne,
  removeQuestion,
  removeSection,
  resetForm,
  section,
  select,
  settled,
  typeSelect,
  undoButton,
  unitBox,
  type Row,
  type User,
} from '@/test/helpers/formSetup';

beforeEach(resetForm);

describe('a text that waits in an add box', () => {
  const lists = [
    ['an option', 'Country', optionBox, 'Peru', {allowed_values: choices('Brazil', 'Chile', 'Peru')}, 'number'],
    ['a unit', 'Dose', unitBox, 'g', {allowed_units: ['mg', 'g'], unit: 'mg'}, 'text'],
  ] as const;

  it.each(lists)('%s is entered before the type changes, and Undo takes the type back', async (_what, label, box, typed, entered, type) => {
    const user = await open();
    await select(user, label);
    await user.type(box(), typed);
    await user.tab();
    await user.selectOptions(typeSelect(), type);
    await waitFor(() => expect(form.writes).toHaveLength(2));
    await settled();
    const [first, second] = ofKind('PATCH');
    expect(first[1]).toEqual(entered);
    expect(second[1]).toMatchObject({field_type: type});

    await waitFor(() => expect(undoButton()).toBeEnabled());
    await user.click(undoButton());
    await waitFor(() => expect(form.writes).toHaveLength(3));
    expect(fields().find((row) => row.label === label)).toMatchObject(entered);
    expect(typeSelect()).not.toHaveValue(type);
  });

  it.each(lists)('%s waits while the focus is on the buttons beside its box', async (_what, label, box, typed) => {
    const user = await open();
    await select(user, label);
    await user.type(box(), typed);
    await user.tab();
    expect(box()).toHaveValue(typed);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(form.writes).toHaveLength(1));
    await select(user, 'Age');
    await settled();
    expect(form.writes).toHaveLength(1);
  });

  it('is entered once when another option is removed, and Undo brings that option back', async () => {
    const user = await open();
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    await user.click(screen.getAllByRole('button', {name: t('extraction', 'optionRemove')})[0]);
    await waitFor(() => expect(fields()[0].allowed_values).toEqual(choices('Chile', 'Peru')));
    await user.click(undoButton());
    await waitFor(() => expect(fields()[0].allowed_values).toEqual(choices('Brazil', 'Chile', 'Peru')));
  });

  it('a suggestion takes the place of a unit half typed', async () => {
    const user = await open();
    await select(user, 'Dose');
    await user.type(unitBox(), 'mi');
    await user.click(screen.getByRole('button', {name: t('extraction', 'suggestionsButton')}));
    await user.click(await screen.findByText('minutes'));
    await select(user, 'Age');
    await settled();
    expect(ofKind('PATCH')).toEqual([['f2', {allowed_units: ['mg', 'minutes'], unit: 'mg'}]]);
  });

  it('an Undo pressed at once takes the entered option back, and nothing before it', async () => {
    const user = await open();
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru{Enter}');
    await waitFor(() => expect(undoButton()).toBeEnabled());
    await user.type(optionBox(), 'Cuba');
    await user.click(undoButton());
    await waitFor(() => expect(ofKind('PATCH')).toHaveLength(3));
    await settled();
    expect(fields()[0].allowed_values).toEqual(choices('Brazil', 'Chile', 'Peru'));
  });

  it('is not written to a question that got another type elsewhere, and that is said', async () => {
    const user = await open();
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    Object.assign(fields()[0], {field_type: 'number', allowed_values: null});
    await readAgain();
    await waitFor(() => expect(typeSelect()).toHaveValue('number'));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(t('templateConfig', 'typeHasNoList')));
    expect(form.writes).toEqual([]);
    await leavesFreely(user);
  });
});

describe('a deleted question', () => {
  it('takes the option that waited with it: it is stored first, and Undo brings both back', async () => {
    const user = await open();
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    await user.tab();
    await removeQuestion(user, 'Country');
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Country'})).toBeNull());
    await settled();
    expect(form.writes.map(([kind]) => kind)).toEqual(['PATCH', 'DELETE']);
    expect(toast.error).not.toHaveBeenCalled();

    await user.click(undoButton());
    await waitFor(() => expect(fields().find(({label}) => label === 'Country')).toMatchObject({allowed_values: choices('Brazil', 'Chile', 'Peru')}));
    await settled();
    await leavesFreely(user);
  });

  it.each([
    ['gone', 1, ['DELETE']],
    ['still there, when the delete was refused', 0, ['DELETE', 'PATCH']],
  ] as const)('a text typed while it is being deleted: the question is %s', async (_what, isGone, sent) => {
    if (!isGone) form.fails = [{method: 'DELETE', how: 500, times: 1}];
    let go!: () => void;
    form.deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeQuestion(user, 'Country');
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    await user.tab();
    await user.tab();
    await act(async () => go());
    await waitFor(() => expect(form.writes.map(([kind]) => kind)).toEqual(sent));
    await settled();
    expect(labels().includes('Country')).toBe(!isGone);
    expect(toast.error).toHaveBeenCalledTimes(isGone ? 0 : 1);
    await leavesFreely(user);
  });

  it('a text still in its box when the question goes is not sent', async () => {
    let go!: () => void;
    form.deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeQuestion(user, 'Country');
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    await act(async () => go());
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Country'})).toBeNull());
    await settled();
    expect(ofKind('PATCH')).toEqual([]);
    await leavesFreely(user);
  });

  it('an edit of one that somebody else deleted is said, and not kept', async () => {
    const user = await open();
    await select(user, 'Country');
    (form.sections[0].fields as Row[]).shift();
    await user.type(optionBox(), 'Peru{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Country'})).toBeNull());
    await settled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(t('templateConfig', 'questionGone')));
    await leavesFreely(user);
  });
});

describe('two edits close together', () => {
  it('two questions deleted before the first answer: Undo brings the second back', async () => {
    let go!: () => void;
    form.deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeQuestion(user, 'Country');
    await removeQuestion(user, 'Dose');
    await act(async () => go());
    await waitFor(() => expect(labels()).toEqual(['Age', 'Effect']));
    await waitFor(() => expect(undoButton()).toBeEnabled());
    await user.click(undoButton());
    await waitFor(() => expect(labels()).toContain('Dose'));
    expect(labels()).not.toContain('Country');
  });

  it('the Undo of a message takes back what the message names, and leaves the text typed since', async () => {
    const user = await open();
    await removeQuestion(user, 'Country');
    await waitFor(() => expect(toast).toHaveBeenCalled());
    await select(user, 'Dose');
    await user.type(help(), 'Daily');
    await user.tab(); // the press on the message takes the focus first
    messageUndo();
    await waitFor(() => expect(labels()).toContain('Country'));
    await settled();
    expect(fields().find(({id}) => id === 'f2')).toMatchObject({description: 'Daily'});

    await user.click(undoButton());
    await waitFor(() => expect(fields().find(({id}) => id === 'f2')).toMatchObject({description: null}));
    expect(labels()).toContain('Country');
  });

  it('the Undo of a new type takes along the options entered since, and no later Undo brings it to the old type', async () => {
    const user = await open();
    await select(user, 'Age');
    await user.selectOptions(typeSelect(), 'select');
    await waitFor(() => expect(toast).toHaveBeenCalled());
    await user.type(optionBox(), 'Adult{Enter}');
    await user.type(optionBox(), 'Child{Enter}');
    await waitFor(() => expect(ofKind('PATCH')).toHaveLength(3));
    await settled();
    messageUndo();
    await waitFor(() => expect(fields()[2]).toMatchObject({field_type: 'text', allowed_values: null}));
    await waitFor(() => expect(undoButton()).toBeEnabled());

    await user.click(undoButton());
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(t('templateConfig', 'typeHasNoList')));
    expect(ofKind('PATCH')).toHaveLength(4);
  });
});

describe('what was refused for something that a colleague deletes', () => {
  /** An edit elsewhere: the list is read again after it. */
  const editAnother = async (user: User) => {
    await select(user, 'Effect');
    await user.type(help(), 'In percent');
    await user.tab();
  };
  const saysOnce = (reason: 'questionGone' | 'sectionGone') =>
    expect(vi.mocked(toast.error).mock.calls.filter(([text]) => String(text).includes(t('templateConfig', reason)))).toHaveLength(1);

  it('an edit of a question goes with it, and that is said', async () => {
    const user = await open();
    await refuseOne(user);
    (form.sections[0].fields as Row[]).shift();
    await editAnother(user);
    await settled();
    saysOnce('questionGone');
    await leavesFreely(user);
  });

  it('a new question goes with its section, and that is said', async () => {
    form.fails = [{method: 'POST', how: 500, times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    await screen.findByRole('button', {name: t('templateConfig', 'changeTryAgain')});
    form.sections.shift();
    await editAnother(user);
    await settled();
    saysOnce('sectionGone');
    await leavesFreely(user);
  });

  it('also when nothing of the form is left', async () => {
    const user = await open();
    await refuseOne(user);
    form.sections = [];
    await readAgain();
    await settled();
    saysOnce('questionGone');
  });
});

it('an edit refused for a question that was just added stays, before the list shows the question too', async () => {
  let store!: () => void;
  let show!: () => void;
  form.inserts = new Promise((done) => (store = done));
  form.fails = [{method: 'PATCH', how: 500, times: 1}];
  const user = await open();
  form.answers = new Promise((done) => (show = done));
  await add(user, 'Smoker');
  await select(user, 'Smoker');
  await user.type(help(), 'Any tobacco');
  await user.tab();
  store();
  await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
  await act(async () => show());
  expect(await screen.findByText(t('templateConfig', 'changeNotSavedMark'))).toBeInTheDocument();
  expect(help()).toHaveValue('Any tobacco');
  await user.click(screen.getByRole('button', {name: t('templateConfig', 'changeTryAgain')}));
  await waitFor(() => expect(fields().find(({label}) => label === 'Smoker')).toMatchObject({description: 'Any tobacco'}));
});

it('a change of a new question that somebody else deleted at once is said, and not kept', async () => {
  const user = await open();
  await user.click(screen.getByTestId('template-grid-add-field-s1'));
  await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Smoker{Enter}{Escape}');
  await waitFor(() => expect(labels()).toContain('Smoker'));
  fieldsOf('s1')?.pop();
  await select(user, 'Smoker');
  await user.type(screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel')), 'Any tobacco');
  await user.tab();
  await waitFor(() => expect(screen.queryByRole('button', {name: 'Smoker'})).toBeNull());
  await settled();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(t('templateConfig', 'questionGone')));
  await leavesFreely(user);
});

it('a text typed in the details of a new question stays in its box when the list shows the question', async () => {
  let show!: () => void;
  let end!: () => void;
  const user = await open();
  form.answers = new Promise((done) => (show = done));
  form.status = new Promise((done) => (end = done));
  await add(user, 'Smoker');
  await select(user, 'Smoker');
  await waitFor(() => expect(labels()).toContain('Smoker'));
  const box = help();
  await user.type(box, 'Any ');
  await act(async () => show());
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(box).toHaveFocus();
  await act(async () => end());
  await settled();
  expect(box).toHaveFocus();
  await user.keyboard('tobacco');
  expect(help()).toBe(box);
  await user.tab();
  await waitFor(() => expect(fields().find(({label}) => label === 'Smoker')).toMatchObject({description: 'Any tobacco'}));
});

describe('a deleted section', () => {
  it('takes what was typed in it along: Undo brings the new question and the edit back', async () => {
    const user = await open();
    await select(user, 'Effect');
    await user.type(screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel')), 'In percent');
    await user.click(screen.getByTestId('template-grid-add-field-s2'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Interval');
    await removeSection(user, 'Results');
    await waitFor(() => expect(labels()).toEqual(['Country', 'Dose', 'Age']));
    await waitFor(() => expect(undoButton()).toBeEnabled());
    expect(anyUnsavedTemplate()).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();

    await user.click(undoButton());
    await waitFor(() => expect(labels()).toEqual(['Country', 'Dose', 'Age', 'Effect', 'Interval']));
    expect(fields().find(({label}) => label === 'Effect')).toMatchObject({description: 'In percent'});
  });

  it('nothing typed in it while it is being deleted is sent or kept, a section inside it included', async () => {
    form.sections.push(section('s3', 'Subgroups', [question('f5', 'Sex', {entity_type_id: 's3'})], 's2'));
    let go!: () => void;
    form.deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeSection(user, 'Results');
    await select(user, 'Sex');
    await user.type(screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel')), 'At birth');
    await user.click(screen.getByTestId('template-grid-add-field-s3'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Gender');
    await act(async () => go());
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Sex'})).toBeNull());
    await settled();
    expect(form.writes.map(([kind]) => kind)).toEqual(['DELETE']);
    await leavesFreely(user);
  });
});

describe('"Try again" of a new question that got no answer', () => {
  /** The list cannot be read either, or it would show what had arrived. */
  const again = async (user: User) => {
    form.unread = true;
    const button = await screen.findByRole('button', {name: t('templateConfig', 'changeTryAgain')}, {timeout: 3000});
    return () => user.click(button);
  };

  it.each([
    ['it had arrived', 'lost'],
    ['it had not', 'offline'],
  ] as const)('renamed and changed meanwhile, it is there once: %s', async (_what, how) => {
    form.fails = [{method: 'POST', how, times: 1}, {method: 'POST', how: 'offline', times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    await select(user, 'Smoker');
    await user.type(screen.getByLabelText(t('extraction', 'inspectorLabelLabel')), ' at entry');
    await user.type(screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel')), 'Any tobacco');
    await user.tab();
    const press = await again(user);
    expect(screen.getByDisplayValue('Smoker at entry')).toBeInTheDocument();
    await press();
    await settled();
    await waitFor(() => expect(screen.getAllByRole('button', {name: /^Smoker/})).toHaveLength(1));
    expect(fieldsOf('s1')?.slice(3)).toEqual([expect.objectContaining({label: 'Smoker at entry', description: 'Any tobacco'})]);
  });

  it('renamed in its own row, twice refused, it is there once', async () => {
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 3}];
    const user = await open();
    await add(user, 'Smoker');
    await (await again(user))();
    await user.type(await screen.findByDisplayValue('Smoker', {}, {timeout: 3000}), ' now');
    await (await again(user))();
    await settled();
    expect(fieldsOf('s1')?.slice(3)).toEqual([expect.objectContaining({label: 'Smoker now'})]);
  });

  it('a refusal after the lost answer does not make it another question', async () => {
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}, {method: 'POST', how: 429, times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    await (await again(user))();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    await (await again(user))();
    await settled();
    expect(labels().filter((label) => label === 'Smoker')).toHaveLength(1);
  });

  it('goes once the list shows that it had arrived: what was typed for it is there, and the next one alike is a new one', async () => {
    const user = await open();
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}];
    form.unread = true;
    await add(user, 'Smoker');
    await select(user, 'Smoker');
    await user.type(help(), 'Any tobacco');
    await user.tab();
    await screen.findByRole('button', {name: t('templateConfig', 'changeTryAgain')}, {timeout: 3000});
    form.unread = false;
    await readAgain();
    await waitFor(() => expect(screen.queryByRole('button', {name: t('templateConfig', 'changeTryAgain')})).toBeNull());
    await waitFor(() => expect(fields().find(({label}) => label === 'Smoker')).toMatchObject({description: 'Any tobacco'}));
    await settled();

    await add(user, 'Smoker');
    await settled();
    expect(labels().filter((label) => label === 'Smoker')).toHaveLength(2);
  });

  it('keeps the row while a name is being typed in it, though the list shows that it had arrived', async () => {
    const user = await open();
    form.fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}];
    form.unread = true;
    await add(user, 'Smoker');
    await user.type(await screen.findByDisplayValue('Smoker', {}, {timeout: 3000}), ' at');
    form.unread = false;
    await readAgain();
    await user.keyboard(' entry');
    expect(ofKind('PATCH')).toEqual([]);
    await user.tab();
    await user.tab();
    await user.tab();
    await waitFor(() => expect(fields()[3]).toMatchObject({label: 'Smoker at entry'}));
    await waitFor(() => expect(screen.queryByRole('button', {name: t('templateConfig', 'changeTryAgain')})).toBeNull());
    expect(ofKind('PATCH')).toHaveLength(1);
  });

  it('a name that the server refused can be changed', async () => {
    form.fails = [{method: 'POST', how: 422, times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    const press = await again(user);
    await user.type(screen.getByDisplayValue('Smoker'), ' now');
    await press();
    await settled();
    expect(labels()).toEqual(['Country', 'Dose', 'Age', 'Smoker now', 'Effect']);
    expect(ofKind('PATCH')).toEqual([]);
  });
});

describe('leaving the page with a refused edit on it', () => {
  const leave = async (user: User, answerKey: 'leaveConfirm' | 'leaveStay') => {
    await user.click(screen.getByRole('button', {name: 'Away'}));
    await user.click(await screen.findByRole('button', {name: t('layout', answerKey)}));
  };

  it.each([
    ['a help text', help],
    ['an option', optionBox],
  ] as const)('"Leave without saving" saves nothing of %s being typed', async (_what, box) => {
    const user = await open();
    await refuseOne(user);
    await user.type(box(), 'Peru');
    await leave(user, 'leaveConfirm');
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
    await act(async () => {});
    expect(form.writes).toHaveLength(1);
    expect(anyUnsavedTemplate()).toBe(false);
  });

  it('"Keep editing" keeps the text, and it is saved once it is left', async () => {
    const user = await open();
    await refuseOne(user);
    await user.type(help(), 'Of birth');
    await leave(user, 'leaveStay');
    expect(help()).toHaveValue('Of birth');
    await user.click(help());
    await user.tab();
    await waitFor(() => expect(fields()[0].description).toBe('Of birth'));
  });

  it('with nothing refused, a help text being typed is saved as the page goes', async () => {
    const user = await open();
    await select(user, 'Country');
    await user.type(help(), 'Of birth');
    await leavesFreely(user);
    await waitFor(() => expect(fields()[0].description).toBe('Of birth'));
    expect(form.writes).toHaveLength(1);
  });
});
