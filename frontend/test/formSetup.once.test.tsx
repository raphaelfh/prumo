/**
 * What is typed in a small box of Form setup is saved once, on the question it was typed for. The real
 * editor, its queues, its Undo and the leave question run here, against a server that keeps what it is sent.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse, type HttpResponseResolver} from 'msw';
import {MemoryRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const db = vi.hoisted(() => ({sections: [] as Record<string, unknown>[], answers: null as Promise<void> | null}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({select: () => ({eq: () => ({order: async () => {
            const data = structuredClone(db.sections);
            await db.answers;
            return {data, error: null};
          }})})}),
    auth: {getSession: async () => ({data: {session: {access_token: 'a', user: {id: 'u1'}}}, error: null})},
  },
}));
const nothing = vi.hoisted(() => () => null);
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: nothing}));
vi.mock('@/components/extraction/TemplateInstructionControl', () => ({TemplateInstructionControl: nothing}));
vi.mock('@/components/extraction/template-config/TemplateExportButton', () => ({TemplateExportButton: nothing}));
vi.mock('@/components/extraction/template-config/TemplateConfigPublishControls', () => ({TemplateConfigPublishControls: nothing}));
vi.mock('@/components/extraction/dialogs', () => ({AddSectionDialog: nothing, ImportTemplateDialog: nothing}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => false}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn()}),
}));

import {toast} from 'sonner';

import {TemplateConfigEditor} from '@/components/extraction/TemplateConfigEditor';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {TooltipProvider} from '@/components/ui/tooltip';
import {resetTemplateFieldInsertQueueForTests} from '@/hooks/extraction/useInsertTemplateField';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {templateEntityTypesKeys} from '@/lib/query-keys/extraction';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {anyUnsavedTemplate, clearAllTemplateSaves} from '@/stores/templateSaves';
import {server} from '@/test/mocks/server';

// cmdk scrolls the selected option into view; jsdom has no layout.
Element.prototype.scrollIntoView = vi.fn();

type Row = Record<string, unknown> & {id: string};
type User = ReturnType<typeof userEvent.setup>;

const choices = (...values: string[]) => values.map((value) => ({value, label: value}));
const question = (id: string, label: string, more: object = {}): Row => ({
  id,
  entity_type_id: 's1',
  name: label.toLowerCase(),
  label,
  description: null,
  field_type: 'text',
  is_required: false,
  allowed_values: null,
  allowed_units: null,
  unit: null,
  sort_order: Number(id.slice(1)),
  ...more,
});
const section = (id: string, label: string, fields: Row[], parent: string | null = null) => ({
  id,
  name: id,
  label,
  description: null,
  cardinality: 'one',
  entry_label: null,
  parent_entity_type_id: parent,
  sort_order: Number(id.slice(1)),
  fields,
});

/** The writes, in the order the server got them. */
let writes: [string, string, unknown][];
/** How the server fails the next writes of a kind: with a status, or `lost`, when it did the work and no answer came. */
let fails: {method: string; how: number | 'lost' | 'offline'; times: number}[];
/** While set, every delete waits for it. */
let deletes: Promise<void> | null;
/** While set, every new question waits for it. */
let inserts: Promise<void> | null;
const made = new Map<unknown, string>();

const fieldsOf = (sectionId: string) => db.sections.find(({id}) => id === sectionId)?.fields as Row[] | undefined;
const fields = () => db.sections.flatMap((row) => row.fields as Row[]);
const labels = () => fields().map(({label}) => label);
const ofKind = (method: string) => writes.filter(([kind]) => kind === method).map(([, id, body]) => [id, body]);

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const no = (status: number) =>
  HttpResponse.json({ok: false, error: {code: 'REFUSED', message: `No ${status}`}}, {status});

const answer =
  (method: string, work: (id: string, body: Record<string, unknown>) => unknown): HttpResponseResolver =>
  async ({params, request}) => {
    const body = request.method === 'DELETE' ? null : ((await request.json()) as Record<string, unknown>);
    const fail = fails.find((other) => other.method === method && other.times > 0);
    if (fail) fail.times -= 1;
    if (fail?.how === 'offline') return HttpResponse.error();
    const id = String(params.id ?? '');
    writes.push([method, id, body]);
    if (typeof fail?.how === 'number') return no(fail.how);
    const data = work(id, body ?? {});
    if (fail?.how === 'lost') return HttpResponse.error();
    return data === undefined ? no(404) : ok(data);
  };

const BASE = '*/api/v1/projects/p1/templates/t1';

beforeEach(() => {
  vi.clearAllMocks();
  clearAllTemplateSaves();
  resetTemplateFieldInsertQueueForTests();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  writes = [];
  fails = [];
  deletes = null;
  inserts = null;
  db.answers = null;
  made.clear();
  db.sections = [
    section('s1', 'Study', [
      question('f1', 'Country', {field_type: 'select', allowed_values: choices('Brazil', 'Chile')}),
      question('f2', 'Dose', {field_type: 'number', allowed_units: ['mg'], unit: 'mg'}),
      question('f3', 'Age'),
    ]),
    section('s2', 'Results', [question('f4', 'Effect', {entity_type_id: 's2'})]),
  ];
  server.use(
    http.patch(
      `${BASE}/fields/:id`,
      answer('PATCH', (id, body) => {
        const row = fields().find((field) => field.id === id);
        return row && Object.assign(row, body);
      }),
    ),
    http.post(`${BASE}/fields`, async (info) => {
      await inserts;
      return answer('POST', (_id, {request_id: requestId, ...body}) => {
        const sent = made.get(requestId);
        if (sent) return fields().find(({id}) => id === sent);
        const row = {...question(`f${fields().length + 10}`, ''), ...body} as Row;
        made.set(requestId, row.id);
        fieldsOf(String(body.entity_type_id))?.push(row);
        return fieldsOf(String(body.entity_type_id)) && row;
      })(info);
    }),
    http.delete(`${BASE}/fields/:id`, async (info) => {
      await deletes;
      return answer('DELETE', (gone) => {
        for (const row of db.sections) row.fields = (row.fields as Row[]).filter(({id}) => id !== gone);
        return {id: gone, deleted: true};
      })(info);
    }),
    http.delete(`${BASE}/sections/:id`, async (info) => {
      await deletes;
      return answer('DELETE', (gone) => {
        db.sections = db.sections.filter((row) => row.id !== gone && row.parent_entity_type_id !== gone);
        return {id: gone, deleted: true};
      })(info);
    }),
    http.post(
      `${BASE}/sections`,
      answer('SECTION', (_id, {request_id: _request, ...body}) => {
        const row = {...section('s9', '', []), ...body};
        db.sections.push(row);
        return row;
      }),
    ),
  );
});

function Away() {
  const go = useGuardedNavigate();
  return (
    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => go('/away')}>
      Away
    </button>
  );
}

let client: AppQueryClient;
async function open(): Promise<User> {
  client = new AppQueryClient({
    defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}},
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/form']}>
          <Away />
          <Routes>
            <Route path="/form" element={<TemplateConfigEditor projectId="p1" templateId="t1" templateName="Form" />} />
            <Route path="/away" element={<p>elsewhere</p>} />
          </Routes>
          <LeaveGuardDialog />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', {name: 'Country'});
  return userEvent.setup();
}

const select = (user: User, label: string) => user.click(screen.getByRole('button', {name: label}));
const optionBox = () => screen.getByLabelText(t('extraction', 'optionAdd'), {selector: 'input'});
const unitBox = () => screen.getByLabelText(t('extraction', 'unitAdd'), {selector: 'input'});
const typeSelect = () => screen.getByLabelText(t('extraction', 'inspectorTypeLabel'));
const undoButton = () => screen.getByRole('button', {name: new RegExp(`^${t('templateConfig', 'undoAction')}`)});
const named = (key: 'actionsForFieldAria', label: string) => t('extraction', key).replace('{{label}}', label);
const removeQuestion = async (user: User, label: string) => {
  await user.click(screen.getByRole('button', {name: named('actionsForFieldAria', label)}));
  await user.click(await screen.findByRole('menuitem', {name: t('extraction', 'deleteField')}));
};
/** A group says that all in it goes too. */
const isRemove = (name: string) =>
  [t('extraction', 'removeButton'), t('templateConfig', 'deleteRepeatingGroup')].includes(name);
const removeSection = async (user: User, label: string) => {
  await user.click(screen.getByRole('button', {name: `${t('extraction', 'gridSectionActions')} — ${label}`}));
  await user.click(await screen.findByRole('menuitem', {name: isRemove}));
};
const help = () => screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel'));
const add = async (user: User, label: string) => {
  await user.click(screen.getByTestId('template-grid-add-field-s1'));
  await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), `${label}{Enter}{Escape}`);
};
/** An edit of 'Country' that the server refuses. */
const refuseOne = async (user: User) => {
  fails = [{method: 'PATCH', how: 500, times: 1}];
  await select(user, 'Country');
  await user.click(screen.getByLabelText(t('extraction', 'inspectorRequiredSwitch')));
  await screen.findByText(t('templateConfig', 'changeNotSavedMark'));
};
/** The Undo of the last message that offered one. */
const messageUndo = () => {
  const offered = vi.mocked(toast).mock.calls.at(-1)?.[1]?.action as {onClick: () => void} | undefined;
  act(() => offered?.onClick());
};
const settled = () => waitFor(() => expect(anyUnsavedTemplate()).toBe(false));
/** Leaving asks nothing, and goes. */
const leavesFreely = async (user: User) => {
  await user.click(screen.getByRole('button', {name: 'Away'}));
  expect(await screen.findByText('elsewhere')).toBeInTheDocument();
};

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
    await waitFor(() => expect(writes).toHaveLength(2));
    await settled();
    const [first, second] = ofKind('PATCH');
    expect(first[1]).toEqual(entered);
    expect(second[1]).toMatchObject({field_type: type});

    await waitFor(() => expect(undoButton()).toBeEnabled());
    await user.click(undoButton());
    await waitFor(() => expect(writes).toHaveLength(3));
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
    await waitFor(() => expect(writes).toHaveLength(1));
    await select(user, 'Age');
    await settled();
    expect(writes).toHaveLength(1);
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
    await act(() => client.invalidateQueries({queryKey: templateEntityTypesKeys.byTemplate('t1')}));
    await waitFor(() => expect(typeSelect()).toHaveValue('number'));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(t('templateConfig', 'typeHasNoList')));
    expect(writes).toEqual([]);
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
    expect(writes.map(([kind]) => kind)).toEqual(['PATCH', 'DELETE']);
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
    if (!isGone) fails = [{method: 'DELETE', how: 500, times: 1}];
    let go!: () => void;
    deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeQuestion(user, 'Country');
    await select(user, 'Country');
    await user.type(optionBox(), 'Peru');
    await user.tab();
    await user.tab();
    await act(async () => go());
    await waitFor(() => expect(writes.map(([kind]) => kind)).toEqual(sent));
    await settled();
    expect(labels().includes('Country')).toBe(!isGone);
    expect(toast.error).toHaveBeenCalledTimes(isGone ? 0 : 1);
    await leavesFreely(user);
  });

  it('a text still in its box when the question goes is not sent', async () => {
    let go!: () => void;
    deletes = new Promise((done) => (go = done));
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
    (db.sections[0].fields as Row[]).shift();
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
    deletes = new Promise((done) => (go = done));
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
    (db.sections[0].fields as Row[]).shift();
    await editAnother(user);
    await settled();
    saysOnce('questionGone');
    await leavesFreely(user);
  });

  it('a new question goes with its section, and that is said', async () => {
    fails = [{method: 'POST', how: 500, times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    await screen.findByRole('button', {name: t('templateConfig', 'changeTryAgain')});
    db.sections.shift();
    await editAnother(user);
    await settled();
    saysOnce('sectionGone');
    await leavesFreely(user);
  });

  it('also when nothing of the form is left', async () => {
    const user = await open();
    await refuseOne(user);
    db.sections = [];
    await act(() => client.invalidateQueries({queryKey: templateEntityTypesKeys.byTemplate('t1')}));
    await settled();
    saysOnce('questionGone');
  });
});

it('an edit refused for a question that was just added stays, before the list shows the question too', async () => {
  let store!: () => void;
  let show!: () => void;
  inserts = new Promise((done) => (store = done));
  fails = [{method: 'PATCH', how: 500, times: 1}];
  const user = await open();
  db.answers = new Promise((done) => (show = done));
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
    db.sections.push(section('s3', 'Subgroups', [question('f5', 'Sex', {entity_type_id: 's3'})], 's2'));
    let go!: () => void;
    deletes = new Promise((done) => (go = done));
    const user = await open();
    await removeSection(user, 'Results');
    await select(user, 'Sex');
    await user.type(screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel')), 'At birth');
    await user.click(screen.getByTestId('template-grid-add-field-s3'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Gender');
    await act(async () => go());
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Sex'})).toBeNull());
    await settled();
    expect(writes.map(([kind]) => kind)).toEqual(['DELETE']);
    await leavesFreely(user);
  });
});

describe('"Try again" of a new question that got no answer', () => {
  const again = async (user: User) => {
    const button = await screen.findByRole('button', {name: t('templateConfig', 'changeTryAgain')}, {timeout: 3000});
    return () => user.click(button);
  };

  it.each([
    ['it had arrived', 'lost'],
    ['it had not', 'offline'],
  ] as const)('renamed and changed meanwhile, it is there once: %s', async (_what, how) => {
    fails = [{method: 'POST', how, times: 1}, {method: 'POST', how: 'offline', times: 1}];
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
    fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 3}];
    const user = await open();
    await add(user, 'Smoker');
    await (await again(user))();
    await user.type(await screen.findByDisplayValue('Smoker', {}, {timeout: 3000}), ' now');
    await (await again(user))();
    await settled();
    expect(fieldsOf('s1')?.slice(3)).toEqual([expect.objectContaining({label: 'Smoker now'})]);
  });

  it('a refusal after the lost answer does not make it another question', async () => {
    fails = [{method: 'POST', how: 'lost', times: 1}, {method: 'POST', how: 'offline', times: 1}, {method: 'POST', how: 429, times: 1}];
    const user = await open();
    await add(user, 'Smoker');
    await (await again(user))();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    await (await again(user))();
    await settled();
    expect(labels().filter((label) => label === 'Smoker')).toHaveLength(1);
  });

  it('a name that the server refused can be changed', async () => {
    fails = [{method: 'POST', how: 422, times: 1}];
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
    expect(writes).toHaveLength(1);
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
    expect(writes).toHaveLength(1);
  });
});
