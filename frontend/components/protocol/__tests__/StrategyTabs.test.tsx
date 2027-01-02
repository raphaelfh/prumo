/** The search strategy of each database, over the real hook and the fake server. */
import {focusManager} from '@tanstack/react-query';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {DATABASES, mountStrategy, pubmedBox, queryBox, tab} from '@/components/protocol/__tests__/strategyPage';
import {DATABASE_QUERIES, fieldId} from '@/lib/protocol/fields';
import {convertFromPubmed, fingerprint, type Target} from '@/lib/search/convert/convert';
import {protocolReadWith, readBeforeQueries} from '@/test/helpers/protocolFixtures';

const PUBMED = '"heart attack"[tiab] AND "Aspirin"[mh]';
const OTHER = 'statin[tiab]';
const LIST = ['PubMed', 'Embase', 'Scopus', 'CINAHL'];
const base = (text: string) => fingerprint(text) as string;
const into = (target: Target, text = PUBMED) => {
  const result = convertFromPubmed(text, target);
  return result.ok ? result.query : '';
};
const entry = (query: string, state = 'converted', from = base(PUBMED)) => ({query, state, base: state === 'written' ? '' : from});
const values = (queries: Record<string, unknown> = {}, more = {}) =>
  ({[DATABASES]: LIST, search_strategy: PUBMED, [DATABASE_QUERIES]: queries, ...more}) as Parameters<typeof protocolReadWith>[0];

// In the tab on screen: a row of Databases has a "Remove" too.
const button = (name: string) => within(screen.getByRole('tabpanel')).getByRole('button', {name});
const noButton = (name: string) => expect(within(screen.getByRole('tabpanel')).queryByRole('button', {name})).toBeNull();
const open = (name: string | RegExp) => userEvent.click(tab(name));
const dialog = () => screen.findByRole('alertdialog');
const answer = async (name: string) => {
  await userEvent.click(within(await dialog()).getByRole('button', {name}));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
};
const FROM = 'Converted from PubMed. Not run on the site: check it there before you search.';
const EDITED = 'Converted from PubMed, then edited. Not run on the site: check it there before you search.';
const CHANGED = 'PubMed changed after this was converted.';
const UNREAD = /^Could not read the PubMed strategy near ".+"\. Nothing was changed\.$/;

beforeEach(() => vi.clearAllMocks());
afterEach(() => focusManager.setFocused(undefined));

const block = () => document.getElementById(fieldId(DATABASE_QUERIES));

describe('the tabs', () => {
  it('without another database or a query: the field as it was', () => {
    mountStrategy({values: {[DATABASES]: ['PubMed'], search_strategy: PUBMED}});
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByLabelText('Search strategy')).toBe(pubmedBox());
    expect(screen.queryByRole('button', {name: /^Convert/})).toBeNull();
  });

  it('PubMed first, then the list in its order, then what is stored without a tab; a tab without a query says so', () => {
    mountStrategy({
      values: values(
        {Embase: entry('a'), LILACS: entry('b'), 'MEDLINE (PubMed)': entry('c', 'written')},
        {[DATABASES]: ['Scopus', 'PubMed', 'Embase', 'embase.com']},
      ),
    });
    expect(screen.getAllByRole('tab').map((one) => one.textContent?.trim())).toEqual([
      'PubMed Base strategy',
      'Scopus\u00a0No strategy yet',
      'Embase',
      'LILACS Not in your databases',
      'MEDLINE (PubMed) Not in your databases',
    ]);
    expect(tab(/^PubMed/)).toHaveAttribute('aria-selected', 'true');
    expect(pubmedBox()).toHaveValue(PUBMED);
    expect(screen.getByRole('button', {name: 'Open Search'})).toBeInTheDocument();
  });

  it('an API that does not announce the key: one box, no tabs, nothing sent', async () => {
    const {save, fake} = mountStrategy({read: readBeforeQueries(protocolReadWith(values())), values: values()});
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', {name: /^Convert/})).toBeNull();
    fireEvent.change(pubmedBox(), {target: {value: OTHER}});
    await save();
    expect(fake.saves().map((body) => body.fields)).toEqual([{search_strategy: OTHER}]);
  });

  it('what is typed in one tab survives a switch, and the cursor stays where it was', async () => {
    const {queries} = mountStrategy({values: values()});
    await open(/^CINAHL/);
    await userEvent.type(queryBox(), 'TI statn');
    await userEvent.type(queryBox(), 'i', {initialSelectionStart: 7, initialSelectionEnd: 7});
    expect(queryBox().selectionStart).toBe(8);
    await open(/^Scopus/);
    expect(queryBox()).toHaveValue('');
    await open(/^PubMed/);
    fireEvent.change(pubmedBox(), {target: {value: OTHER}});
    await open(/^CINAHL/);
    expect(queryBox()).toHaveValue('TI statin');
    expect(queries().CINAHL).toEqual({query: 'TI statin', state: 'written', base: ''});
    await open(/^PubMed/);
    expect(pubmedBox()).toHaveValue(OTHER);
  });

  it('a database named like a part of an event is stored as any other', async () => {
    const {queries} = mountStrategy({values: values({}, {[DATABASES]: ['target']})});
    await open(/^target/);
    fireEvent.change(queryBox(), {target: {value: 'x'}});
    expect(queries()).toEqual({target: {query: 'x', state: 'written', base: ''}});
  });
});

it('the dot of a tab without a query goes with the last word of the name, also on a second line', () => {
  mountStrategy({values: values()});
  const name = within(tab(/^CINAHL/)).getByText(/^CINAHL/);
  // A space that does not break holds the two together.
  expect(name.firstChild?.textContent).toBe('CINAHL\u00a0');
  expect(name.querySelector('svg')).toHaveClass('inline-block');
  expect(tab(/^CINAHL/)).toHaveAccessibleName(/^CINAHL\sNo strategy yet$/);
});

describe('one database', () => {
  it.each([/^Embase/, /^CINAHL/])('an empty box asks what the PubMed one asks: %s', async (name) => {
    mountStrategy({values: values()});
    await open(name);
    expect(queryBox()).toHaveAttribute('placeholder', 'Which terms and filters will you use?');
  });

  it('without a query: says so, and converts on a press; the focus stays on the button', async () => {
    const {queries} = mountStrategy({values: values()});
    await open(/^Embase/);
    expect(screen.getByText('No strategy for Embase yet. Write one, or convert it from PubMed.')).toBeInTheDocument();
    await userEvent.click(button('Convert from PubMed'));
    expect(queries()).toEqual({Embase: entry(into('embase'))});
    expect(queryBox()).toHaveValue(into('embase'));
    expect(screen.getByText(FROM)).toBeInTheDocument();
    expect(screen.getByText('1 heading to check')).toBeInTheDocument();
    expect(button('Convert from PubMed')).toHaveFocus();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Converted from PubMed for Embase.', undefined);
  });

  it('one prumo does not convert for: says so, and has no button', async () => {
    mountStrategy({values: values()});
    await open(/^CINAHL/);
    expect(screen.getByText('No strategy for CINAHL yet. prumo does not convert for it: write it here.')).toBeInTheDocument();
    noButton('Convert from PubMed');
  });

  it('PubMed without a text: the button is off and says why', async () => {
    const {queries} = mountStrategy({values: values({}, {search_strategy: ' '})});
    expect(tab(/^PubMed/)).toHaveTextContent('No strategy yet');
    expect(button('Convert for the other databases')).toHaveAttribute('aria-disabled', 'true');
    await open(/^Embase/);
    expect(button('Convert from PubMed')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Convert from PubMed')).toHaveAccessibleDescription('Write the PubMed strategy first.');
    await userEvent.click(button('Convert from PubMed'));
    expect(queries()).toEqual({});
  });

  it('a PubMed text that cannot be read: the error under the button, nothing asked, nothing changed', async () => {
    const stored = {Embase: entry('mine', 'written')};
    const {queries} = mountStrategy({values: values(stored, {search_strategy: '(asthma[tiab]'})});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    expect(screen.getByRole('alert')).toHaveTextContent(UNREAD);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(queries()).toEqual(stored);
    await open(/^PubMed/);
    await userEvent.click(button('Convert for the other databases'));
    expect(screen.getByRole('alert')).toHaveTextContent(UNREAD);
    // It is said of that text, not of the next one.
    fireEvent.change(pubmedBox(), {target: {value: PUBMED}});
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it.each([
    ['Scopus', /^Scopus/, entry('x'), ['Headings became words']],
    ['LILACS', /^LILACS/, entry('mh:"A" AND mh:"B"'), ['2 headings search without their narrower terms: add them']],
    [
      'Embase',
      /^Embase/,
      entry("'a'/exp AND 'b'/exp AND ⟦not converted: 2020[dp]⟧ AND ⟦not converted: x[la]⟧"),
      ['2 headings to check', '2 parts were not converted. They are marked ⟦ ⟧ in the text: write them for this site or delete them.'],
    ],
  ])('what is left to check in %s', async (name, at, one, said) => {
    mountStrategy({values: values({[name]: one})});
    await open(at);
    for (const line of [FROM, ...said]) expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('typing makes it edited; clearing the box takes the query out and keeps the tab', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry(into('embase'))})});
    await open(/^Embase/);
    await userEvent.type(queryBox(), ' x');
    expect(queries().Embase).toEqual(entry(`${into('embase')} x`, 'edited'));
    expect(screen.getByText(EDITED)).toBeInTheDocument();
    await userEvent.clear(queryBox());
    expect(queries()).toEqual({});
    expect(queryBox()).toHaveFocus();
    expect(tab(/^Embase/)).toHaveTextContent('No strategy yet');
  });

  it.each(['written', 'edited'])('over a text that is %s it asks: Keep changes nothing, Replace converts; the focus is back on the button', async (state) => {
    const stored = {Embase: entry('mine', state)};
    const {queries} = mountStrategy({values: values(stored)});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    expect(await dialog()).toHaveAccessibleName('Replace the strategy for Embase?');
    await answer('Keep');
    expect(queries()).toEqual(stored);
    await waitFor(() => expect(button('Convert from PubMed')).toHaveFocus());
    await userEvent.click(button('Convert from PubMed'));
    await answer('Replace');
    expect(queries()).toEqual({Embase: entry(into('embase'))});
    await waitFor(() => expect(button('Convert from PubMed')).toHaveFocus());
  });

  it('PubMed changed since: "Convert again" converts, without asking over a text nobody edited', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry('old', 'converted', 'f0')})});
    await open(/^Embase/);
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    await userEvent.click(button('Convert again'));
    expect(queries()).toEqual({Embase: entry(into('embase'))});
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(button('Convert from PubMed')).toHaveFocus();
  });

  it('"Keep this text" stands for today’s PubMed query, and is asked about from then on', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry('old', 'converted', 'f0')})});
    await open(/^Embase/);
    await userEvent.click(button('Keep this text'));
    expect(queries()).toEqual({Embase: entry('old', 'edited')});
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(button('Convert from PubMed')).toHaveFocus();
    await userEvent.click(button('Convert from PubMed'));
    await answer('Keep');
  });

  it.each([
    ['empty', '', 'true'],
    ['unreadable', '(asthma[tiab]', 'false'],
  ])('a PubMed text that is %s now counts as changed, and there is nothing to keep the text for', async (_, text, isOff) => {
    mountStrategy({values: values({Embase: entry('old')}, {search_strategy: text})});
    await open(/^Embase/);
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    expect(button('Convert again')).toHaveAttribute('aria-disabled', isOff);
    noButton('Keep this text');
  });

  it('a limit: the toast names it and nothing is written', async () => {
    const long = Object.fromEntries([1, 2, 3, 4].map((n) => [`Site ${n}`, entry('x'.repeat(49_999), 'written')]));
    const {queries} = mountStrategy({values: values(long)});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Nothing was converted\. .*200,?000/));
    expect(queries()).toEqual(long);
  });

  it('a text over the limit: the error under the box names the database', async () => {
    mountStrategy({values: values()});
    await open(/^CINAHL/);
    fireEvent.change(queryBox(), {target: {value: 'x'.repeat(50_001)}});
    fireEvent.blur(queryBox());
    await waitFor(() => expect(queryBox()).toHaveAttribute('aria-invalid', 'true'));
    expect(queryBox()).toHaveAccessibleDescription(/CINAHL: at most 50000 characters/);
  });
});

describe('a query whose database is not in the list', () => {
  const stored = {LILACS: entry('mh:"A"')};

  it('"Remove" asks: Keep leaves it, Remove takes it out and the focus goes to the tab now open', async () => {
    const {queries} = mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    await userEvent.click(button('Remove'));
    expect(await dialog()).toHaveAccessibleName('Remove the strategy for LILACS?');
    await answer('Keep');
    expect(queries()).toEqual(stored);
    await waitFor(() => expect(button('Remove')).toHaveFocus());
    await userEvent.click(button('Remove'));
    await answer('Remove');
    expect(queries()).toEqual({});
    expect(screen.queryByRole('tab', {name: /^LILACS/})).toBeNull();
    await waitFor(() => expect(tab(/^PubMed/)).toHaveFocus());
  });

  it('a database of the list has no "Remove" there', async () => {
    mountStrategy({values: values({Embase: entry('a')})});
    await open(/^Embase/);
    noButton('Remove');
  });

  it('clearing its box leaves it there, empty, with the cursor; typing goes on in it', async () => {
    const {queries} = mountStrategy({values: values({...stored, WHO: entry('w')})});
    await open(/^LILACS/);
    const box = queryBox();
    const names = screen.getAllByRole('tab').map((one) => one.textContent?.split(/\s/)[0]);
    await userEvent.clear(box);
    expect(queries()).toEqual({WHO: entry('w')});
    expect(tab(/^LILACS\sNo strategy yet/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab').map((one) => one.textContent?.split(/\s/)[0])).toEqual(names);
    expect(queryBox()).toBe(box);
    expect(box).toHaveFocus();
    expect(box).toHaveValue('');
    // Nothing is left to take out.
    noButton('Remove');
    await userEvent.keyboard('abc');
    expect(queries()).toEqual({LILACS: entry('abc', 'edited', stored.LILACS.base), WHO: entry('w')});
    expect(box).toHaveFocus();
    expect(button('Remove')).toBeInTheDocument();
  });

  it('a text written by hand is cleared the same way, and stays written', async () => {
    const {queries} = mountStrategy({values: values({LILACS: entry('mine', 'written')})});
    await open(/^LILACS/);
    await userEvent.clear(queryBox());
    await userEvent.keyboard('abc');
    expect(queries()).toEqual({LILACS: entry('abc', 'written')});
  });

  it('the tab left empty goes when the person opens another', async () => {
    mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    await userEvent.clear(queryBox());
    await open(/^Embase/);
    expect(screen.queryByRole('tab', {name: /^LILACS/})).toBeNull();
  });

  it('the tab left empty goes with a save; what is typed next does not reach the PubMed text', async () => {
    const {queries, save} = mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    await userEvent.clear(queryBox());
    expect(await save()).toBe('saved');
    expect(screen.queryByRole('tab', {name: /^LILACS/})).toBeNull();
    expect(tab(/^PubMed/)).toHaveFocus();
    await userEvent.keyboard('abc');
    expect(queries()).toEqual({});
    expect(pubmedBox()).toHaveValue(PUBMED);
  });

  it('a database that leaves the list takes its empty tab with it', async () => {
    const {doc} = mountStrategy({values: values({Embase: entry('a')})});
    await open(/^Embase/);
    await userEvent.clear(queryBox());
    act(() => doc().form.setValue(DATABASES as never, ['Scopus'] as never, {shouldDirty: true}));
    expect(screen.queryByRole('tab', {name: /^Embase/})).toBeNull();
  });

  it('the last one removed: the field is alone again, and the focus is on it but in no box', async () => {
    mountStrategy({values: values(stored, {[DATABASES]: ['PubMed']})});
    await open(/^LILACS/);
    await userEvent.click(button('Remove'));
    await answer('Remove');
    expect(screen.queryByRole('tab')).toBeNull();
    await waitFor(() => expect(block()).toHaveFocus());
    expect(block()).toContainElement(pubmedBox());
    // Seen as well as held, but not for a click on an empty part of it.
    expect(block()).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring');
    expect(block()).not.toHaveClass('focus:ring-2');
    await userEvent.keyboard('abc');
    expect(pubmedBox()).toHaveValue(PUBMED);
  });

  it('a second spelling is never put under the cursor in place of the text just cleared', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry('one', 'written'), 'embase.com': entry('two', 'written')})});
    await open('Embase');
    await userEvent.clear(queryBox());
    expect(tab('Embase')).toHaveFocus();
    expect(queryBox()).toHaveValue('two');
    expect(queries()).toEqual({'embase.com': entry('two', 'written')});
  });
});

describe('"Convert for the other databases"', () => {
  it('fills the empty and the converted, leaves a person’s text, and the toast names both and the notes', async () => {
    const list = ['PubMed', 'Embase', 'Scopus', 'Web of Science', 'CINAHL'];
    const text = `${PUBMED}\n\nWe will also read the reference lists of the included studies.`;
    const mine = entry('mine', 'edited', 'f0');
    const {queries} = mountStrategy({values: values({Embase: entry('old', 'converted', 'f0'), Scopus: mine}, {[DATABASES]: list, search_strategy: text})});
    await userEvent.click(button('Convert for the other databases'));
    expect(queries()).toEqual({Embase: entry(into('embase')), Scopus: mine, 'Web of Science': entry(into('wos'))});
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Converted from PubMed for Embase, Web of Science.', {
      description: 'Left as they are: Scopus, CINAHL. The notes stay in PubMed.',
    });
    expect(button('Convert for the other databases')).toHaveFocus();
  });

  it('with nothing to fill it says so', async () => {
    mountStrategy({values: values({Embase: entry('mine', 'written')}, {[DATABASES]: ['Embase']})});
    await userEvent.click(button('Convert for the other databases'));
    expect(toast.info).toHaveBeenCalledExactlyOnceWith('Nothing was converted.', {description: 'Left as they are: Embase.'});
  });

  it('is not there when prumo converts for none of them', () => {
    mountStrategy({values: values({}, {[DATABASES]: ['CINAHL']})});
    noButton('Convert for the other databases');
  });
});

describe('who writes, and when', () => {
  it('a reader: the same tabs, read only, the notices and no button', async () => {
    mountStrategy({values: values({Embase: entry('old', 'converted', 'f0'), LILACS: entry('a')}), over: {can_edit: false}});
    noButton('Convert for the other databases');
    await open(/^Embase/);
    expect(queryBox()).toHaveAttribute('readonly');
    for (const line of [FROM, CHANGED]) expect(screen.getByText(line)).toBeInTheDocument();
    for (const name of ['Convert again', 'Keep this text']) noButton(name);
    await open(/^LILACS/);
    noButton('Remove');
    await open(/^Scopus/);
    expect(queryBox()).toHaveAttribute('placeholder', 'Not specified');
    expect(screen.queryByText(/^No strategy for/)).toBeNull();
  });

  it('marks an AI’s text on its own tab until a person changes it', async () => {
    mountStrategy({values: values({Embase: entry('a')}), over: {ai_fields: [DATABASE_QUERIES]}});
    expect(screen.queryByText('AI draft')).toBeNull();
    await open(/^Embase/);
    expect(queryBox()).toHaveAccessibleDescription(/^AI draft/);
    await userEvent.type(queryBox(), 'x');
    expect(screen.queryByText('AI draft')).toBeNull();
  });

  it('a draft runs: every button is off and nothing is written; then they are on again', async () => {
    const stored = {LILACS: entry('a', 'converted', 'f0')};
    const {queries, setDrafting} = mountStrategy({values: values(stored), drafting: true});
    expect(button('Convert for the other databases')).toHaveAccessibleDescription('Wait for the AI draft to end.');
    await open(/^LILACS/);
    for (const name of ['Convert again', 'Keep this text', 'Remove']) {
      expect(button(name)).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(button(name));
    }
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(queries()).toEqual(stored);
    setDrafting(false);
    expect(button('Keep this text')).toHaveAttribute('aria-disabled', 'false');
  });

  it('a save runs: the buttons are off until it ends', async () => {
    const {doc} = mountStrategy({values: values()});
    fireEvent.change(pubmedBox(), {target: {value: OTHER}});
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    expect(button('Convert for the other databases')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => void (await saving));
    expect(button('Convert for the other databases')).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('a form edit like any other', () => {
  it('is saved, and read again as it was', async () => {
    const {save, fake, queries, unmount} = mountStrategy({values: values()});
    await userEvent.click(button('Convert for the other databases'));
    const written = queries();
    expect(await save()).toBe('saved');
    expect(fake.saves().map((body) => body.fields)).toEqual([{protocol_metadata: {database_queries: written}}]);
    expect(fake.stored(DATABASE_QUERIES)).toEqual(written);
    unmount();
    mountStrategy({read: fake.read()});
    await open(/^Embase/);
    expect(queryBox()).toHaveValue(into('embase'));
    expect(screen.getByText(FROM)).toBeInTheDocument();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it('a save of another field leaves the stored map out', async () => {
    const {save, fake} = mountStrategy({values: values({Embase: entry('a')})});
    fireEvent.change(pubmedBox(), {target: {value: OTHER}});
    expect(await save()).toBe('saved');
    expect(fake.saves().map((body) => body.fields)).toEqual([{search_strategy: OTHER}]);
  });

  it.each([
    ['Keep mine', 'mine'],
    ['Load latest', 'theirs'],
  ])('two people changed it: the buttons wait for the choice, and "%s" ends it', async (choice, kept) => {
    const {save, fake} = mountStrategy({values: values({CINAHL: entry('old', 'written')})});
    await open(/^CINAHL/);
    fireEvent.change(queryBox(), {target: {value: 'mine'}});
    fake.externalWrite({[DATABASE_QUERIES]: {CINAHL: entry('theirs', 'written')}} as never);
    expect(await save()).toBe('clash');
    await open(/^Embase/);
    expect(button('Convert from PubMed')).toHaveAccessibleDescription('Choose between the versions of the protocol first.');
    await open(/^CINAHL/);
    await userEvent.click(screen.getByRole('button', {name: choice}));
    await waitFor(() => expect(screen.queryByRole('button', {name: choice})).toBeNull());
    expect(queryBox()).toHaveValue(kept);
    expect(fake.stored(DATABASE_QUERIES)).toEqual({CINAHL: entry(kept, 'written')});
    await open(/^Embase/);
    expect(button('Convert from PubMed')).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('"Go to field"', () => {
  it('opens the tab that was edited, over another that is on screen', async () => {
    const {goTo} = mountStrategy({values: values({Scopus: entry('s'), Embase: entry('e')}, {[DATABASES]: ['Scopus', 'Embase']})});
    await open(/^Embase/);
    fireEvent.change(queryBox(), {target: {value: 'edited'}});
    await open(/^Scopus/);
    goTo(DATABASE_QUERIES);
    await waitFor(() => expect(tab(/^Embase/)).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(queryBox()).toHaveFocus());
    expect(queryBox()).toHaveValue('edited');
  });

  it('with nothing edited, the first with a query', async () => {
    const {goTo} = mountStrategy({values: values({Scopus: entry('s')})});
    goTo(DATABASE_QUERIES);
    await waitFor(() => expect(queryBox()).toHaveFocus());
    expect(queryBox()).toHaveValue('s');
  });

  it('the search strategy, with a database tab open', async () => {
    const {goTo} = mountStrategy({values: values({Scopus: entry('s')})});
    await open(/^Scopus/);
    goTo('search_strategy');
    await waitFor(() => expect(pubmedBox()).toHaveFocus());
  });

  it('without a database tab, the strategy’s own block', async () => {
    const {goTo} = mountStrategy({values: {search_strategy: PUBMED}});
    goTo(DATABASE_QUERIES);
    await waitFor(() => expect(block()).toHaveFocus());
    expect(block()).toContainElement(pubmedBox());
  });
});

const SAID = (name: string) => `The strategy for ${name} changed while you were asked. Nothing was written.`;

describe('an answer is for the text that was asked about', () => {
  const mine = {Embase: entry('mine', 'written')};

  it('Replace: a colleague’s text that came meanwhile stays, and a sentence says so', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values(mine)});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await dialog();
    const theirs = {Embase: entry('theirs', 'written')};
    await colleagueSaves({[DATABASE_QUERIES]: theirs} as never);
    expect(queries()).toEqual(theirs);
    await answer('Replace');
    expect(queries()).toEqual(theirs);
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(SAID('Embase'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    ['another text', {[DATABASE_QUERIES]: {LILACS: entry('theirs')}}],
    ['the database in the list', {[DATABASES]: [...LIST, 'LILACS']}],
  ])('Remove: %s that came meanwhile keeps the query', async (_, written) => {
    const {queries, colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    await userEvent.click(button('Remove'));
    await dialog();
    await colleagueSaves(written as never);
    const now = queries();
    await answer('Remove');
    expect(queries()).toEqual(now);
    expect(now).toHaveProperty('LILACS');
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(SAID('LILACS'));
  });

  it('a query that is gone by then: nothing is written, and the focus is on the open tab', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    await userEvent.click(button('Remove'));
    await dialog();
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    await answer('Remove');
    expect(queries()).toEqual({});
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(SAID('LILACS'));
    await waitFor(() => expect(tab(/^PubMed/)).toHaveFocus());
  });

  it.each([
    ['Convert again', 'Replace'],
    ['Remove', 'Remove'],
  ])('a draft that starts under the dialog of "%s": nothing is written', async (asks, answers) => {
    const stored = {LILACS: entry('a', 'edited', 'f0')};
    const {queries, setDrafting} = mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    await userEvent.click(button(asks));
    await dialog();
    setDrafting(true);
    await answer(answers);
    expect(queries()).toEqual(stored);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('a read that comes in the background', () => {
  it('tabs that appear and go leave the PubMed box as it is, with its focus', async () => {
    const {colleagueSaves} = mountStrategy({values: values({}, {[DATABASES]: ['PubMed']})});
    const box = pubmedBox();
    box.focus();
    await colleagueSaves({[DATABASES]: ['PubMed', 'Embase']});
    expect(tab(/^Embase/)).toBeInTheDocument();
    expect(pubmedBox()).toBe(box);
    expect(box).toHaveFocus();
    await colleagueSaves({[DATABASES]: ['PubMed']});
    expect(screen.queryByRole('tab')).toBeNull();
    expect(pubmedBox()).toBe(box);
    expect(box).toHaveFocus();
  });

  it('the panel that held the focus goes: the open tab has it, or the block without tabs', async () => {
    const {colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')}, {[DATABASES]: ['Embase']})});
    await open(/^LILACS/);
    act(() => queryBox().focus());
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    expect(tab(/^PubMed/)).toHaveFocus();
    await open(/^Embase/);
    act(() => button('Convert from PubMed').focus());
    await colleagueSaves({[DATABASES]: []});
    expect(block()).toHaveFocus();
  });

  it('a focus that is elsewhere is never moved', async () => {
    const {colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    act(() => queryBox().focus());
    const elsewhere = document.getElementById(fieldId(DATABASES)) as HTMLElement;
    act(() => elsewhere.focus());
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    expect(elsewhere).toHaveFocus();
  });

  it('a click away from the box is a choice too: a read that takes the tab gives the focus to nothing', async () => {
    const {colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    await userEvent.click(queryBox());
    await userEvent.click(document.body);
    expect(document.body).toHaveFocus();
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    expect(screen.queryByRole('tab', {name: /^LILACS/})).toBeNull();
    expect(document.body).toHaveFocus();
  });

  it('a field that takes the focus in the update that took the tab keeps it', async () => {
    const {colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    const box = queryBox();
    act(() => box.focus());
    const elsewhere = document.getElementById(fieldId(DATABASES)) as HTMLElement;
    const remove = Node.prototype.removeChild;
    const spy = vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function (this: Node, child) {
      const gone = remove.call(this, child);
      if (gone.contains(box)) elsewhere.focus();
      return gone as never;
    });
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    spy.mockRestore();
    expect(box.isConnected).toBe(false);
    expect(elsewhere).toHaveFocus();
  });

  it('the window that loses the focus does not count as leaving the box; the page does not scroll', async () => {
    const {colleagueSaves} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    act(() => queryBox().focus());
    fireEvent.blur(queryBox());
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    expect(tab(/^PubMed/)).toHaveFocus();
    expect(focus).toHaveBeenCalledWith({preventScroll: true});
    focus.mockRestore();
  });

  it('the focus on the field alone stays when tabs appear', async () => {
    const {colleagueSaves} = mountStrategy({values: values({}, {[DATABASES]: ['PubMed']})});
    const field = block() as HTMLElement;
    act(() => field.focus());
    expect(field).toHaveFocus();
    await colleagueSaves({[DATABASES]: ['PubMed', 'Embase']});
    expect(tab(/^Embase/)).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('tabindex', '-1');
  });

  it('a tab that is gone is forgotten: a Discard brings it back closed', async () => {
    const {doc} = mountStrategy({values: values({LILACS: entry('a')})});
    await open(/^LILACS/);
    await userEvent.click(button('Remove'));
    await answer('Remove');
    act(() => doc().discard());
    expect(tab(/^LILACS/)).toHaveAttribute('aria-selected', 'false');
    expect(tab(/^PubMed/)).toHaveAttribute('aria-selected', 'true');
  });
});

describe('a text cut from a tab', () => {
  const old = entry('old text', 'converted', 'f0');
  const cut = () => userEvent.clear(queryBox());
  const paste = async (text = old.query) => {
    await userEvent.click(queryBox());
    await userEvent.paste(text);
  };

  it.each(['converted', 'edited'])('pasted back it is edited, from the same PubMed query, with its notices (%s)', async (state) => {
    const {queries} = mountStrategy({values: values({Embase: {...old, state}})});
    await open(/^Embase/);
    await cut();
    expect(queries()).toEqual({});
    await paste();
    expect(queries()).toEqual({Embase: {...old, state: 'edited'}});
    for (const line of [EDITED, CHANGED]) expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('in its own tab only, also after another was opened, and under the name it was stored with', async () => {
    const {queries} = mountStrategy({values: values({'embase.com': old})});
    await open(/^Embase/);
    await cut();
    await open(/^Scopus/);
    await paste('by hand');
    await open(/^Embase/);
    await paste();
    expect(queries()).toEqual({Scopus: entry('by hand', 'written'), 'embase.com': {...old, state: 'edited'}});
  });

  it('a text written by hand stays written', async () => {
    const {queries} = mountStrategy({values: values({Embase: entry('mine', 'written')})});
    await open(/^Embase/);
    await cut();
    await paste('mine');
    expect(queries()).toEqual({Embase: entry('mine', 'written')});
  });

  it('a save forgets it', async () => {
    const {queries, save} = mountStrategy({values: values({Embase: old})});
    await open(/^Embase/);
    await cut();
    expect(await save()).toBe('saved');
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a text cut while a save runs was not in it, and is remembered', async () => {
    const {queries, doc} = mountStrategy({values: values({Embase: old})});
    await open(/^Embase/);
    fireEvent.change(queryBox(), {target: {value: 'more'}});
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    fireEvent.change(queryBox(), {target: {value: ''}});
    await act(async () => void (await saving));
    expect(queries()).toEqual({});
    await paste();
    expect(queries()).toEqual({Embase: {...old, state: 'edited'}});
  });

  it('a discard forgets it', async () => {
    const {queries, doc} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    act(() => doc().discard());
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a restore forgets it', async () => {
    const {queries, doc, fake, colleagueSaves} = mountStrategy({values: values()});
    const before = fake.versions();
    await colleagueSaves({[DATABASE_QUERIES]: {Embase: old}} as never);
    await open(/^Embase/);
    await cut();
    await act(async () => expect(await doc().restore(before, doc().ledger.read.base_version)).toBe('restored'));
    await paste('by hand');
    expect(queries()).toEqual({Embase: entry('by hand', 'written')});
  });

  it('a read that brings a query to the tab forgets it', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    await colleagueSaves({[DATABASE_QUERIES]: {Embase: entry('theirs', 'written')}} as never);
    expect(queryBox()).toHaveValue('theirs');
    await colleagueSaves({[DATABASE_QUERIES]: {}} as never);
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'written')});
  });

  it('a read that brings none does not', async () => {
    const {queries, colleagueSaves} = mountStrategy({values: values()});
    await open(/^Embase/);
    await userEvent.click(button('Convert from PubMed'));
    await cut();
    await colleagueSaves({[DATABASES]: [...LIST, 'LILACS']});
    await paste();
    expect(queries()).toEqual({Embase: entry(old.query, 'edited')});
  });
});

it('without another database there is no panel: no role, no name, no tab stop', () => {
  mountStrategy({values: values({}, {[DATABASES]: ['PubMed']})});
  expect(within(block() as HTMLElement).queryByRole('tabpanel')).toBeNull();
  expect(block()?.querySelector('[tabindex="0"], [aria-labelledby]')).toBeNull();
});

describe('an error is of one database', () => {
  const LONG = 'x'.repeat(50_001);

  it('its box alone is marked', async () => {
    const {doc} = mountStrategy({values: values()});
    await open(/^CINAHL/);
    fireEvent.change(queryBox(), {target: {value: LONG}});
    await act(async () => void (await doc().validate()));
    expect(queryBox()).toHaveAttribute('aria-invalid', 'true');
    await open(/^Embase/);
    expect(queryBox()).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/at most 50000 characters/)).toBeNull();
  });

  it('a limit of all of them together is told in each', async () => {
    const long = Object.fromEntries([1, 2, 3, 4].map((n) => [`Site ${n}`, entry('x'.repeat(50_000), 'written')]));
    const {doc} = mountStrategy({values: values(long)});
    await open(/^CINAHL/);
    fireEvent.change(queryBox(), {target: {value: 'a'}});
    await act(async () => void (await doc().validate()));
    expect(queryBox()).toHaveAccessibleDescription(/200,?000/);
    await open(/^Site 1/);
    expect(queryBox()).toHaveAccessibleDescription(/200,?000/);
  });

  it('"Go to field" opens it before one that was only edited', async () => {
    const {goTo} = mountStrategy({values: values()});
    await open(/^Embase/);
    fireEvent.change(queryBox(), {target: {value: 'fine'}});
    await open(/^CINAHL/);
    fireEvent.change(queryBox(), {target: {value: LONG}});
    await open(/^PubMed/);
    goTo(DATABASE_QUERIES);
    await waitFor(() => expect(queryBox()).toHaveFocus());
    expect(tab(/^CINAHL/)).toHaveAttribute('aria-selected', 'true');
  });
});

describe('"Keep this text" and "Remove"', () => {
  const stored = {LILACS: entry('a', 'converted', 'f0')};
  const bothAre = (off: boolean) => {
    for (const name of ['Keep this text', 'Remove']) expect(button(name)).toHaveAttribute('aria-disabled', String(off));
  };

  it('are off while a save runs', async () => {
    const {doc} = mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    fireEvent.change(document.getElementById(fieldId(DATABASES)) as HTMLElement, {target: {value: 'ERIC'}});
    bothAre(false);
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    bothAre(true);
    await act(async () => void (await saving));
    bothAre(false);
  });

  it('are off while a clash waits', async () => {
    const {save, fake} = mountStrategy({values: values(stored)});
    await open(/^LILACS/);
    fireEvent.change(document.getElementById(fieldId(DATABASES)) as HTMLElement, {target: {value: 'ERIC'}});
    fake.externalWrite({[DATABASES]: ['Scopus']});
    expect(await save()).toBe('clash');
    bothAre(true);
  });

  it('with an empty PubMed text "Remove" is on, and there is no query to keep the text for', async () => {
    mountStrategy({values: values(stored, {search_strategy: ''})});
    await open(/^LILACS/);
    expect(button('Convert again')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Remove')).toHaveAttribute('aria-disabled', 'false');
    noButton('Keep this text');
    await userEvent.click(button('Remove'));
    await answer('Remove');
    expect(screen.queryByRole('tab', {name: /^LILACS/})).toBeNull();
  });
});

it('the error of a text that could not be read stays in the tab where it was pressed', async () => {
  mountStrategy({values: values({}, {search_strategy: '(asthma[tiab]'})});
  await open(/^Embase/);
  await userEvent.click(button('Convert from PubMed'));
  expect(screen.getByRole('alert')).toHaveTextContent(UNREAD);
  await open(/^Scopus/);
  expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  await open(/^PubMed/);
  expect(screen.getByRole('alert')).toBeEmptyDOMElement();
});

it('the label on screen is that of the box on screen', async () => {
  mountStrategy({values: values()});
  const label = screen.getByText('Search strategy', {selector: 'label'});
  expect(label).toHaveAttribute('for', pubmedBox().id);
  await open(/^Embase/);
  expect(label).toHaveAttribute('for', queryBox().id);
  await userEvent.click(label);
  expect(queryBox()).toHaveFocus();
});
