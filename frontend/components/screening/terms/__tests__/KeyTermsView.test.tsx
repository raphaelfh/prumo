/** The Key terms view on the real record screens; the server keeps the terms. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <p>The PDF says ward</p>}));

import {assignmentFor, fail} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {KeyTermsRead} from '@/services/keyTermsService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {keepTerms, marked, PROTOCOL, term} from '@/test/helpers/keyTerms';
import {backend, key, listRow, live, mount, ONE, reading, TWO} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  localStorage.clear();
});

const withText = (n: number): Partial<ScreeningAssignmentRead> => {
  const {article} = assignmentFor(listRow(n));
  return {article: {...article, abstract: 'Adults at home. The ward was quiet at night.'}};
};
const mine = (text: string, more: Partial<KeyTermsRead['terms'][number]> = {}) =>
  term(text, {id: `t-${text}`, origin: 'person', mine: true, ...more});

async function start(cfg = ONE) {
  const {state} = backend({1: withText(1), 2: withText(2)}, {inclusion: ['Adults', 'Home care']});
  mount({...cfg, exclusion_reasons: ['Animal study']}, 'title_abstract&read=1');
  await reading('Barros');
  await userEvent.click(screen.getByRole('button', {name: 'Criteria'}));
  await userEvent.click(await screen.findByRole('menuitemradio', {name: 'Key terms'}));
  return state;
}
async function open(read: KeyTermsRead = PROTOCOL, cfg = ONE) {
  const terms = keepTerms(read);
  const state = await start(cfg);
  await field();
  return {terms, state};
}

const view = () => screen.getByRole('complementary', {name: 'Key terms'});
const field = () => screen.findByRole('textbox', {name: 'Add a term'});
const groups = () =>
  within(view())
    .getAllByRole('heading', {level: 3})
    .map((heading) => heading.textContent!.replace(/\s+/g, ' ').trim());
const row = (word: string) =>
  within(view())
    .getAllByRole('listitem')
    .find((item) => item.querySelector('[data-key-term]')?.textContent === word)!;
const control = (name: string) => within(view()).getByRole('button', {name});
const heading = () => within(view()).getByRole('heading', {level: 2});

describe('the Key terms view', () => {
  it('has the field first, then the terms by criterion, those of none and those of a criterion that is gone', async () => {
    await open({
      ...PROTOCOL,
      terms: [
        mine('ward', {criterion_id: 'old', criterion_text: 'On a ward'}),
        mine('at night'),
        ...PROTOCOL.terms,
        term('elderly', {origin: 'person', criterion_id: 'c1', criterion_text: 'Adults', added_by: 'Ana'}),
        mine('quiet', {origin: 'ai', criterion_id: 'c1', criterion_text: 'Adults'}),
      ],
    });
    expect(groups()).toEqual([
      'Suggested by the AI, not in use',
      '1 Adults',
      '2 Home care',
      '3 Animal study',
      'Also underlined',
      'No longer in the protocol',
    ]);
    expect(row('Adults')).toHaveTextContent('from the protocol');
    expect(row('elderly')).toHaveTextContent("Ana's");
    expect(row('quiet')).toHaveTextContent('from the AI');
    expect(row('at night')).toHaveTextContent('yours');
    expect(row('ward')).toHaveTextContent('On a ward');
    expect(row('usual care')).toHaveTextContent('Comparator');
    heading().focus();
    await userEvent.tab();
    await userEvent.tab();
    expect(await field()).toHaveFocus();
  });

  it('says with two people when a word shows to the other, the same whether or not there is one', async () => {
    const own = /While two people decide, terms you add show only to you until you have both answered\./;
    await open({...PROTOCOL, own_until_answered: true}, TWO);
    expect(view()).toHaveTextContent(own);
  });

  it('says nothing of that while one person decides', async () => {
    await open();
    expect(view()).not.toHaveTextContent(/While two people decide/);
  });

  it('adds by keyboard to the criterion used last, at the address of the record, and keeps the focus', async () => {
    const {terms} = await open();
    await userEvent.type(await field(), ' ward,{Enter}');
    expect(await field()).toHaveFocus();
    expect(await field()).toHaveValue('');
    await waitFor(() => expect(row('ward')).toHaveTextContent('yours'));
    expect(terms.added).toEqual([{assignmentId: 'a1', body: {text: 'ward', criterion_id: 'c1'}}]);
    await waitFor(() => expect(view()).toHaveTextContent('Added to criterion 1.'));
    expect(live()).toHaveTextContent('Added to criterion 1.');
    expect(marked()).toContain('ward: pico-population');

    const choice = screen.getByRole('combobox', {name: 'For'});
    choice.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('option', {name: 'Outcome(s)'}));
    await userEvent.type(await field(), 'quiet{Enter}');
    await userEvent.type(await field(), 'night{Enter}');
    await waitFor(() => expect(terms.added).toHaveLength(3));
    expect(terms.added.slice(1).map(({body}) => body)).toEqual([
      {text: 'quiet', element: 'outcomes'},
      {text: 'night', element: 'outcomes'},
    ]);
  });

  it('refuses in words what is no key term, and one that the person has', async () => {
    const {terms} = await open({...PROTOCOL, terms: [mine('ward', {criterion_id: 'c1', criterion_text: 'Adults'})]});
    for (const none of ['x', '+/-']) {
      await userEvent.type(await field(), `${none}{Enter}`);
      expect(await field()).toHaveAccessibleDescription(
        'A key term has 1 to 8 words of letters or numbers, and 2 to 80 characters.',
      );
      expect(await field()).toBeInvalid();
      await userEvent.clear(await field());
    }
    expect(await field()).toBeValid();
    await userEvent.type(await field(), 'Ward{Enter}');
    expect(await field()).toHaveAccessibleDescription('Already a key term');
    expect(terms.added).toEqual([]);
  });

  it('type, Enter, Esc, Esc, then I stores one answer', async () => {
    const {terms, state} = await open();
    await userEvent.type(await field(), 'ward{Enter}');
    await userEvent.keyboard('{Escape}');
    expect(heading()).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', {name: 'Key terms'})).toBeNull();
    quiet();
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(terms.added).toHaveLength(1);
  });

  it('removes the own word for all and hides the others for the person, each with Undo in its place', async () => {
    const {terms} = await open({...PROTOCOL, terms: [mine('ward', {criterion_id: 'c1', criterion_text: 'Adults'}), ...PROTOCOL.terms]});
    control('Remove ward').focus();
    await userEvent.keyboard('{Enter}');
    expect(row('ward')).toHaveTextContent('Removed');
    expect(control('Undo, “ward”')).toHaveFocus();
    expect(live()).toHaveTextContent('“ward” removed.');
    expect(marked().join()).not.toContain('ward');
    await waitFor(() => expect(terms.changes).toEqual([{assignmentId: 'a1', body: {kind: 'removed', term_id: 't-ward'}}]));
    await userEvent.keyboard('{Enter}');
    expect(control('Remove ward')).toHaveFocus();

    control('Hide Adults for me').focus();
    await userEvent.keyboard('{Enter}');
    expect(row('Adults')).toHaveTextContent('Hidden for you');
    expect(control('Undo, “Adults”')).toHaveFocus();
    await waitFor(() => expect(terms.changes).toHaveLength(3));
    expect(terms.changes.slice(1).map(({body}) => body)).toEqual([
      {kind: 'restored', term_id: 't-ward'},
      {kind: 'hidden', text: 'Adults', criterion_id: 'c1'},
    ]);
  });

  it('brings a hidden word back on the next record, and the focus to its row', async () => {
    const {terms, state} = await open();
    await userEvent.click(control('Hide rats for me'));
    expect(groups()).not.toContain('Hidden for you');
    await userEvent.click(screen.getByRole('button', {name: /^Include/}));
    await reading('Costa');
    await waitFor(() => expect(groups()).toContain('Hidden for you'));
    expect(state.decisions).toHaveLength(1);
    await userEvent.click(control('Show again, “rats”'));
    await waitFor(() => expect(control('Hide rats for me')).toHaveFocus());
    expect(groups()).not.toContain('Hidden for you');
    expect(terms.changes[1]).toEqual({assignmentId: 'a2', body: {kind: 'shown', text: 'rats', criterion_id: 'c3'}});
  });

  it('puts a refused removal back and says so, with Retry', async () => {
    const {terms} = await open();
    terms.refusals.push(() => fail(500, 'NO'));
    await userEvent.click(control('Hide rats for me'));
    await waitFor(() => expect(view()).toHaveTextContent('“rats” was not removed.'));
    expect(control('Hide rats for me')).toBeInTheDocument();
    await userEvent.click(control('Retry, “rats”'));
    await waitFor(() => expect(terms.words()).not.toContain('rats'));
    expect(view()).toContainElement(document.activeElement as HTMLElement);
  });

  it('has the switch that H has', async () => {
    await open();
    await userEvent.click(within(view()).getByRole('switch', {name: 'Underline key terms'}));
    expect(marked()).toEqual([]);
  });

  it('shows a viewer the list without a way to change it', async () => {
    keepTerms({...PROTOCOL, can_add: false, hidden: [{text: 'mice', criterion_id: 'c3', criterion_text: 'Animal study', element: null}]});
    await start();
    await waitFor(() => expect(groups()).toContain('1 Adults'));
    expect(screen.queryByRole('textbox', {name: 'Add a term'})).toBeNull();
    expect(within(view()).queryByRole('button', {name: /^(Hide|Remove|Show again)/})).toBeNull();
  });

  it('says in the panel alone that the terms could not be read', async () => {
    const terms = keepTerms();
    terms.isDown = true;
    await start();
    expect(await within(view()).findByText('Key terms could not be read.')).toBeInTheDocument();
    expect(document.querySelector('main')).not.toHaveTextContent('Key terms could not be read.');
    terms.isDown = false;
    await userEvent.click(control('Retry'));
    await field();
    expect(view()).toContainElement(document.activeElement as HTMLElement);
  });

  it('says that there are none yet, and offers the field', async () => {
    await open({...PROTOCOL, terms: []});
    expect(view()).toHaveTextContent('No key terms yet.');
  });
});
