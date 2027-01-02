/**
 * What is typed in Form setup, when the session ends by itself or the page is closed: it is there again for
 * the same person, and saved once; the next person finds none of it. The real panel, queue and session
 * handling run here; only the network and the sign-in service are stand-ins.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const PERSON = {user: {id: 'u1', email: 'ann@example.com'}};
const auth = vi.hoisted(() => ({tell: null as null | ((event: string, session: unknown) => void)}));
const order = vi.hoisted(() => vi.fn());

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
vi.mock('@/services/extractionFieldService', () => ({insertField: vi.fn(), updateField: vi.fn()}));
vi.mock('@/services/templateService', async (original) => ({
  ...(await original<object>()),
  updateSection: vi.fn(),
}));
vi.mock('@/components/extraction/TemplateInstructionPane', () => ({TemplateInstructionPane: () => null}));
vi.mock('@/hooks/shared/useContainerNarrow', () => ({useContainerNarrow: () => false}));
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
import {clearAllTemplateSaves} from '@/stores/templateSaves';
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
  let fields: object[] = [AGE];
  let section: object = SECTION;
  order.mockImplementation(async () => ({data: [{...section, fields}], error: null}));
  vi.mocked(updateField).mockImplementation(async (_p, _t, _id, updates) => {
    fields = [{...fields[0], ...updates}, ...fields.slice(1)];
    return {ok: true, data: fields[0] as never};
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
