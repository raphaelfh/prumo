/** "Insert a starting text" in the five fields, over the real hook and the fake server. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {ProtocolField} from '@/components/protocol/ProtocolField';
import {ProtocolHeaderActions} from '@/components/protocol/ProtocolHeaderActions';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {protocolTexts} from '@/lib/copy/protocolTexts';
import {editsOf, fieldId, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {
  createProtocolServer,
  previousRead,
  protocolReadWith,
  readBeforeTexts,
} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const SELECTION = 'protocol_metadata.screening_plan';
const ROB = 'protocol_metadata.rob_plan';
const DATABASES = 'protocol_metadata.databases';
const OTHER = 'protocol_metadata.other_id_methods';
const PUBMED = 'MEDLINE (via PubMed)';
const INSERT = 'Insert a starting text';
const CHOOSE = 'Choose the review type to see more';

const FIELDS: ProtocolFieldKey[] = [
  'review_title',
  'review_type',
  DATABASES,
  OTHER,
  SELECTION,
  'protocol_metadata.data_extraction_plan',
  ROB,
  'protocol_metadata.data_synthesis_strategy',
];

interface Options {
  values?: Parameters<typeof protocolReadWith>[0];
  chosen?: boolean;
  over?: Partial<ProtocolRead>;
  read?: ProtocolRead;
  /** The page's notices and top bar, or the whole document, instead of the fields alone. */
  show?: 'fields' | 'page' | 'document';
}

function Slot() {
  return <div>{useHeaderActions()}</div>;
}

function mount({values = {}, chosen, over = {}, read: given, show = 'fields'}: Options = {}) {
  const chose = chosen ?? values.review_type != null;
  const fake = createProtocolServer(values, 'p1', {chosen: chose});
  server.use(...fake.handlers, http.get('*/api/v1/me/oauth-connections', () => HttpResponse.json({ok: true, data: []})));
  const read = given ?? protocolReadWith(values, {review_type_chosen: chose, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: {doc: ProtocolDocumentApi | null} = {doc: null};
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const doc = useProtocolDocument('p1', read);
    Object.assign(probe, {doc});
    if (show === 'document') return <ProtocolDocument doc={doc} />;
    return (
      <>
        {show === 'page' && (
          <HeaderActionsProvider>
            <ProtocolHeaderActions
              doc={doc}
              projectName="Project"
              saveIsSecond={false}
              amendAsked={null}
              saveOpen={false}
              onSaveOpenChange={() => undefined}
            />
            <Slot />
            <ProtocolNotices doc={doc} readerNote={null} />
          </HeaderActionsProvider>
        )}
        {FIELDS.map((key) => (
          <ProtocolField key={key} doc={doc} fieldKey={key} />
        ))}
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const doc = () => probe.doc as ProtocolDocumentApi;
  const edits = () => editsOf(doc().form.getValues(), doc().ledger.read);
  const save = async () => {
    let outcome = '';
    await act(async () => {
      outcome = await doc().save('');
    });
    return outcome;
  };
  /** A colleague saves, and the background read arrives: cached, and held back while something is edited. */
  const colleagueSaves = async (values: Parameters<typeof fake.externalWrite>[0]) => {
    fake.externalWrite(values);
    await act(async () => {
      await queryClient.refetchQueries({queryKey: protocolKeys.document('p1')});
    });
    expect(queryClient.getQueryData<ProtocolRead>(protocolKeys.document('p1'))?.base_version).toBeGreaterThan(
      doc().ledger.read.base_version,
    );
  };
  return {fake, probe, doc, edits, save, colleagueSaves};
}

const field = (key: ProtocolFieldKey) => document.getElementById(fieldId(key)) as HTMLTextAreaElement;
const buttonName = (label: string) => `${INSERT}: ${label}`;
const trigger = (label: string) => screen.getByRole('button', {name: buttonName(label)});
const open = async (label: string) => {
  await userEvent.click(trigger(label));
  return screen.findByRole('menu');
};
const items = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((item) => item.textContent);
const choose = async (label: string, option: string) => {
  const menu = await open(label);
  await userEvent.click(within(menu).getByRole('menuitem', {name: (name) => name.startsWith(option)}));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
const rows = () => {
  const list = field(DATABASES).parentElement?.parentElement?.querySelector('ul');
  return [...(list?.querySelectorAll('li') ?? [])].map((row) => row.textContent);
};
const selection = (key: ProtocolFieldKey) => field(key).value.slice(field(key).selectionStart, field(key).selectionEnd);

beforeEach(() => vi.clearAllMocks());

describe('StartingTextMenu', () => {
  it('stands in the five fields, named after each, and in no other', async () => {
    mount({show: 'document'});
    for (const more of screen.getAllByRole('button', {name: /^More details/})) await userEvent.click(more);
    const buttons = screen.getAllByRole('button', {name: new RegExp(`^${INSERT}`)});
    expect(buttons.map((button) => button.textContent)).toEqual(
      ['Databases', 'Study selection', 'Data extraction', 'Risk of bias', 'Synthesis'].map(buttonName),
    );
    // Each in the label row of its own field.
    for (const [index, key] of ([DATABASES, SELECTION, 'protocol_metadata.data_extraction_plan', ROB, 'protocol_metadata.data_synthesis_strategy'] as const).entries()) {
      const row = buttons[index].parentElement as HTMLElement;
      expect(row.querySelector(`label[for="${fieldId(key)}"]`)).not.toBeNull();
    }
  });

  it('by keyboard alone: opens, chooses, and lands on the first blank; typing replaces that blank only', async () => {
    mount();
    trigger('Study selection').focus();
    await userEvent.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText(protocolTexts.menuHint)).toBeInTheDocument();
    await waitFor(() => expect(within(menu).getByRole('menuitem', {name: 'Two reviewers'})).toHaveFocus());
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(field(SELECTION)).toHaveFocus());
    expect(field(SELECTION)).toHaveValue(protocolTexts.selectTwoText);
    expect(selection(SELECTION)).toBe('[a third reviewer]');
    await userEvent.keyboard('the senior author');
    expect(field(SELECTION)).toHaveValue(protocolTexts.selectTwoText.replace('[a third reviewer]', 'the senior author'));
    for (const toasted of [toast.success, toast.info, toast.error]) expect(toasted).not.toHaveBeenCalled();
  });

  it('is an unsaved edit: Save is offered, no request goes out; Discard takes it back', async () => {
    const {fake, doc, edits} = mount({show: 'page'});
    expect(screen.queryByRole('button', {name: 'Save'})).toBeNull();
    await choose('Study selection', 'Two reviewers');
    expect(await screen.findByRole('button', {name: 'Save'})).toBeInTheDocument();
    expect(edits()).toEqual({[SELECTION]: protocolTexts.selectTwoText});
    expect(fake.requests.filter((request) => request.method !== 'GET')).toEqual([]);

    act(() => doc().discard());
    expect(field(SELECTION)).toHaveValue('');
    expect(edits()).toEqual({});
    expect(screen.queryByRole('button', {name: 'Save'})).toBeNull();
  });

  it('a filled field keeps its text and gets the new one after it; an AI draft mark goes, as for any edit', async () => {
    mount({values: {[SELECTION]: 'Ours first.'}, over: {ai_fields: [SELECTION]}});
    const mark = () => document.getElementById(`${fieldId(SELECTION)}-ai`);
    expect(mark()).not.toBeNull();
    await choose('Study selection', 'Two reviewers');
    expect(field(SELECTION)).toHaveValue(`Ours first.\n\n${protocolTexts.selectTwoText}`);
    expect(mark()).toBeNull();
  });

  it('follows the type as it is typed; an old default nobody confirmed offers no tool', async () => {
    mount({values: {review_type: 'interventional'}, chosen: false});
    let menu = await open('Risk of bias');
    expect(items(menu)).toEqual([CHOOSE]);
    await userEvent.keyboard('{Escape}');

    await userEvent.click(field('review_type'));
    await userEvent.click(await screen.findByRole('option', {name: /^Diagnostic tests/}));
    menu = await open('Risk of bias');
    expect(items(menu)).toEqual(['QUADAS-3', 'QUADAS-2']);
  });

  it('no type: Risk of bias has only "Choose the review type to see more", which focuses the type', async () => {
    const {edits} = mount();
    const menu = await open('Risk of bias');
    expect(items(menu)).toEqual([CHOOSE]);
    await userEvent.click(within(menu).getByRole('menuitem', {name: CHOOSE}));
    await waitFor(() => expect(field('review_type')).toHaveFocus());
    expect(edits()).toEqual({});
  });

  it('Study selection never says that a type adds something', async () => {
    mount();
    for (const label of ['Study selection', 'Data extraction']) {
      const menu = await open(label);
      expect(items(menu)).toHaveLength(2);
      expect(within(menu).queryByText(CHOOSE)).toBeNull();
      await userEvent.keyboard('{Escape}');
    }
    expect(items(await open('Synthesis'))).toEqual(['Describe only', CHOOSE]);
  });

  it('nothing is preselected', async () => {
    mount({values: {review_type: 'interventional'}});
    const menu = await open('Risk of bias');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
    expect(menu.querySelector('[aria-checked], [aria-selected]')).toBeNull();
    expect(menu.textContent).not.toMatch(/recommended/i);
  });

  it('databases: adds the missing ones, says which, and keeps a name typed and not added, once', async () => {
    const {edits} = mount({values: {[DATABASES]: ['embase']}});
    await userEvent.type(field(DATABASES), 'Scopus');
    const menu = await open('Databases');
    expect(within(menu).getByText(protocolTexts.menuHintItems)).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('menuitem', {name: 'Usual databases'}));

    await waitFor(() => expect(trigger('Databases')).toHaveFocus());
    expect(rows()).toEqual(['embase', 'Scopus', PUBMED]);
    expect(field(DATABASES)).toHaveValue('');
    expect(edits()).toEqual({[DATABASES]: ['embase', 'Scopus', PUBMED]});
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(`Added to Databases: ${PUBMED}`, undefined);
  });

  it('two databases: says before the click that Other sources gets the limit; both change in one save', async () => {
    const {fake, save} = mount();
    const menu = await open('Databases');
    const short = within(menu).getByRole('menuitem', {name: /^Shortcut: two databases/});
    expect(short).toHaveTextContent('Also adds its limit to Other sources');
    await userEvent.click(short);

    await waitFor(() => expect(field(OTHER)).toHaveFocus());
    expect(selection(OTHER)).toBe('[name the two]');
    expect(rows()).toEqual([PUBMED, 'Embase']);
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      `Added to Databases: ${PUBMED}, Embase. Its limit is in Other sources.`,
      undefined,
    );
    expect(await save()).toBe('saved');
    expect(fake.saves().map((body) => body.fields)).toEqual([
      {protocol_metadata: {databases: [PUBMED, 'Embase'], other_id_methods: protocolTexts.dbShortText}},
    ]);
  });

  it('two databases into a list that holds others: nothing is removed, and the toast asks to remove the rest', async () => {
    mount({values: {[DATABASES]: ['Scopus']}});
    await choose('Databases', 'Shortcut: two databases');
    expect(rows()).toEqual(['Scopus', PUBMED, 'Embase']);
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(`Added to Databases: ${PUBMED}, Embase. Its limit is in Other sources.`, {
      description: protocolTexts.moreThanTwo,
    });
  });

  it('two databases when both are there: only Other sources changes, and the toast names no empty list', async () => {
    const {edits} = mount({values: {[DATABASES]: [PUBMED, 'Embase']}});
    await choose('Databases', 'Shortcut: two databases');
    expect(edits()).toEqual({[OTHER]: protocolTexts.dbShortText});
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(protocolTexts.addedOther, undefined);
  });

  it('two databases when the sentence is there: the missing database alone, and the focus is on the button', async () => {
    const {edits} = mount({values: {[DATABASES]: ['Embase'], [OTHER]: protocolTexts.dbShortText}});
    await choose('Databases', 'Shortcut: two databases');
    await waitFor(() => expect(trigger('Databases')).toHaveFocus());
    expect(edits()).toEqual({[DATABASES]: ['Embase', PUBMED]});
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(`Added to Databases: ${PUBMED}`, undefined);
  });

  it('already there: says so, changes nothing, and the focus is on the button', async () => {
    const {edits} = mount({values: {[SELECTION]: protocolTexts.selectTwoText}});
    await choose('Study selection', 'Two reviewers');
    expect(toast.info).toHaveBeenCalledExactlyOnceWith('Already there. Nothing was added.');
    expect(edits()).toEqual({});
    await waitFor(() => expect(trigger('Study selection')).toHaveFocus());
  });

  it('a diagnostic review is offered QUADAS-3, then QUADAS-2; for interventions Databases says where registers go', async () => {
    const {doc} = mount({values: {review_type: 'diagnostic'}});
    expect(items(await open('Risk of bias'))).toEqual(['QUADAS-3', 'QUADAS-2']);
    await userEvent.keyboard('{Escape}');
    let menu = await open('Databases');
    expect(within(menu).queryByText('Trial registers go in Other sources')).toBeNull();
    await userEvent.keyboard('{Escape}');

    act(() => doc().form.setValue('review_type', 'interventional', {shouldDirty: true}));
    menu = await open('Databases');
    expect(within(menu).getByRole('menuitem', {name: /^Usual databases/})).toHaveTextContent('Trial registers go in Other sources');
  });

  it('over the limit: nothing changes in either field, and the toast says the limit', async () => {
    const {edits} = mount({values: {[OTHER]: 'x'.repeat(3990)}});
    await choose('Databases', 'Shortcut: two databases');
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Nothing was added. At most 4000 characters.');
    expect(toast.success).not.toHaveBeenCalled();
    expect(edits()).toEqual({});
    expect(rows()).toEqual([]);
    await waitFor(() => expect(trigger('Databases')).toHaveFocus());
  });

  // The shortcut writes two fields. One of them goes back to its stored value here: written first, it
  // would leave nothing edited, and the page would take the colleague's read between the two writes.
  it('two databases over an unsaved removal from Databases: a colleague’s Other sources is asked about, not overwritten', async () => {
    const {fake, save, colleagueSaves} = mount({values: {[DATABASES]: [PUBMED, 'Embase'], [OTHER]: 'Old other sources.'}});
    const embase = screen.getByText('Embase').closest('li') as HTMLElement;
    await userEvent.click(within(embase).getByRole('button', {name: 'Remove'}));
    await colleagueSaves({[OTHER]: 'COLLEAGUE TEXT.'});

    await choose('Databases', 'Shortcut: two databases');
    expect(await save()).toBe('clash');
    expect(fake.stored(OTHER)).toBe('COLLEAGUE TEXT.');
  });

  it('two databases over the sentence removed from Other sources: a colleague’s Databases is asked about, not overwritten', async () => {
    const stored = `Old other sources.\n\n${protocolTexts.dbShortText}`;
    const {fake, save, colleagueSaves} = mount({values: {[DATABASES]: [PUBMED], [OTHER]: stored}});
    fireEvent.change(field(OTHER), {target: {value: 'Old other sources.'}});
    await colleagueSaves({[DATABASES]: [PUBMED, 'CINAHL']});

    await choose('Databases', 'Shortcut: two databases');
    expect(await save()).toBe('clash');
    expect(fake.stored(DATABASES)).toEqual([PUBMED, 'CINAHL']);
  });

  it('the save carries the chosen field alone', async () => {
    const {fake, save} = mount();
    await choose('Study selection', 'Shortcut: one reviewer after a shared sample');
    expect(await save()).toBe('saved');
    expect(fake.saves().map((body) => body.fields)).toEqual([
      {protocol_metadata: {screening_plan: protocolTexts.selectShortText}},
    ]);
  });

  it('a clash on an inserted text is asked about like any other', async () => {
    const {fake, save} = mount({show: 'page'});
    await choose('Study selection', 'Two reviewers');
    fake.externalWrite({[SELECTION]: 'Theirs.'});
    expect(await save()).toBe('clash');
    expect(screen.getByRole('button', {name: 'Keep mine'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Load latest'})).toBeInTheDocument();
    expect(fake.stored(SELECTION)).toBe('Theirs.');
  });

  it('a reader has no button', () => {
    mount({over: {can_edit: false}});
    expect(field(SELECTION)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: new RegExp(`^${INSERT}`)})).toBeNull();
  });

  it.each([
    ['before the planned use of AI', readBeforeTexts()],
    ['the previous one', previousRead()],
  ])('an API %s: no button; a save works', async (_name, read) => {
    const {save} = mount({read});
    const sent: unknown[] = [];
    server.use(
      http.patch('*/api/v1/projects/p1/protocol', async ({request}) => {
        sent.push(((await request.json()) as {fields: unknown}).fields);
        return HttpResponse.json({ok: true, data: {...read, base_version: 4, version: 4}});
      }),
    );
    expect(screen.queryByRole('button', {name: new RegExp(`^${INSERT}`)})).toBeNull();
    fireEvent.change(field(SELECTION), {target: {value: 'By hand.'}});
    expect(await save()).toBe('saved');
    expect(sent).toEqual([{protocol_metadata: {screening_plan: 'By hand.'}}]);
  });
});
