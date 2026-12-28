/** A criterion pressed on the page of a record: its words lit, the first in sight, and the answer said. */
import {fireEvent, screen, waitFor} from '@testing-library/react';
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
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <p>The PDF</p>}));
const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {KeyTermsRead} from '@/services/keyTermsService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {lit, marked, PROTOCOL, serveTerms, term} from '@/test/helpers/keyTerms';
import {backend, button, client, key, live, mount, ONE, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {assignmentFor} from '@/components/screening/__tests__/screening.fixtures';
import {listRow} from '@/test/helpers/openedRecord';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  cover.value = false;
});

const CFG = {...ONE, exclusion_reasons: ['Animal study']};
const INCLUSION = ['Adults', 'Home care'];
const withText = (n: number, abstract: string): Partial<ScreeningAssignmentRead> => {
  const {article} = assignmentFor(listRow(n));
  return {article: {...article, abstract}};
};
const FIRST = withText(1, 'Adults at home. Adults and rats.');

/** The first record of the queue is on screen, and its terms are read. */
async function open(terms: KeyTermsRead = PROTOCOL, inclusion = INCLUSION) {
  const {asked} = serveTerms(terms);
  const {state} = backend({1: FIRST, 2: withText(2, 'Adults.')}, {inclusion});
  mount(CFG, 'title_abstract&read=1');
  await reading('Barros');
  await waitFor(() => expect(marked().length).toBeGreaterThan(0));
  return {asked, state};
}
const line = () => document.querySelector('[data-term-line]')?.textContent ?? null;
const pressed = () => screen.queryAllByRole('button', {pressed: true}).map((one) => one.textContent!.trim()).filter(Boolean);

describe('a digit at title and abstract', () => {
  it('lights the words, says how many, goes to the first, and again turns the light off', async () => {
    const scrolled: Element[] = [];
    const into = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    await open();
    key('1');
    expect(lit()).toEqual(['Adults', 'Adults']);
    expect(pressed()).toEqual(['1 Adults']);
    expect(screen.getByText('2 places')).toBeInTheDocument();
    expect(live()).toHaveTextContent('Criterion 1: 2 places.');
    expect(scrolled.at(-1)).toBe(document.querySelector('[data-key-term="lit"]'));
    // Forced colours drop the tint, the only sign of a lit word.
    expect(document.querySelector('[data-key-term="lit"]')).toHaveClass('forced-colors:bg-[Highlight]');
    // The panel says it: nothing covers the text.
    expect(line()).toBeNull();

    key('3');
    expect(lit()).toEqual(['rats']);
    expect(live()).toHaveTextContent('Criterion 3: 1 place.');
    key('3');
    expect(lit()).toEqual([]);
    expect(pressed()).toEqual([]);
    into.mockRestore();
  });

  it('a click on the criterion does the same, and one without words says so', async () => {
    await open();
    await userEvent.click(button('2 Home care'));
    expect(lit()).toEqual([]);
    expect(screen.getByText('None found as written')).toBeInTheDocument();
    expect(live()).toHaveTextContent('Criterion 2: none of its key terms found as written.');
  });

  it('shows the words of the criterion also with the lines hidden, and Criteria keeps its lists', async () => {
    await open();
    key('h');
    expect(marked()).toEqual([]);
    expect(screen.getAllByText(/Found here:/)).toHaveLength(2);
    key('3');
    expect(marked()).toEqual(['rats: muted-foreground dashed']);
  });

  it('answers nothing: the next I does, and the light is gone on the next record', async () => {
    const {state} = await open();
    key('1');
    key('1');
    key('1');
    key('i');
    await reading('Costa');
    expect(state.decisions).toMatchObject([{id: 'a1', decision: 'include'}]);
    await waitFor(() => expect(marked()).toHaveLength(1));
    expect(lit()).toEqual([]);
    expect(pressed()).toEqual([]);
  });

  it('two criteria that differ in case light the same words', async () => {
    const criteria = [...PROTOCOL.criteria, {id: 'c1', side: 'include' as const, text: 'adults', element: null}];
    await open({...PROTOCOL, criteria}, [...INCLUSION, 'adults']);
    key('3');
    expect(lit()).toEqual(['Adults', 'Adults']);
    expect(pressed()).toEqual(['3 adults']);
  });

  it('says that the terms were not read, and not that there are none', async () => {
    const {asked} = serveTerms(() => null);
    backend({1: FIRST}, {inclusion: INCLUSION});
    mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    key('1');
    expect(screen.getAllByText('Key terms could not be read.')).toHaveLength(2);
    expect(screen.queryByText(/None found/)).toBeNull();
  });
});

describe('with Criteria closed, or on a phone', () => {
  const closed = async (narrow: boolean) => {
    cover.value = narrow;
    const opened = await open();
    if (!narrow) fireEvent.keyDown(document.body, {key: 'b', code: 'KeyB', ctrlKey: true, metaKey: true, shiftKey: true});
    return opened;
  };

  it.each([
    ['the panel closed', false],
    ['a phone', true],
  ])('%s: one line above the bar says it', async (_name, narrow) => {
    await closed(narrow);
    key('1');
    expect(line()).toBe('Criterion 1: 2 places.');
    key('2');
    expect(line()).toBe('Criterion 2: none of its key terms found as written.');
    key('2');
    expect(line()).toBeNull();
  });

  it('goes with a click elsewhere, a scroll or the next record, not with Tab', async () => {
    await closed(false);
    const pane = screen.getByRole('heading', {name: 'Barros title'}).closest<HTMLElement>('.overflow-y-auto')!;
    key('1');
    // The page itself went to the first word.
    fireEvent.scroll(pane);
    await userEvent.tab();
    expect(line()).toBe('Criterion 1: 2 places.');
    pane.scrollTop = 40;
    fireEvent.scroll(pane);
    expect(line()).toBeNull();
    expect(lit()).toHaveLength(2);

    key('3');
    expect(line()).toBe('Criterion 3: 1 place.');
    fireEvent.pointerDown(document.body);
    expect(line()).toBeNull();

    key('1');
    quiet();
    key('j');
    await reading('Costa');
    expect(line()).toBeNull();
  });
});

describe('a protocol saved between the two reads', () => {
  it('shows no row the terms of another one, and reads both once more', async () => {
    const older: KeyTermsRead = {
      ...PROTOCOL,
      criteria: PROTOCOL.criteria.filter(({id}) => id !== 'c2'),
      terms: [term('Adults', {criterion_id: 'c1'}), term('at home', {criterion_id: 'c3'})],
    };
    let read = older;
    const {asked} = serveTerms(() => read);
    const lists = {count: 0};
    backend({1: FIRST}, {inclusion: INCLUSION, onList: () => (lists.count += 1)});
    mount(CFG, 'title_abstract&article=art1');
    await reading('Barros');
    await waitFor(() => expect(asked).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // Still another protocol: not asked for a third time.
    expect(asked).toHaveLength(2);
    expect(lists.count).toBe(2);
    const rows = screen.getAllByRole('listitem').map((item) => item.textContent!.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual(['1 Adults Found here: Adults', '2 Home care', '3 Animal study Found here: at home']);
    read = PROTOCOL;
  });
});

describe('at full text', () => {
  it('a digit does nothing while reading, and answers in the question', async () => {
    serveTerms({...PROTOCOL, criteria: [PROTOCOL.criteria[0], PROTOCOL.criteria[2]]});
    const {state} = backend({}, {texts: {1: FIRST}});
    mount(CFG, 'full_text&read=1');
    await reading('Barros');
    await screen.findAllByText(/Found here:/);
    key('2');
    expect(lit()).toEqual([]);
    expect(line()).toBeNull();
    expect(state.decisions).toEqual([]);
    key('e');
    await screen.findByRole('heading', {name: 'Which criterion rules it out?'});
    expect(screen.queryByText(/Found here:/)).toBeNull();
    key('2');
    await waitFor(() => expect(state.decisions).toMatchObject([{decision: 'exclude', exclusion_reason: 'Animal study'}]));
  });
});
