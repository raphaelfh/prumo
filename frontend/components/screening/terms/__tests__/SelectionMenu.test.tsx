/** Words selected in a record become a key term, on the real screens; the server keeps the terms. */
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {HttpResponse} from 'msw';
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
const touch = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => touch.value,
  useIsCoarsePointer: () => touch.value,
}));

import {assignmentFor, fail} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import type {KeyTermsRead} from '@/services/keyTermsService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {dragOver, keepTerms, lit, marked, PROTOCOL, rangeOf, selectionAt, setSelection, settle, term} from '@/test/helpers/keyTerms';
import {address, backend, button, CHANGEABLE, key, listRow, live, mount, ONE, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  touch.value = false;
  Object.assign(selectionAt, {top: 100, bottom: 120});
});

const CFG = {...ONE, exclusion_reasons: ['Animal study']};
const INCLUSION = ['Adults', 'Home care'];
const withText = (n: number, abstract: string): Partial<ScreeningAssignmentRead> => {
  const {article} = assignmentFor(listRow(n));
  return {article: {...article, abstract}};
};
const ABSTRACT = 'METHODS: Adults on a ward, one two three four five six seven.\n\nRESULTS: The ward was quiet at night.';

async function open(start: KeyTermsRead = PROTOCOL, records = 2, inclusion = INCLUSION) {
  const terms = keepTerms(start);
  const reads = Object.fromEntries(Array.from({length: records}, (_, at) => [at + 1, withText(at + 1, ABSTRACT)]));
  const {state} = backend(reads, {inclusion});
  mount(CFG, 'title_abstract&read=1');
  await reading('Barros');
  await waitFor(() => expect(marked().length).toBeGreaterThan(0));
  return {terms, state};
}
const menu = () => screen.queryByRole('menu', {name: 'Add as key term to'});
const items = () => within(menu()!).getAllByRole('menuitem').map((item) => item.textContent!.replace(/\s+/g, ' ').trim());
const item = (name: string | RegExp) => within(menu()!).getByRole('menuitem', {name});
const line = () => document.querySelector('[data-term-line]')?.textContent ?? null;
const waits = () => screen.queryByText('Answer keys wait while a menu or dialog is open. Esc closes it.');

describe('selected words', () => {
  it('open a menu of the criteria, the elements without one, and no criterion', async () => {
    await open();
    await dragOver('ward');
    expect(items()).toEqual(['1 Adults', '2 Home care', '3 Animal study', 'Outcome(s)', 'No criterion']);
    expect(menu()!.parentElement).toBe(document.body);
    // It takes no focus, so the words can be copied.
    expect(menu()).not.toContainElement(document.activeElement as HTMLElement);
    expect(getSelection()!.toString()).toBe('ward');
    expect(fireEvent.keyDown(document.body, {key: 'c', metaKey: true, ctrlKey: true})).toBe(true);
  });

  it('open it when the pointer is released, not before', async () => {
    await open();
    const range = rangeOf('ward');
    fireEvent.pointerDown(range.startContainer.parentElement!);
    setSelection(range);
    fireEvent(document, new Event('selectionchange'));
    await settle();
    expect(menu()).toBeNull();
    fireEvent.pointerUp(document.body);
    await settle();
    expect(menu()).not.toBeNull();
  });

  it('become a term by one click, marked at once, with one request to the address of the record', async () => {
    const {terms, state} = await open();
    let answer = () => {};
    terms.hold = new Promise<void>((resolve) => (answer = resolve));
    await dragOver('ward');
    await userEvent.dblClick(item('2 Home care'));
    expect(menu()).toBeNull();
    expect(getSelection()!.isCollapsed).toBe(true);
    // Before the server answers.
    expect(marked()).toEqual(['Adults: pico-population', 'ward: pico-index', 'ward: pico-index']);
    expect(line()).toBeNull();
    answer();
    await waitFor(() => expect(line()).toContain('Added to criterion 2.'));
    expect(live()).toHaveTextContent('Added to criterion 2.');
    expect(terms.added).toEqual([{assignmentId: 'a1', body: {text: 'ward', criterion_id: 'c2'}}]);
    expect(state.decisions).toEqual([]);
  });

  it('become a term by a digit, which does not light the criterion of the page', async () => {
    const {terms} = await open();
    await dragOver('ward');
    key('9');
    expect(menu()).not.toBeNull();
    key('3');
    await waitFor(() => expect(line()).toContain('Added to criterion 3.'));
    expect(terms.added).toEqual([{assignmentId: 'a1', body: {text: 'ward', criterion_id: 'c3'}}]);
    expect(lit()).toEqual([]);
  });

  it.each([
    ['Outcome(s)', {text: 'ward', element: 'outcomes'}, 'ward: pico-outcomes', 'Added to Outcome(s).'],
    ['No criterion', {text: 'ward'}, 'ward: muted-foreground', 'Added as a key term.'],
  ])('%s is stored as such', async (name, body, mark, said) => {
    const {terms} = await open();
    await dragOver('ward');
    await userEvent.click(item(name));
    await waitFor(() => expect(line()).toContain(said));
    expect(terms.added).toEqual([{assignmentId: 'a1', body}]);
    expect(marked()).toContain(mark);
  });

  it('keep the answer keys waiting while the menu is open, and the bar says so', async () => {
    const {state} = await open();
    expect(waits()).toBeNull();
    await dragOver('ward');
    await waitFor(() => expect(waits()).not.toBeNull());
    key('i');
    await settle();
    expect(state.decisions).toEqual([]);
    key('Escape');
    expect(menu()).toBeNull();
    expect(address()).toContain('read=1');
    await waitFor(() => expect(waits()).toBeNull());
    quiet();
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
  });

  it('close with a click elsewhere, which adds nothing', async () => {
    const {terms} = await open();
    await dragOver('ward');
    fireEvent.pointerDown(document.body);
    getSelection()!.removeAllRanges();
    fireEvent.pointerUp(document.body);
    await settle();
    expect(menu()).toBeNull();
    expect(terms.added).toEqual([]);
  });

  it('are picked with the arrows too, and the focus goes back', async () => {
    const {terms} = await open();
    const before = document.activeElement;
    await dragOver('ward');
    key('ArrowDown');
    expect(item('1 Adults')).toHaveFocus();
    key('ArrowUp');
    expect(item('No criterion')).toHaveFocus();
    key('Home');
    key('ArrowDown');
    expect(item('2 Home care')).toHaveFocus();
    key('End');
    expect(item('No criterion')).toHaveFocus();
    key('Escape');
    expect(before).toHaveFocus();
    await dragOver('quiet');
    key('ArrowDown');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(terms.added).toEqual([{assignmentId: 'a1', body: {text: 'quiet', criterion_id: 'c1'}}]));
    expect(before).toHaveFocus();
  });

  it('take no digit with a modifier, none of a held key, and none that is typed', async () => {
    const {terms, state} = await open();
    await dragOver('ward');
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'repeat']) {
      fireEvent.keyDown(document.body, {key: '1', [modifier]: true});
    }
    const field = document.body.appendChild(document.createElement('input'));
    fireEvent.keyDown(field, {key: '1'});
    field.remove();
    await settle();
    expect(menu()).not.toBeNull();
    expect(terms.added).toEqual([]);
    expect(lit()).toEqual([]);
    expect(state.decisions).toEqual([]);
  });

  it('with single keys off, are picked by click only', async () => {
    const {terms} = await open();
    setSingleKeys(false);
    await dragOver('ward');
    key('1');
    await settle();
    expect(terms.added).toEqual([]);
    setSingleKeys(true);
  });

  it.each([
    ['of two paragraphs', 'seven', 'The ward'],
    ['more than 8', 'Adults', 'four five'],
  ])('%s give one sentence in the place of the list', async (_name, from, to) => {
    const {terms} = await open();
    await dragOver(from, to);
    expect(items()).toEqual(['Select up to 8 words from one paragraph.']);
    await userEvent.click(item(/Select up to/));
    key('1');
    await settle();
    expect(terms.added).toEqual([]);
  });

  it('give nothing when they are not of title or abstract', async () => {
    await open();
    await dragOver('RESULTS');
    expect(menu()).toBeNull();
  });

  it('are not added twice: the person has the word there already', async () => {
    const own = term('Wards', {id: 't0', origin: 'person', mine: true, criterion_id: 'c2', criterion_text: 'Home care'});
    const {terms} = await open({...PROTOCOL, terms: [...PROTOCOL.terms, own, term('ward', {criterion_id: 'c1'})]});
    await dragOver('ward');
    // A term of the protocol or of a colleague is not told, and "wards" is another word than "ward".
    expect(items()[0]).toBe('1 Adults');
    expect(items()[1]).toBe('2 Home care');
    key('2');
    await waitFor(() => expect(terms.added).toHaveLength(1));
    await waitFor(() => expect(line()).not.toBeNull());
    await dragOver('ward');
    expect(item(/Home care/)).toHaveTextContent('Already a key term');
    expect(item(/Home care/)).toHaveAttribute('aria-disabled', 'true');
    key('2');
    await userEvent.click(item(/Home care/));
    expect(menu()).not.toBeNull();
    expect(terms.added).toHaveLength(1);
  });

  it('open no menu for a viewer', async () => {
    await open({...PROTOCOL, can_add: false});
    await dragOver('ward');
    expect(menu()).toBeNull();
    expect(screen.queryByText('Select words to add a key term.')).toBeNull();
  });
});

describe('after a term was added', () => {
  const add = async () => {
    const opened = await open();
    await dragOver('ward');
    key('2');
    await waitFor(() => expect(line()).toContain('Added to criterion 2.'));
    return opened;
  };
  const undo = () => within(document.querySelector<HTMLElement>('[data-term-line]')!).getByRole('button', {name: /^Undo/});

  it('Undo removes it and takes back no answer; U still does', async () => {
    const {terms, state} = await open();
    quiet();
    key('i');
    await reading('Costa');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    await dragOver('ward');
    key('2');
    await waitFor(() => expect(line()).toContain('Added to criterion 2.'));
    await userEvent.click(undo());
    expect(marked()).toEqual(['Adults: pico-population']);
    await waitFor(() => expect(terms.changes).toEqual([{assignmentId: 'a2', body: {kind: 'removed', term_id: 't1'}}]));
    expect(line()).toBeNull();
    expect(state.undone).toEqual([]);
    key('u');
    await waitFor(() => expect(state.undone).toHaveLength(1));
  });

  it('says when it could not be removed, and Retry removes it', async () => {
    const {terms} = await add();
    terms.refusals.push(() => fail(500, 'NO'));
    await userEvent.click(undo());
    await waitFor(() => expect(line()).toContain('“ward” was not removed.'));
    expect(marked()).toContain('ward: pico-index');
    await userEvent.click(button('Retry, “ward”'));
    await waitFor(() => expect(terms.changes).toHaveLength(2));
    await waitFor(() => expect(marked()).not.toContain('ward: pico-index'));
  });

  it('the line goes with the next record, the term stays', async () => {
    await add();
    quiet();
    key('j');
    await reading('Costa');
    expect(line()).toBeNull();
    await waitFor(() => expect(marked()).toContain('ward: pico-index'));
  });
});

describe('a term that is refused', () => {
  it('is unmarked and said once, and Retry brings it back', async () => {
    const {terms} = await open();
    terms.refusals.push(() => HttpResponse.error() as never);
    await dragOver('ward');
    key('2');
    expect(marked()).toContain('ward: pico-index');
    await waitFor(() => expect(line()).toContain('“ward” was not added.'));
    expect(marked()).toEqual(['Adults: pico-population']);
    expect(live()).toHaveTextContent('“ward” was not added.');
    await userEvent.click(button('Retry, “ward”'));
    expect(marked()).toContain('ward: pico-index');
    await waitFor(() => expect(line()).toContain('Added to criterion 2.'));
    expect(terms.added).toHaveLength(2);
  });

  it('for a criterion that left the protocol asks again, without Retry, after both are read again', async () => {
    const {terms} = await open();
    terms.refusals.push(() => fail(409, 'CRITERION_CHANGED'));
    const before = terms.asked.length;
    await dragOver('ward');
    key('2');
    await waitFor(() => expect(line()).toBe('The criteria changed. Pick again.'));
    expect(screen.queryByRole('button', {name: /^Retry/})).toBeNull();
    await waitFor(() => expect(terms.asked.length).toBeGreaterThan(before));
  });

  it('is said on the record that is open by then, and Retry goes to its own', async () => {
    const {terms} = await open();
    let answer = () => {};
    terms.hold = new Promise<void>((resolve) => (answer = resolve));
    terms.refusals.push(() => fail(500, 'NO'));
    await dragOver('ward');
    key('2');
    quiet();
    key('j');
    await reading('Costa');
    answer();
    await waitFor(() => expect(line()).toContain('“ward” was not added.'));
    terms.hold = null;
    await userEvent.click(button('Retry, “ward”'));
    await waitFor(() => expect(terms.added.map(({assignmentId}) => assignmentId)).toEqual(['a1', 'a1']));
  });

  it('stored after the record changed, says nothing beside the next one', async () => {
    const {terms} = await open();
    let answer = () => {};
    terms.hold = new Promise<void>((resolve) => (answer = resolve));
    await dragOver('ward');
    key('2');
    quiet();
    key('j');
    await reading('Costa');
    expect(marked()).toContain('ward: pico-index');
    answer();
    await waitFor(() => expect(terms.words()).toContain('ward'));
    await settle();
    expect(line()).toBeNull();
    expect(marked()).toContain('ward: pico-index');
  });
});

describe('by touch', () => {
  const long = Array.from({length: 10}, (_, n) => `A criterion of many words, number ${n + 1}, that takes more than one line of a phone`);

  it('the menu stands above the bar and follows the handles, with nothing pressed', async () => {
    touch.value = true;
    const criteria = long.map((text, at) => ({id: `x${at}`, side: 'include' as const, text, element: null}));
    const start = {...PROTOCOL, criteria: [...criteria, PROTOCOL.criteria[2]], terms: [term('Adults')]};
    const {terms} = await open(start, 2, long);
    setSelection(rangeOf('ward'));
    fireEvent(document, new Event('selectionchange'));
    await settle();
    expect(items()).toHaveLength(13);
    expect(menu()!.className).toContain('max-h-[40dvh]');
    expect(item(/number 1,/).className).toContain('min-h-11');
    setSelection(rangeOf('a ward'));
    fireEvent(document, new Event('selectionchange'));
    await settle();
    await userEvent.click(item(/number 10,/));
    await waitFor(() => expect(terms.added).toEqual([{assignmentId: 'a1', body: {text: 'a ward', criterion_id: 'x9'}}]));
    expect(line()).toContain('Added to criterion 10.');
  });

  it('waits for the finger to leave the text', async () => {
    touch.value = true;
    await open();
    const range = rangeOf('ward');
    fireEvent.pointerDown(range.startContainer.parentElement!);
    setSelection(range);
    fireEvent(document, new Event('selectionchange'));
    await settle();
    expect(menu()).toBeNull();
    fireEvent.pointerCancel(document.body);
    await settle();
    expect(menu()).not.toBeNull();
  });

  it('scrolls words that it would cover into view, and gives the room back', async () => {
    touch.value = true;
    await open();
    const pane = screen.getByRole('heading', {name: 'Barros title'}).closest<HTMLElement>('.overflow-y-auto')!;
    pane.style.overflowY = 'auto';
    Object.assign(selectionAt, {top: 700, bottom: 720});
    setSelection(rangeOf('ward'));
    fireEvent(document, new Event('selectionchange'));
    await settle();
    // jsdom has the menu at 0: the words end 720 px under its top.
    expect(pane.scrollTop).toBeGreaterThanOrEqual(720);
    fireEvent.pointerDown(document.body);
    expect(menu()).toBeNull();
    expect(pane.style.paddingBottom).toBe('');
  });
});

describe('at full text', () => {
  const openText = async () => {
    const terms = keepTerms({...PROTOCOL, criteria: [PROTOCOL.criteria[0], PROTOCOL.criteria[2]]});
    const {state} = backend({}, {texts: {1: withText(1, 'Adults on a ward.')}});
    mount(CFG, 'full_text&read=1');
    const heading = await reading('Barros');
    await screen.findAllByText(/Found here:/);
    return {terms, state, heading};
  };

  it('words of the title over the PDF become a term, and its height stays', async () => {
    const {terms, heading} = await openText();
    await screen.findByText('The PDF says ward');
    expect(heading.className).toContain('truncate');
    await dragOver('title', 'title', heading);
    expect(heading.className).toContain('truncate');
    key('2');
    await waitFor(() => expect(terms.added).toEqual([{assignmentId: 'f1', body: {text: 'title', criterion_id: 'c3'}}]));
    // A click still opens it.
    fireEvent.click(heading);
    expect(heading.className).not.toContain('truncate');
  });

  it('words of the PDF give nothing', async () => {
    await openText();
    await dragOver('says ward', 'says ward', await screen.findByText('The PDF says ward'));
    expect(menu()).toBeNull();
  });

  it('there is no menu while the reason is asked', async () => {
    const {heading} = await openText();
    key('e');
    await screen.findByRole('heading', {name: 'Which criterion rules it out?'});
    await dragOver('title', 'title', heading);
    expect(menu()).toBeNull();
  });
});

describe('the hint under the abstract', () => {
  const hint = () => screen.queryByText('Select words to add a key term.');

  it('goes at the third record', async () => {
    await open(PROTOCOL, 3);
    await waitFor(() => expect(hint()).not.toBeNull());
    quiet();
    key('j');
    await reading('Costa');
    await waitFor(() => expect(hint()).not.toBeNull());
    key('j');
    await reading('Dias');
    await waitFor(() => expect(marked().length).toBeGreaterThan(0));
    expect(hint()).toBeNull();
    quiet();
    key('k');
    await reading('Costa');
    await waitFor(() => expect(hint()).not.toBeNull());
  });

  it('goes with the first use', async () => {
    await open();
    await waitFor(() => expect(hint()).not.toBeNull());
    await dragOver('ward');
    key('2');
    await waitFor(() => expect(hint()).toBeNull());
    quiet();
    key('j');
    await reading('Costa');
    await waitFor(() => expect(marked().length).toBeGreaterThan(1));
    expect(hint()).toBeNull();
  });
});

describe('a record that is opened by its address', () => {
  it('takes terms too', async () => {
    const terms = keepTerms();
    backend({1: {...CHANGEABLE, ...withText(1, ABSTRACT)}}, {inclusion: INCLUSION});
    mount(CFG, 'title_abstract&article=art1');
    await reading('Barros');
    await waitFor(() => expect(marked().length).toBeGreaterThan(0));
    await dragOver('ward');
    key('1');
    await waitFor(() => expect(terms.added).toHaveLength(1));
  });
});
