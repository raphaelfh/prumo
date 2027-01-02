/** Where and when to search: the line at the top of the Search view and the panel it opens. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {clearAllStartText} from '@/stores/protocolStartText';
import {aDraft, draftState, serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  DOCUMENT_PATH,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

const EDIT = {name: 'Edit where and when to search'};
const PANEL = {name: 'Where and when to search'};
const NEED_REASON = 'Write the reason in one line. It goes with the limit into the report.';
const NEED_DATE = 'Write one date at least, the first before the second.';
const DATES = 'Published from';
const DATES_NOT_KEPT = 'What you wrote for the dates was not kept. They need whole dates and a reason.';
const LANGUAGES_NOT_KEPT = 'What you wrote for the languages was not kept. They need at least one language and a reason.';

const blocks = (limits: Partial<NonNullable<BlocksStrategy['limits']>> = {}) => {
  const document = blocksStrategy(word('asthma')) as BlocksStrategy;
  return {...document, limits: {...document.limits, ...limits}} as StrategyDocument;
};
const SINCE_2010 = {dates: {from_date: '2010-01-01', to_date: null, reason: 'New drug'}};

type Values = NonNullable<Parameters<typeof createProtocolServer>[0]>;
interface SetUp {
  path?: string;
  document?: StrategyDocument | null;
  values?: Values;
  canReview?: boolean;
  read?: (stored: ProtocolRead) => ProtocolRead;
}
function open({path = STRATEGY_PATH, document = blocks(), values = {}, canReview = true, read}: SetUp = {}) {
  serveSearches(() => [], canReview);
  servePubmed();
  const api = serveStrategy(document && strategyRead(document), {canReview});
  const protocol = createProtocolServer({review_title: 'Stored title', ...values});
  const {container} = renderSearch(path, {protocol, read});
  return {api, protocol, container};
}

const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));
const line = async () => (await screen.findByText('Databases', {selector: 'dt'})).closest('dl') as HTMLElement;
/** What the line says, once the strategy is read. */
const says = async (words: string) => waitFor(async () => expect(await line()).toHaveTextContent(words));
async function openPanel() {
  await userEvent.click(await screen.findByRole('button', EDIT));
  return panel();
}
const panel = async () => within(await screen.findByRole('dialog', PANEL));
type Panel = Awaited<ReturnType<typeof panel>>;
/** The limits of the strategy are there once it is read. */
const box = (dialog: Panel, name: string) => dialog.findByLabelText(name);
const done = (dialog: Panel) => userEvent.click(dialog.getByRole('button', {name: 'Done'}));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
/** Longer than the delay before a save. */
const pastTheSave = () => wait(1100);
const limitsOf = (document: StrategyDocument) => (document as BlocksStrategy).limits;

describe('the line', () => {
  it('the line says databases, dates and languages, and any when nothing limits', async () => {
    open();
    await says('Databasesnot setDatesanyLanguagesany');
  });

  it('is there on the start screen too, with what the protocol says', async () => {
    open({
      document: null,
      values: {
        'protocol_metadata.databases': ['PubMed', 'Embase'],
        'protocol_metadata.search_date_from': '2010-01-01',
        'protocol_metadata.search_date_to': '2020-12-31',
        'protocol_metadata.language_restrictions': 'English only',
      },
    });
    await screen.findByRole('heading', {name: 'Build your PubMed search'});
    await says('DatabasesPubMed, EmbaseDates2010-01-01 to 2020-12-31LanguagesEnglish only');
  });

  it('with concepts the dates and languages are those of the strategy, not of the protocol', async () => {
    open({
      document: blocks({...SINCE_2010, languages: {languages: ['english', 'french'], reason: 'Read by us'}}),
      values: {'protocol_metadata.search_date_to': '1999-01-01'},
    });
    await says('Datesfrom 2010-01-01LanguagesEnglish, French');
  });
});

describe('the limits of a strategy with concepts', () => {
  it('with concepts a date and its reason go to the strategy, and nothing to the form', async () => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.type(await box(dialog, DATES), '2010-01-01');
    await userEvent.type(await box(dialog, 'Reason for the dates'), '  New drug  ');
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0), {timeout: 3000});
    expect(limitsOf(api.puts[api.puts.length - 1].document)).toMatchObject(SINCE_2010);
    await done(dialog);
    await closed();
    await says('Datesfrom 2010-01-01');
    expect(screen.queryByRole('button', {name: 'Save'})).toBeNull();
  });

  it('languages go in the order listed, with their reason', async () => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.click(await dialog.findByRole('checkbox', {name: 'French'}));
    await userEvent.click(dialog.getByRole('checkbox', {name: 'English'}));
    await userEvent.type(await box(dialog, 'Reason for the languages'), 'Read by us');
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0), {timeout: 3000});
    expect(limitsOf(api.puts[api.puts.length - 1].document)).toMatchObject({
      languages: {languages: ['english', 'french'], reason: 'Read by us'},
    });
  });

  it('a date without a reason keeps the panel open on Done and is not sent', async () => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.type(await box(dialog, DATES), '2010-01-01');
    await done(dialog);
    expect(dialog.getByRole('alert')).toHaveTextContent(NEED_REASON);
    expect(dialog.getByLabelText('Reason for the dates')).toBeInvalid();
    expect(dialog.getByLabelText('Reason for the dates')).toHaveAccessibleDescription(NEED_REASON);
    expect(dialog.getByLabelText(DATES)).toBeValid();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it.each([
    ['dates in the wrong order are refused', '2020-01-01', '2010-01-01'],
    ['a year before 1800 is refused', '1700-01-01', ''],
    ['a reason with no date is refused', '', ''],
  ])('%s', async (_, from, to) => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.type(await box(dialog, 'Reason for the dates'), 'Because');
    if (from) await userEvent.type(dialog.getByLabelText(DATES), from);
    if (to) await userEvent.type(dialog.getByLabelText('Published to'), to);
    // A date alone was whole for a moment: only what is wrong now must not be sent.
    await done(dialog);
    expect(dialog.getByRole('alert')).toHaveTextContent(NEED_DATE);
    expect(dialog.getByLabelText(DATES)).toBeInvalid();
    expect(dialog.getByLabelText(DATES)).toHaveAccessibleDescription(NEED_DATE);
    expect(dialog.getByLabelText('Reason for the dates')).toBeValid();
    await pastTheSave();
    expect(api.puts.filter(({document}) => limitsOf(document)?.dates?.to_date)).toHaveLength(0);
  });

  it('a reason with no language is refused', async () => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.type(await box(dialog, 'Reason for the languages'), 'Because');
    await done(dialog);
    expect(dialog.getByRole('alert')).toHaveTextContent('Choose at least one.');
    expect(dialog.getByRole('group', {name: 'Languages'})).toHaveAccessibleDescription('Choose at least one.');
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it.each([
    [DATES, 'Published to'],
    ['Published to', DATES],
  ])('a date typed in part marks its own box only: %s', async (partial, whole) => {
    const {api} = open();
    const dialog = await openPanel();
    const message = `${partial}: write a whole date that exists, or clear it.`;
    // jsdom has no parts of a date: the box is told what the browser would say of it.
    Object.defineProperty(await box(dialog, partial), 'validity', {value: {badInput: true}});
    await userEvent.type(dialog.getByLabelText(whole), '2010-01-01');
    await userEvent.type(dialog.getByLabelText('Reason for the dates'), 'Because');
    await done(dialog);
    expect(dialog.getByRole('alert')).toHaveTextContent(message);
    expect(dialog.getByLabelText(partial)).toBeInvalid();
    expect(dialog.getByLabelText(partial)).toHaveAccessibleDescription(message);
    expect(dialog.getByLabelText(whole)).toBeValid();
    expect(dialog.getByLabelText(whole)).not.toHaveAccessibleDescription();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it('a date typed in part and nothing else is not dropped unsaid', async () => {
    open();
    const dialog = await openPanel();
    const from = await box(dialog, DATES);
    Object.defineProperty(from, 'validity', {value: {badInput: true}});
    await userEvent.click(from);
    await done(dialog);
    expect(dialog.getByRole('alert')).toHaveTextContent(`${DATES}: write a whole date that exists, or clear it.`);
  });

  it('emptying the dates removes the limit', async () => {
    const {api} = open({document: blocks(SINCE_2010)});
    const dialog = await openPanel();
    fireEvent.change(await box(dialog, DATES), {target: {value: ''}});
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(limitsOf(api.puts[0].document)).toMatchObject({dates: null});
    // The reason was of the limit that is gone: it asks for no date.
    await done(dialog);
    await closed();
    await says('Datesany');
  });

  it('another date after the first was cleared keeps the reason', async () => {
    const {api} = open({document: blocks(SINCE_2010)});
    const dialog = await openPanel();
    fireEvent.change(await box(dialog, DATES), {target: {value: ''}});
    fireEvent.change(await box(dialog, DATES), {target: {value: '2015-01-01'}});
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(limitsOf(api.puts[0].document)).toMatchObject({dates: {from_date: '2015-01-01', reason: 'New drug'}});
  });

  it.each([
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['X', () => press('Close')],
  ])('%s drops only the incomplete limit', async (_, close) => {
    const {api} = open();
    const dialog = await openPanel();
    await userEvent.click(await dialog.findByRole('checkbox', {name: 'English'}));
    await userEvent.type(dialog.getByLabelText('Reason for the languages'), 'Read by us');
    await userEvent.type(dialog.getByLabelText(DATES), '2010-01-01');
    await close();
    await closed();
    await says('DatesanyLanguagesEnglish');
    expect(screen.getByText(DATES_NOT_KEPT).closest('[role="status"]')).toBeVisible();
    expect(screen.queryByText(LANGUAGES_NOT_KEPT)).toBeNull();
    await waitFor(() => expect(limitsOf(api.stored!.document)?.languages?.reason).toBe('Read by us'), {timeout: 3000});
    const again = await openPanel();
    expect(await box(again, DATES)).toHaveValue('');
    expect(screen.queryByText(DATES_NOT_KEPT)).toBeNull();
    await done(again);
    await closed();
    expect(screen.queryByText(DATES_NOT_KEPT)).toBeNull();
  });

  it('Escape from a box with a date typed in part says that it was not kept', async () => {
    open();
    const dialog = await openPanel();
    const from = await box(dialog, DATES);
    Object.defineProperty(from, 'validity', {value: {badInput: true}});
    await userEvent.click(from);
    await userEvent.keyboard('{Escape}');
    await closed();
    expect(await screen.findByText(DATES_NOT_KEPT)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', EDIT)).toHaveFocus());
  });

  it('says that languages without a reason were not kept', async () => {
    open();
    const dialog = await openPanel();
    await userEvent.click(await dialog.findByRole('checkbox', {name: 'English'}));
    await press('Close');
    await closed();
    expect(await screen.findByText(LANGUAGES_NOT_KEPT)).toBeVisible();
    expect(screen.queryByText(DATES_NOT_KEPT)).toBeNull();
  });

  it.each<[string, (dialog: Panel) => Promise<unknown>, (dialog: Panel) => HTMLElement]>([
    [
      'the reason of the dates',
      async (dialog) => userEvent.type(await box(dialog, DATES), '2010-01-01'),
      (dialog) => dialog.getByLabelText('Reason for the dates'),
    ],
    [
      'the first date',
      async (dialog) => userEvent.type(await box(dialog, 'Reason for the dates'), 'Because'),
      (dialog) => dialog.getByLabelText(DATES),
    ],
    [
      'the first language',
      async (dialog) => userEvent.type(await box(dialog, 'Reason for the languages'), 'Because'),
      (dialog) => dialog.getByRole('checkbox', {name: 'English'}),
    ],
  ])('Done moves the focus to what is missing: %s', async (_, write, missing) => {
    open();
    const dialog = await openPanel();
    await write(dialog);
    await done(dialog);
    expect(missing(dialog)).toHaveFocus();
    // Writing in one limit does not pull the focus to the other.
    await userEvent.type(dialog.getByLabelText('Databases'), 'P');
    expect(dialog.getByLabelText('Databases')).toHaveFocus();
    await done(dialog);
    expect(missing(dialog)).toHaveFocus();
  });

  it('each reason says why it is asked', async () => {
    open();
    const dialog = await openPanel();
    expect(await box(dialog, 'Reason for the dates')).toHaveAttribute('placeholder', 'Why only these years? Needed to use the dates.');
    expect(dialog.getByLabelText('Reason for the languages')).toHaveAttribute(
      'placeholder',
      'Why only these languages? Needed to use them.',
    );
  });

  it('is locked while a conflict waits', async () => {
    const {api} = open();
    const dialog = await openPanel();
    api.stored = strategyRead(blocks({humans: {reason: 'Theirs'}}), 2);
    await userEvent.click(await dialog.findByRole('checkbox', {name: 'English'}));
    await userEvent.type(dialog.getByLabelText('Reason for the languages'), 'Mine');
    await waitFor(() => expect(screen.getByLabelText(DATES)).toBeDisabled(), {timeout: 3000});
    expect(screen.getByLabelText('Reason for the languages')).toBeDisabled();
    expect(screen.getByLabelText('English')).toBeDisabled();
  });
});

describe('the fields of the protocol', () => {
  it('with a text strategy the dates are the protocol\'s fields', async () => {
    const {api} = open({document: textStrategy()});
    const dialog = await openPanel();
    await userEvent.type(await box(dialog, 'Search from'), '2010-01-01');
    expect(dialog.getByLabelText('Search to')).toBeInTheDocument();
    expect(dialog.getByLabelText('Languages')).toBeInTheDocument();
    expect(dialog.queryByLabelText(DATES)).toBeNull();
    await done(dialog);
    await says('Datesfrom 2010-01-01');
    // An edit of the page, which waits for its Save.
    expect(await screen.findByRole('button', {name: 'Save'})).toBeInTheDocument();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it('databases typed here are an unsaved edit of the page, there in the document', async () => {
    const {protocol} = open();
    const dialog = await openPanel();
    await userEvent.type(dialog.getByLabelText('Databases'), 'PubMed{Enter}');
    await done(dialog);
    await says('DatabasesPubMed');
    expect(protocol.saves()).toHaveLength(0);
    await press('Document view');
    await waitFor(() => expect(screen.getByLabelText('Title')).toBeVisible());
    // Beside the line of the hidden view, which says it too.
    expect(screen.getAllByText('PubMed').filter((chip) => !chip.closest('[hidden]'))).toHaveLength(1);
    expect(screen.getByRole('button', {name: 'Save'})).toBeInTheDocument();
  });

  it('a starting text that also fills Other sources goes to it in the document, where it is an unsaved edit', async () => {
    open();
    const dialog = await openPanel();
    await userEvent.click(dialog.getByRole('button', {name: /^Insert a starting text/}));
    await userEvent.click(await screen.findByRole('menuitem', {name: /^Shortcut: two databases/}));
    await waitFor(() => expect(screen.getByLabelText('Other sources')).toHaveFocus());
    await closed();
    expect(window.location.search).toBe('?tab=protocol');
  });

  it('More is closed, and holds the rare fields, the first brought into sight', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    open();
    const dialog = await openPanel();
    expect(dialog.queryByLabelText('Other sources')).toBeNull();
    await userEvent.click(dialog.getByRole('button', {name: 'More'}));
    for (const name of ['Other sources', 'Unpublished studies', 'Link to the search strategy']) {
      expect(dialog.getByLabelText(name)).toBeInTheDocument();
    }
    const [first] = scrolled.mock.contexts as Element[];
    expect(first).toContainElement(dialog.getByLabelText('Other sources'));
    expect(first).not.toContainElement(dialog.getByLabelText('Unpublished studies'));
    expect(scrolled).toHaveBeenCalledWith({block: 'nearest'});
    scrolled.mockRestore();
  });

  it('a text typed in More is an edit of the page: closing asks nothing, and the document has it', async () => {
    open();
    const dialog = await openPanel();
    await userEvent.click(dialog.getByRole('button', {name: 'More'}));
    await userEvent.type(dialog.getByLabelText('Unpublished studies'), 'We write to authors');
    await userEvent.keyboard('{Escape}');
    await closed();
    await press('Document view');
    for (const more of await screen.findAllByRole('button', {name: /^More details/})) await userEvent.click(more);
    expect(screen.getByLabelText('Unpublished studies')).toHaveValue('We write to authors');
  });

  it('no id is twice in the page', async () => {
    open();
    const dialog = await openPanel();
    await box(dialog, DATES);
    await userEvent.click(dialog.getByRole('button', {name: 'More'}));
    const ids = [...document.querySelectorAll('[id]')].map(({id}) => id);
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
    expect(ids).toContain('search-protocol-protocol_metadata-databases');
    expect(ids).not.toContain('protocol-protocol_metadata-databases');
  });
});

describe('who may do what', () => {
  const reader = (stored: ProtocolRead): ProtocolRead => ({...stored, can_edit: false});
  const values = {'protocol_metadata.databases': ['Embase']};

  it('a reviewer edits limits and reads databases; a viewer has no Edit', async () => {
    const {api} = open({read: reader, values});
    await says('DatabasesEmbase');
    const dialog = await openPanel();
    expect(dialog.getByRole('list', {name: 'Databases'})).toHaveTextContent('Embase');
    expect(dialog.queryByRole('textbox', {name: 'Databases'})).toBeNull();
    await userEvent.type(await box(dialog, DATES), '2010-01-01');
    await userEvent.type(dialog.getByLabelText('Reason for the dates'), 'New drug');
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0), {timeout: 3000});
  });

  it.each([
    ['a viewer', blocks(), false],
    ['a reviewer without concepts', textStrategy(), true],
  ])('%s has no Edit', async (_, document, canReview) => {
    const {api} = open({read: reader, values, document, canReview});
    await says('DatabasesEmbaseDatesanyLanguagesany');
    await waitFor(() => expect(api.gets).toBeGreaterThan(0));
    expect(screen.queryByRole('button', EDIT)).toBeNull();
  });
});

describe('opening, closing and coming back', () => {
  it('closing returns the focus to Edit', async () => {
    open();
    for (const close of [done, () => userEvent.keyboard('{Escape}')]) {
      await close(await openPanel());
      await closed();
      await waitFor(() => expect(screen.getByRole('button', EDIT)).toHaveFocus());
    }
  });

  it('Back with the panel open closes it and says what was not kept; the next one shows the document', async () => {
    open({path: DOCUMENT_PATH});
    await screen.findByLabelText('Title');
    await press('Strategy view');
    await userEvent.type(await box(await openPanel(), DATES), '2010-01-01');
    await act(async () => window.history.back());
    await closed();
    expect(await screen.findByText(DATES_NOT_KEPT)).toBeVisible();
    // The step back to the page lands after the panel has closed: a Back before that leaves from the wrong entry.
    await waitFor(() => expect(window.location.search).toContain('protocolTab=search'));
    await act(async () => window.history.back());
    expect(await screen.findByLabelText('Title')).toBeVisible();
  });

  it('databases typed in the panel outlive a draft started from the start box', async () => {
    clearAllStartText();
    const empty = (stored: ProtocolRead): ProtocolRead =>
      stored.document.review_title ? stored : {...stored, is_empty: true, is_unstarted: true, version: null};
    const {protocol} = open({document: null, values: {review_title: null}, read: empty});
    // After the page's own handlers, which say that nothing was drafted.
    const fake = serveDraft();
    const dialog = await openPanel();
    await userEvent.type(dialog.getByLabelText('Databases'), 'PubMed{Enter}');
    await done(dialog);
    await press('Document view');
    fireEvent.change(await screen.findByLabelText('Your question or idea'), {target: {value: 'Do statins help?'}});
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    await press('Draft my protocol');
    await screen.findByText(/This can take a few minutes/);
    protocol.externalWrite({review_title: 'AI title'});
    fake.state = draftState({draft: aDraft({status: 'done', version: protocol.versions(), filled: ['review_title']})});
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('AI title'), {timeout: 5000});
    expect(screen.getAllByText('PubMed').filter((chip) => !chip.closest('[hidden]'))).toHaveLength(1);
    expect(screen.getByRole('button', {name: 'Save'})).toBeInTheDocument();
    expect(protocol.stored('protocol_metadata.databases')).toEqual([]);
  });
});
