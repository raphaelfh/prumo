/**
 * What is typed in Form setup, when the session ends by itself or the page is closed: it is there again for
 * the same person, and saved once; the next person finds none of it. The real panel, queue and session
 * handling run here; only the network and the sign-in service are stand-ins.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const PERSON = {user: {id: 'u1', email: 'ann@example.com'}};
const auth = vi.hoisted(() => ({tell: null as null | ((event: string, session: unknown) => void)}));
const order = vi.hoisted(() => vi.fn());
const page = vi.hoisted(() => ({isNarrow: false}));

vi.mock('@/lib/auth/startOver', () => ({startOver: vi.fn()}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({select: () => ({eq: () => ({order})})}),
    auth: {
      onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
        auth.tell = listener;
        return {data: {subscription: {unsubscribe: () => {}}}};
      },
      getSession: async () => ({data: {session: PERSON}, error: null}),
      signOut: async () => ({error: null}),
    },
  },
}));
vi.mock('@/services/extractionFieldService', () => ({insertField: vi.fn(), updateField: vi.fn(), unansweredQuestion: () => null}));
vi.mock('@/services/templateService', async (original) => ({
  ...(await original<object>()),
  updateSection: vi.fn(),
}));
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: () => null}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => page.isNarrow}));
vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));

import {SignInAgain} from '@/components/auth/SignInAgain';
import {TemplateConfigGridPanel} from '@/components/extraction/template-config/TemplateConfigGridPanel';
import {NO_FOCUS_REQUEST} from '@/components/extraction/template-config/useTemplateFocus';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {TooltipProvider} from '@/components/ui/tooltip';
import {AuthProvider, useAuth} from '@/contexts/AuthContext';
import {resetTemplateFieldInsertQueueForTests} from '@/hooks/extraction/useInsertTemplateField';
import {useGuardedAction} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {insertField, updateField} from '@/services/extractionFieldService';
import {updateSection} from '@/services/templateService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {anyUnsavedTemplate, clearAllTemplateSaves} from '@/stores/templateSaves';
import {stubStructuralHistory} from '@/test/helpers/structuralHistoryStub';

const signedOut = vi.fn();
const sectionActions = {onDelete: vi.fn(), onAddPerGroupSection: vi.fn()};
const instruction = {draft: null, onDraftChange: vi.fn()};

function Page() {
  const {user} = useAuth();
  const guarded = useGuardedAction();
  return (
    user && (
      <>
        <button type="button" onClick={() => guarded(signedOut)}>
          Sign out
        </button>
        <TemplateConfigGridPanel
          projectId="p1"
          templateId="t1"
          onDeleteField={vi.fn()}
          history={stubStructuralHistory()}
          sectionActions={sectionActions}
          onAddSection={vi.fn()}
          onAddGroup={vi.fn()}
          instruction={instruction}
          focusRequest={NO_FOCUS_REQUEST}
        />
      </>
    )
  );
}

async function open() {
  const client = new AppQueryClient({
    defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}},
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter>
          <AuthProvider>
            <Page />
            <LeaveGuardDialog />
            <SignInAgain />
          </AuthProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', {name: 'Age'});
  return userEvent.setup();
}

const tell = (event: string, session: unknown) => act(async () => auth.tell?.(event, session));
const end = () => tell('SIGNED_OUT', null);
const back = () => tell('SIGNED_IN', PERSON);
const locked = () => screen.queryByRole('alertdialog', {name: t('auth', 'lockedTitle')});
/** True when the browser would ask before it closes or reloads the page. */
const asksOnReload = () => !window.dispatchEvent(new Event('beforeunload', {cancelable: true}));

/** A write that waits for its answer. */
function held<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((done) => (answer = done));
  return {promise, answer: (value: T) => act(async () => answer(value))};
}

const REFUSED = {ok: false, error: new Error('You are signed out. Sign in to go on.')} as const;
const SECTION = {
  id: 's1',
  name: 's1',
  label: 'People',
  description: null,
  cardinality: 'many',
  entry_label: 'group',
  parent_entity_type_id: null,
  sort_order: 1,
};
const AGE = {id: 'f1', entity_type_id: 's1', name: 'age', label: 'Age', description: null, field_type: 'text', sort_order: 1};
const SEX = {...AGE, id: 'f3', name: 'sex', label: 'Sex', sort_order: 2};
const choices = (...values: string[]) => values.map((value) => ({value, label: value}));
/** What the server holds. */
let fields: {id: string}[];
let section: object;

const openQuestion = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', {name: 'Age'}));
  return screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel'));
};
const openSection = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(within(screen.getByRole('navigation')).getByRole('button', {name: /People/}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearAllTemplateSaves();
  resetTemplateFieldInsertQueueForTests();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  page.isNarrow = false;
  fields = [AGE];
  section = SECTION;
  order.mockImplementation(async () => ({data: [{...section, fields}], error: null}));
  vi.mocked(updateField).mockImplementation(async (_p, _t, id, updates) => {
    fields = fields.map((field) => (field.id === id ? {...field, ...updates} : field));
    return {ok: true, data: fields.find((field) => field.id === id) as never};
  });
  vi.mocked(insertField).mockImplementation(async (_p, _t, field) => {
    const row = {...field, id: 'f2'};
    fields = [...fields, row];
    return {ok: true, data: row as never};
  });
  vi.mocked(updateSection).mockImplementation(async (_p, _t, _id, changes) => {
    section = {...section, ...changes};
    return {ok: true, data: section as never};
  });
});

describe('the session ends while something is typed', () => {
  it('a text of the details pane waits for the same person and is saved once', async () => {
    const user = await open();
    const box = await openQuestion(user);
    await user.type(box, 'In full years');
    await end();
    expect(locked()).toBeInTheDocument();
    expect(updateField).not.toHaveBeenCalled();

    await back();
    expect(locked()).toBeNull();
    expect(box).toBeInTheDocument();
    expect(box).toHaveValue('In full years');
    await user.click(box);
    await user.tab();
    await waitFor(() => expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {description: 'In full years'}));
  });

  it.each([
    ['the description of a section', () => screen.getByLabelText(t('templateConfig', 'inspectorSectionDescriptionLabel')), 'Adults', 'description'],
    ['the name of one entry', () => screen.getByLabelText(t('templateConfig', 'entryLabelLabel')), ' of people', 'entry_label'],
  ] as const)('%s too', async (_what, control, typed, column) => {
    const user = await open();
    await openSection(user);
    const box = control();
    await user.type(box, typed);
    await end();
    expect(locked()).toBeInTheDocument();
    await back();
    expect(box).toBeInTheDocument();
    await user.click(box);
    await user.tab();
    const held = column === 'entry_label' ? 'group of people' : typed;
    await waitFor(() => expect(updateSection).toHaveBeenCalledExactlyOnceWith('p1', 't1', 's1', {[column]: held}));
  });

  it('the name of a new question stays in its row, and is added once', async () => {
    const user = await open();
    await user.click(screen.getByTestId('template-grid-add-field-s1'));
    const box = screen.getByLabelText(t('extraction', 'gridNewFieldAria'));
    await user.type(box, 'Weight');
    await end();
    expect(locked()).toBeInTheDocument();
    expect(insertField).not.toHaveBeenCalled();
    await back();
    expect(box).toHaveValue('Weight');
    await user.type(box, '{Enter}');
    expect(await screen.findByRole('button', {name: 'Weight'})).toBeInTheDocument();
    expect(insertField).toHaveBeenCalledTimes(1);
  });

  it('somebody else finds none of it', async () => {
    const user = await open();
    await user.type(await openQuestion(user), 'In full years');
    await end();
    await tell('SIGNED_IN', {user: {id: 'u2', email: 'ben@example.com'}});
    expect(screen.queryByDisplayValue('In full years')).toBeNull();
    expect(updateField).not.toHaveBeenCalled();
    expect(useLeaveGuardStore.getState().pages).toEqual([]);
  });
});

describe('the person is back and goes straight to another question', () => {
  type User = ReturnType<typeof userEvent.setup>;
  const option = () => screen.getByLabelText(t('extraction', 'optionAdd'), {selector: 'input'});
  const openOptions = (user: User) => user.click(screen.getByRole('button', {name: 'Age'}));

  const cases: [string, (user: User) => Promise<HTMLElement>, string, () => void][] = [
    [
      'the name of a new question',
      async (user) => {
        await user.click(screen.getByTestId('template-grid-add-field-s1'));
        return screen.getByLabelText(t('extraction', 'gridNewFieldAria'));
      },
      'Weight',
      () => expect(vi.mocked(insertField).mock.calls.map(([, , {label}]) => label)).toEqual(['Weight']),
    ],
    [
      'a new name of a question',
      async (user) => {
        await user.click(screen.getByRole('button', {name: 'Age'}));
        await user.keyboard('{F2}');
        return screen.getByLabelText(t('extraction', 'gridEditLabelAria'));
      },
      ' at entry',
      () => expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {label: 'Age at entry'}),
    ],
    [
      'a new option',
      async (user) => {
        await openOptions(user);
        return option();
      },
      'C',
      () => expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {allowed_values: choices('A', 'B', 'C')}),
    ],
    [
      'a new name of an option',
      async (user) => {
        await openOptions(user);
        await user.click(screen.getByRole('button', {name: t('templateConfig', 'optionLabelEditNamed').replace('{{label}}', 'A')}));
        return screen.getByLabelText(t('templateConfig', 'optionLabelEdit'));
      },
      '1',
      () =>
        expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {
          allowed_values: [{value: 'A', label: 'A1'}, ...choices('B')],
        }),
    ],
  ];
  const withOptions = () => {
    fields = [{...AGE, field_type: 'select', allowed_values: choices('A', 'B')} as never, SEX];
  };

  it.each(cases)('%s is saved once', async (_what, control, typed, expectSaved) => {
    withOptions();
    const user = await open();
    const box = await control(user);
    await user.type(box, typed);
    await end();
    expect(locked()).toBeInTheDocument();
    await back();
    await waitFor(() => expect(box).toHaveFocus());
    await user.click(screen.getByRole('button', {name: 'Sex'}));
    await waitFor(expectSaved);
    expect(box).not.toBeInTheDocument();
  });

  it.each(cases)('%s is saved too when its control goes without losing the focus first', async (_what, control, typed, expectSaved) => {
    withOptions();
    const user = await open();
    const box = await control(user);
    await user.type(box, typed);
    fireEvent.focusIn(screen.getByRole('button', {name: 'Sex'}));
    fireEvent.click(screen.getByRole('button', {name: 'Sex'}));
    await waitFor(expectSaved);
    expect(box).not.toBeInTheDocument();
  });

  it('one letter typed over a name counts as typed', async () => {
    withOptions();
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'Age'}));
    await user.keyboard('B');
    await end();
    expect(locked()).toBeInTheDocument();
    await back();
    await user.click(screen.getByRole('button', {name: 'Sex'}));
    await waitFor(() => expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {label: 'B'}));
  });

  it.each(cases)('somebody else finds none of it: %s', async (_what, control, typed) => {
    withOptions();
    const user = await open();
    await user.type(await control(user), typed);
    await end();
    await tell('SIGNED_IN', {user: {id: 'u2', email: 'ben@example.com'}});
    await act(async () => {});
    expect(insertField).not.toHaveBeenCalled();
    expect(updateField).not.toHaveBeenCalled();
    expect(anyUnsavedTemplate()).toBe(false);
  });

  it('an option and the new name of another are both kept', async () => {
    withOptions();
    const user = await open();
    await openOptions(user);
    await user.type(option(), 'C');
    await user.click(screen.getByRole('button', {name: t('templateConfig', 'optionLabelEditNamed').replace('{{label}}', 'A')}));
    await user.type(screen.getByLabelText(t('templateConfig', 'optionLabelEdit')), '1');
    fireEvent.click(screen.getByRole('button', {name: 'Sex'}));
    await waitFor(() => expect(fields[0]).toMatchObject({allowed_values: [{value: 'A', label: 'A1'}, ...choices('B', 'C')]}));
  });

  it('a text given up with Escape, or entered, is not saved again', async () => {
    withOptions();
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'Age'}));
    await user.keyboard('{F2}');
    await user.type(screen.getByLabelText(t('extraction', 'gridEditLabelAria')), ' at entry{Escape}');
    await user.keyboard('{F2}');
    await user.type(screen.getByLabelText(t('extraction', 'gridEditLabelAria')), ' in years{Enter}');
    await user.click(screen.getByRole('button', {name: 'Sex'}));
    expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {label: 'Age in years'});
  });

  it('a text left with "Leave without saving" is not saved', async () => {
    withOptions();
    const user = await open();
    signedOut.mockImplementationOnce(cleanup);
    await user.click(screen.getByTestId('template-grid-add-field-s1'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Weight');
    fireEvent.click(screen.getByRole('button', {name: 'Sign out'}));
    await user.click(await screen.findByRole('button', {name: t('layout', 'leaveConfirm')}));
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(insertField).not.toHaveBeenCalled();
  });

  it('the browser\'s Back closes the details of a narrow page, and the typed option is saved', async () => {
    withOptions();
    page.isNarrow = true;
    const user = await open();
    await user.click(screen.getByRole('button', {name: 'Age'}));
    await user.click(screen.getByRole('button', {name: t('extraction', 'inspectorToggle')}));
    await user.type(option(), 'C');
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true})));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(updateField).toHaveBeenCalledExactlyOnceWith('p1', 't1', 'f1', {allowed_values: choices('A', 'B', 'C')}));
  });
});

describe('what was changed in a question that was not added', () => {
  const addWeight = async (user: ReturnType<typeof userEvent.setup>) => {
    const write = held<Awaited<ReturnType<typeof insertField>>>();
    vi.mocked(insertField).mockReturnValueOnce(write.promise);
    await user.click(screen.getByTestId('template-grid-add-field-s1'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Weight{Enter}{Escape}');
    await user.click(screen.getByRole('button', {name: 'Weight'}));
    return write;
  };
  const help = () => screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel'));

  it('goes with it when the person is back', async () => {
    const user = await open();
    const write = await addWeight(user);
    await user.type(help(), 'In kilograms');
    await user.tab();
    await end();
    await write.answer(REFUSED);
    await back();
    await waitFor(() => expect(fields[1]).toMatchObject({label: 'Weight', description: 'In kilograms'}));
    expect(insertField).toHaveBeenCalledTimes(2);
    expect(updateField).toHaveBeenCalledTimes(1);
  });

  it('goes with it on "Try again", a new name and a text half typed included', async () => {
    const user = await open();
    const write = await addWeight(user);
    const name = screen.getByLabelText(t('extraction', 'inspectorLabelLabel'));
    await user.type(name, ' at entry');
    await user.type(help(), 'In kilograms');
    await write.answer({ok: false, error: new Error('Too many questions')});
    expect(await screen.findByDisplayValue('Weight at entry')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: t('templateConfig', 'changeTryAgain')}));
    await waitFor(() => expect(fields[1]).toMatchObject({label: 'Weight at entry', description: 'In kilograms'}));
  });

  it('a name being changed stays in its control when the question gets its place', async () => {
    const user = await open();
    const write = await addWeight(user);
    await user.keyboard('{F2}');
    const box = screen.getByLabelText(t('extraction', 'gridEditLabelAria'));
    await user.type(box, ' at entry');
    const reads = order.mock.calls.length;
    fields = [...fields, {...AGE, id: 'f2', name: 'weight', label: 'Weight', sort_order: 2} as never];
    await write.answer({ok: true, data: fields[1] as never});
    await waitFor(() => expect(order.mock.calls.length).toBeGreaterThan(reads));
    expect(box).toBeInTheDocument();
    expect(box).toHaveValue('Weight at entry');
    await user.click(screen.getByRole('button', {name: 'Age'}));
    await waitFor(() => expect(fields[1]).toMatchObject({label: 'Weight at entry'}));
  });
});

describe('another question tells the entries apart', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>) => {
    await openSection(user);
    await user.selectOptions(screen.getByLabelText(t('templateConfig', 'inspectorEntryKeyLabel')), 'Sex');
  };
  const keys = () => vi.mocked(updateField).mock.calls.map(([, , id, updates]) => [id, updates]);
  const A_OFF = ['f1', {is_entity_key: false}];
  const B_ON = ['f3', {is_entity_key: true}];
  beforeEach(() => {
    fields = [{...AGE, is_entity_key: true} as never, SEX];
  });

  it('both halves of the choice go, in order, when the person is back', async () => {
    const user = await open();
    vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
    await choose(user);
    await waitFor(() => expect(screen.getAllByText(t('templateConfig', 'changeNotSavedMark'))).toHaveLength(2));
    expect(keys()).toEqual([A_OFF]);
    await end();
    await back();
    await waitFor(() => expect(keys()).toEqual([A_OFF, A_OFF, B_ON]));
    await waitFor(() => expect(screen.queryByText(t('templateConfig', 'changeNotSavedMark'))).toBeNull());
  });

  it.each(['Age', 'Sex'])('"Try again" on %s sends both, and "Undo" gives both up', async (name) => {
    const user = await open();
    const failed = {ok: false, error: new Error('Not now')} as const;
    vi.mocked(updateField).mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
    await choose(user);
    expect(await screen.findAllByText(t('templateConfig', 'changeNotSavedMark'))).toHaveLength(2);
    await user.click(screen.getByRole('button', {name: new RegExp(`^${name}`)}));
    await user.click(screen.getByRole('button', {name: t('templateConfig', 'changeTryAgain')}));
    await waitFor(() => expect(keys()).toEqual([A_OFF, A_OFF]));
    await user.click(await screen.findByRole('button', {name: t('templateConfig', 'changeUndo')}));
    expect(screen.queryByText(t('templateConfig', 'changeNotSavedMark'))).toBeNull();
    expect(fields[0]).toMatchObject({is_entity_key: true});
  });
});

describe('the session ends while a write is on its way', () => {
  it('a refused new question waits, and is added once when the person is back', async () => {
    const user = await open();
    const write = held<Awaited<ReturnType<typeof insertField>>>();
    vi.mocked(insertField).mockReturnValueOnce(write.promise);
    await user.click(screen.getByTestId('template-grid-add-field-s1'));
    await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), 'Weight{Enter}{Escape}');
    await waitFor(() => expect(insertField).toHaveBeenCalledTimes(1));
    await end();
    expect(locked()).toBeInTheDocument();
    await write.answer(REFUSED);
    expect(screen.getByDisplayValue('Weight')).toBeInTheDocument();
    await back();

    expect(await screen.findByRole('button', {name: 'Weight'})).toBeInTheDocument();
    expect(insertField).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', {name: t('templateConfig', 'changeTryAgain')})).toBeNull();
  });

  it('a refused text waits in its control, and is saved once when the person is back', async () => {
    const user = await open();
    const write = held<Awaited<ReturnType<typeof updateField>>>();
    vi.mocked(updateField).mockReturnValueOnce(write.promise);
    await user.type(await openQuestion(user), 'In full years');
    await user.tab();
    await waitFor(() => expect(updateField).toHaveBeenCalledTimes(1));
    await end();
    expect(locked()).toBeInTheDocument();
    await write.answer(REFUSED);
    expect(screen.getByDisplayValue('In full years')).toBeInTheDocument();
    await back();

    await waitFor(() => expect(updateField).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(t('templateConfig', 'changeNotSavedMark'))).toBeNull());
    expect(screen.getByDisplayValue('In full years')).toBeInTheDocument();
    expect(updateField).toHaveBeenCalledTimes(2);
  });

  it('what was refused for another reason waits for the person, not for the session', async () => {
    const user = await open();
    vi.mocked(updateField).mockResolvedValueOnce({ok: false, error: new Error('Too long')});
    await user.type(await openQuestion(user), 'In full years');
    await user.tab();
    expect(await screen.findByText(t('templateConfig', 'changeNotSavedMark'))).toBeInTheDocument();
    await end();
    await back();
    expect(updateField).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', {name: t('templateConfig', 'changeTryAgain')}));
    await waitFor(() => expect(screen.queryByText(t('templateConfig', 'changeNotSavedMark'))).toBeNull());
  });

  it('a refused name of a section stays in the grid, marked, until the person is back', async () => {
    const user = await open();
    vi.mocked(updateSection).mockResolvedValueOnce(REFUSED);
    await openSection(user);
    const box = screen.getByLabelText(t('templateConfig', 'entryLabelLabel'));
    await user.clear(box);
    await user.type(box, 'cohort{Enter}');
    expect(await screen.findByText(t('templateConfig', 'changeNotSavedMark'))).toBeInTheDocument();
    expect(box).toHaveValue('cohort');
    await end();
    expect(locked()).toBeInTheDocument();
    await back();
    await waitFor(() => expect(updateSection).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(t('templateConfig', 'changeNotSavedMark'))).toBeNull());
    expect(box).toHaveValue('cohort');
  });
});

describe('a page that is closed, and a sign-out', () => {
  it('a reload asks while text is typed, and while a write is on its way', async () => {
    const user = await open();
    expect(asksOnReload()).toBe(false);
    const write = held<Awaited<ReturnType<typeof updateField>>>();
    vi.mocked(updateField).mockReturnValueOnce(write.promise);
    await user.type(await openQuestion(user), 'In full years');
    expect(asksOnReload()).toBe(true);
    await user.tab();
    await waitFor(() => expect(updateField).toHaveBeenCalledTimes(1));
    expect(asksOnReload()).toBe(true);
    await write.answer({ok: true, data: {} as never});
    await waitFor(() => expect(asksOnReload()).toBe(false));
  });

  it('a sign-out waits for a write on its way, and goes on once it is stored', async () => {
    const user = await open();
    const write = held<Awaited<ReturnType<typeof updateField>>>();
    vi.mocked(updateField).mockReturnValueOnce(write.promise);
    await user.type(await openQuestion(user), 'In full years');
    await user.click(screen.getByRole('button', {name: 'Sign out'}));
    expect(await screen.findByText(t('layout', 'leaveLosesForm'))).toBeInTheDocument();
    expect(signedOut).not.toHaveBeenCalled();
    await write.answer({ok: true, data: {} as never});
    await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
  });
});
