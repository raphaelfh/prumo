/**
 * Text being typed in an add row (Include, Exclude) or in the text field of a tag list is an unsaved
 * edit from its first character: over the real page, hook, leave guard and a fake server.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Profiler, useState} from 'react';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolHeaderActions} from '@/components/protocol/ProtocolHeaderActions';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {ProtocolSection} from '@/components/protocol/ProtocolSection';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const INCLUDE: ProtocolFieldKey = 'picots.population.inclusion';
const KEYWORDS: ProtocolFieldKey = 'review_keywords';
const noop = () => undefined;

const Slot = () => <div data-testid="slot">{useHeaderActions()}</div>;
/** An exit asked for by a shortcut: fired without a pointer, so it moves no focus by itself. */
function Exits() {
  const go = useGuardedNavigate();
  return (
    <button type="button" onClick={() => go('/elsewhere')}>
      shortcut
    </button>
  );
}

function mount(values: Parameters<typeof createProtocolServer>[0] = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = fake.read();
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const box: {doc: ProtocolDocumentApi | null; methods: number} = {doc: null, methods: 0};
  const hand = (doc: ProtocolDocumentApi) => {
    box.doc = doc;
  };
  function Page() {
    'use no memo'; // kept: hands the page's state to the test
    const doc = useProtocolDocument('p1', read);
    const [saveOpen, setSaveOpen] = useState(false);
    hand(doc);
    useLeaveGuard(useProtocolFact(doc, isDirty), () => false);
    return (
      <>
        <ProtocolHeaderActions
          doc={doc}
          projectName="Heart"
          saveIsSecond={false}
          amendAsked={null}
          saveOpen={saveOpen}
          onSaveOpenChange={setSaveOpen}
        />
        <ProtocolNotices doc={doc} readerNote={null} />
        <ProtocolSection doc={doc} section="question" registerSection={noop} />
        <ProtocolSection doc={doc} section="eligibility" registerSection={noop} />
        <Profiler id="methods" onRender={() => (box.methods += 1)}>
          <ProtocolSection doc={doc} section="methods" registerSection={noop} />
        </Profiler>
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <HeaderActionsProvider>
          <Slot />
          <Page />
          <LeaveGuardDialog />
          <Exits />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const doc = () => box.doc as ProtocolDocumentApi;
  return {fake, box, doc, inForm: (key: ProtocolFieldKey) => readValue(doc().form.getValues(), key)};
}

const openRow = async () => {
  await userEvent.click(screen.getByRole('button', {name: 'Add include criterion for population'}));
  return screen.getByRole('textbox', {name: 'population: Include'}) as HTMLTextAreaElement;
};
const saveButton = () => within(screen.getByTestId('slot')).queryByRole('button', {name: 'Save'});
const rows = () => screen.queryAllByRole('textbox', {name: /^population: Include \d$/}).map((row) => (row as HTMLTextAreaElement).value);
/** The keyword chips only: the list that follows the field the keywords are typed in. */
const chips = () => {
  const list = screen.getByRole('textbox', {name: 'Keywords'}).parentElement?.nextElementSibling as HTMLElement | null | undefined;
  return list ? within(list).queryAllByRole('listitem').map((chip) => chip.textContent) : [];
};

/** The two places a list is typed into, with one stored item each. */
const PLACES = [
  {place: 'an Include row', key: INCLUDE, open: openRow, shown: rows},
  {
    place: 'the Keywords field',
    key: KEYWORDS,
    open: async () => {
      const input = screen.getByRole('textbox', {name: 'Keywords'}) as HTMLInputElement;
      await userEvent.click(input);
      return input;
    },
    shown: chips,
  },
];

beforeEach(() => vi.clearAllMocks());

describe.each(PLACES)('text being typed in $place', ({key, open, shown}) => {
  it('is an unsaved edit from the first character, blank does not count, and it is no row or chip yet', async () => {
    const {inForm} = mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('  ');
    expect(saveButton()).toBeNull();
    expect(field).toHaveValue('  ');
    await userEvent.keyboard('A');
    expect(saveButton()).toBeInTheDocument();
    expect(inForm(key)).toEqual(['Stored', '  A']);
    expect(shown()).toEqual(['Stored']);
    expect(field).toHaveFocus();
    await userEvent.keyboard('{Backspace}');
    expect(saveButton()).toBeNull();
    expect(inForm(key)).toEqual(['Stored']);
  });

  it('keeps the caret where it is', async () => {
    mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('Adlts');
    field.setSelectionRange(2, 2);
    await userEvent.keyboard('u');
    expect(field).toHaveValue('Adults');
    expect(field.selectionStart).toBe(3);
  });

  it('makes a shortcut ask before leaving, and Keep editing gives the text and the focus back', async () => {
    mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('Half');
    fireEvent.click(screen.getByRole('button', {name: 'shortcut'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Keep editing'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(field).toBeInTheDocument();
    expect(field).toHaveFocus();
    await userEvent.keyboard(' typed');
    expect(field).toHaveValue('Half typed');
  });

  it('is stored by Save, reached by keyboard', async () => {
    const {fake} = mount({[key]: ['Stored']});
    await open();
    await userEvent.keyboard(' Half ');
    act(() => saveButton()?.focus());
    await userEvent.keyboard('{Enter}');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Half')).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(fake.stored(key)).toEqual(['Stored', 'Half']));
  });

  it('is stored by a save while focus is still in the field, and typing goes on', async () => {
    const {fake, doc} = mount({[key]: ['', 'Stored']});
    const field = await open();
    await userEvent.keyboard('Half ');
    await act(async () => {
      await doc().save('');
    });
    expect(fake.stored(key)).toEqual(['Stored', 'Half']);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('Half ');
    expect(shown()).toEqual(['Stored']);
    await userEvent.keyboard('typed{Enter}');
    expect(shown()).toEqual(['Stored', 'Half typed']);
    expect(field).toHaveValue('');
  });

  it('typed on while a save is in flight, it survives', async () => {
    const {fake, doc, inForm} = mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('Half');
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    await userEvent.keyboard(' typed');
    await act(async () => {
      await saving;
    });
    expect(fake.stored(key)).toEqual(['Stored', 'Half']);
    expect(field).toHaveValue('Half typed');
    expect(inForm(key)).toEqual(['Stored', 'Half typed']);
  });

  it('is dropped by Discard, and no stored item takes its place in the field', async () => {
    const {doc, inForm} = mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('Half');
    act(() => doc().discard());
    expect(field).toHaveValue('');
    expect(inForm(key)).toEqual(['Stored']);
    expect(shown()).toEqual(['Stored']);
    await userEvent.keyboard('New');
    expect(inForm(key)).toEqual(['Stored', 'New']);
  });

  it('clashes like any edit: Load latest takes theirs, Keep mine keeps it', async () => {
    const {fake, doc, inForm} = mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard('Half');
    fake.externalWrite({[key]: ['Stored', 'Theirs']});
    await act(async () => {
      expect(await doc().save('')).toBe('clash');
    });
    expect(field).toHaveValue('Half');
    await act(async () => {
      await doc().loadLatest();
    });
    expect(inForm(key)).toEqual(['Stored', 'Theirs']);
    expect(shown()).toEqual(['Stored', 'Theirs']);
    expect(field).toHaveValue('');
  });

  it('Enter adds it once and stays ready; leaving the field adds what is left once', async () => {
    const {inForm} = mount({[key]: ['Stored']});
    const field = await open();
    await userEvent.keyboard(' One {Enter}');
    expect(field).toHaveFocus();
    expect(field).toHaveValue('');
    expect(shown()).toEqual(['Stored', 'One']);
    await userEvent.keyboard('Two');
    await userEvent.tab();
    expect(inForm(key)).toEqual(['Stored', 'One', 'Two']);
    expect(shown()).toEqual(['Stored', 'One', 'Two']);
  });

  it('typing renders no other section', async () => {
    const {box} = mount({[key]: ['Stored']});
    await open();
    await userEvent.keyboard('H');
    box.methods = 0;
    await userEvent.keyboard('alf typed text');
    expect(box.methods).toBe(0);
  });
});

describe('a tag that is already there', () => {
  it('is not added a second time, by Enter or by leaving the field, and is no edit', async () => {
    const {inForm} = mount({[KEYWORDS]: ['cohort']});
    const input = screen.getByRole('textbox', {name: 'Keywords'});
    await userEvent.type(input, 'cohort');
    expect(input).toHaveValue('cohort');
    expect(saveButton()).toBeNull();
    await userEvent.keyboard('{Enter}');
    expect(input).toHaveValue('');
    await userEvent.type(input, 'cohort');
    await userEvent.tab();
    expect(inForm(KEYWORDS)).toEqual(['cohort']);
    expect(chips()).toEqual(['cohort']);
  });

  it('can be the start of a longer one', async () => {
    const {inForm} = mount({[KEYWORDS]: ['cohort']});
    await userEvent.type(screen.getByRole('textbox', {name: 'Keywords'}), 'cohort study{Enter}');
    expect(inForm(KEYWORDS)).toEqual(['cohort', 'cohort study']);
  });
});
