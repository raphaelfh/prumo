/** One person, AI first: records come by match, and what the AI found stands beside the text before the answer. */
import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

import {assignmentFor, config} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {backend, button, CHANGEABLE, key, listRow, mount, ONE, pause, reading, TWO} from '@/test/helpers/openedRecord';
import {FOUND, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

const ai = (shows: 'before' | 'after') =>
  ({ai: {title_abstract: {match: true, shows}}, exclusion_reasons: ['Animal study']}) as Partial<ScreeningConfigRead>;
const FIRST = config({...ONE, ...ai('before')});
const AFTER = config({...ONE, ...ai('after')});
const CRITERIA = {inclusion: ['Adults', 'Randomised trial']};
const WAITS = {status: 'awaiting_me'} as const;
const QUEUE = 'title_abstract&read=1';
const SUGGESTS: ScreeningAiFindingsRead = {...FOUND, match: 18, side: 'exclude'};
const NOT_READ: ScreeningAiFindingsRead = {
  ...FOUND, state: 'not_read', match: null, place: null, sentence: null, model: null, read_at: null, findings: [], side: null,
};
const withText = (n: number, read: Partial<ScreeningAssignmentRead>) => ({
  ...read,
  article: {...assignmentFor(listRow(n)).article, abstract: 'Adults walked every day.'},
});

function serveFirst(reads: Record<number, Partial<ScreeningAssignmentRead>> = {1: WAITS, 2: WAITS, 3: WAITS}) {
  const served = backend(
    Object.fromEntries(Object.entries(reads).map(([n, read]) => [n, withText(Number(n), read)])),
    CRITERIA,
  );
  const held = serveAi();
  held.order = {line: 45, above: ['a2'], below: ['a1'], not_scored: ['a3']};
  held.findings.a2 = SUGGESTS;
  held.findings.a1 = SUGGESTS;
  held.findings.a3 = NOT_READ;
  return {...served, ai: held};
}
const group = () => within(screen.getByRole('group', {name: 'Your answer'}));

beforeEach(() => {
  localStorage.clear();
  cover.value = false;
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
  act(() => setSingleKeys(true));
});

describe('the reading screen', () => {
  it('opens the first record by match, and none before the order is there', async () => {
    const {ai: held} = serveFirst();
    let release = () => {};
    held.holdOrder = new Promise<void>((done) => {
      release = done;
    });
    mount(FIRST, QUEUE);
    await waitFor(() => expect(held.asked).toContain('order'));
    await pause(80);
    expect(screen.queryByRole('heading', {name: /title$/})).toBeNull();
    expect(held.askedFindings).toEqual([]);
    release();
    await reading('Costa');
    await waitFor(() => expect(held.askedFindings).toEqual(['a2']));
  });

  it('findings, match, suggestion and folded sentence stand in this order', async () => {
    serveFirst();
    mount(FIRST, QUEUE);
    await reading('Costa');
    const suggestion = await screen.findByText('AI suggests: Exclude');
    const parts = [
      screen.getByRole('button', {name: 'Adults walked'}),
      screen.getByText('18'),
      suggestion,
      screen.getByText("AI's own words"),
      screen.getByText('About one person, AI first'),
    ];
    parts.slice(1).forEach((part, at) => {
      expect(parts[at].compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    expect(screen.getByText('It is about adults.')).not.toBeVisible();
    // The guidance is one press away.
    await userEvent.click(parts[4]);
    expect(screen.getByText(/This counts as one person, not two\./)).toBeVisible();
  });

  it('says that the AI is unsure, and suggests nothing without a match', async () => {
    const {ai: held} = serveFirst();
    held.findings.a2 = {...SUGGESTS, side: 'unsure'};
    held.findings.a1 = {...SUGGESTS, match: null, findings: []};
    mount(FIRST, QUEUE);
    await reading('Costa');
    expect(await screen.findByText('AI is unsure')).toBeVisible();
    key('e');
    await reading('Barros');
    await waitFor(() => expect(held.askedFindings).toEqual(['a2', 'a1']));
    await screen.findByText("AI's own words");
    expect(screen.queryByText(/AI suggests|AI is unsure/)).toBeNull();
  });

  it('no answer is chosen, focused or coloured by the suggestion', async () => {
    const {ai: held} = serveFirst();
    let release = () => {};
    held.hold = new Promise<void>((done) => {
      release = done;
    });
    mount(FIRST, QUEUE);
    await reading('Costa');
    const buttons = () =>
      group()
        .getAllByRole('button')
        .map((one) => one.outerHTML);
    const before = buttons();
    release();
    const suggestion = await screen.findByText('AI suggests: Exclude');
    expect(buttons()).toEqual(before);
    expect(group().getAllByRole('button').map((one) => one.getAttribute('aria-pressed'))).not.toContain('true');
    expect(screen.getByRole('heading', {name: 'Costa title'})).toHaveFocus();
    // The words are of the AI, in the colour of text, and no control.
    expect(suggestion.closest('button, a')).toBeNull();
    expect(suggestion.outerHTML).not.toMatch(/success|destructive|warning|red|green|amber|primary/);
  });

  it('Enter, R and a held key answer nothing', async () => {
    const {ai: held, state} = serveFirst();
    mount(FIRST, QUEUE);
    await reading('Costa');
    await screen.findByText('AI suggests: Exclude');
    expect(screen.queryByRole('button', {name: 'Show now'})).toBeNull();
    key('Enter');
    key('r');
    fireEvent.keyDown(document.activeElement!, {key: 'e', repeat: true});
    await pause(50);
    expect(state.decisions).toEqual([]);
    expect(screen.getByRole('heading', {name: 'Costa title'})).toBeVisible();
    expect(held.askedFindings).toEqual(['a2']);
    fireEvent.keyDown(document.activeElement!, {key: '?', shiftKey: true});
    expect(await screen.findByText('Show or hide the lines under key terms')).toBeVisible();
    expect(screen.queryByText('Show the AI match before you answer')).toBeNull();
  });

  it('an answer can be given before the findings load', async () => {
    const {ai: held, state} = serveFirst();
    let release = () => {};
    held.hold = new Promise<void>((done) => {
      release = done;
    });
    mount(FIRST, QUEUE);
    await reading('Costa');
    expect(await screen.findByText('Loading the AI match…')).toBeVisible();
    key('i');
    await waitFor(() => expect(state.decisions).toEqual([{id: 'a2', decision: 'include'}]));
    await reading('Barros');
    release();
  });

  it('a record not read says so and can be answered', async () => {
    const {state} = serveFirst({3: WAITS});
    mount(FIRST, QUEUE);
    await reading('Dias');
    expect(await screen.findByText('The AI has not read this record. You can answer now.')).toBeVisible();
    key('e');
    await waitFor(() => expect(state.decisions).toEqual([{id: 'a3', decision: 'exclude'}]));
  });

  it('with Criteria closed nothing is asked for, and the next record keeps it closed', async () => {
    const {ai: held} = serveFirst();
    mount(FIRST, QUEUE);
    await reading('Costa');
    await waitFor(() => expect(held.askedFindings).toEqual(['a2']));
    await userEvent.click(screen.getByRole('button', {name: /right panel|side panel/i}));
    key('e');
    await reading('Barros');
    await pause(50);
    expect(held.askedFindings).toEqual(['a2']);
  });

  it('on a phone the findings stand below the text', async () => {
    cover.value = true;
    const {ai: held} = serveFirst();
    mount(FIRST, QUEUE);
    const title = await reading('Costa');
    const suggestion = await screen.findByText('AI suggests: Exclude');
    const article = title.closest('article')!;
    expect(article).toContainElement(suggestion);
    const text = within(article).getByText((_, element) => element?.textContent === 'Adults walked every day.' && element.children.length === 0 || element?.tagName === 'P' && element.textContent === 'Adults walked every day.');
    expect(text.compareDocumentPosition(suggestion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title).toHaveFocus();
    expect(group().getAllByRole('button')).toHaveLength(3);
    // The button in the bar goes to them, once each.
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', {name: 'Criteria'}));
    expect(screen.getByRole('heading', {name: 'Criteria'})).toHaveFocus();
    expect(screen.getAllByText('AI suggests: Exclude')).toHaveLength(1);
    expect(held.askedFindings).toEqual(['a2']);
  });

  it('on a phone the toggle of the panel, the button in the bar and the menu of the panel lead to Criteria on the page', async () => {
    cover.value = true;
    serveFirst();
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    mount(FIRST, QUEUE);
    const title = await reading('Costa');
    await screen.findByText('AI suggests: Exclude');
    const heading = () => screen.getByRole('heading', {name: 'Criteria'});
    const toggle = () => screen.getByRole('button', {name: 'Toggle side panel'});
    const goes = (press: () => void) => {
      act(() => title.focus());
      scrolled.mockClear();
      press();
      expect(heading()).toHaveFocus();
      // To the top: at the bottom edge only its name would show.
      expect(scrolled).toHaveBeenCalledWith({block: 'start'});
      expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    };
    goes(() => fireEvent.click(toggle()));
    goes(() => fireEvent.click(toggle()));
    goes(() => fireEvent.click(within(screen.getByRole('main')).getByRole('button', {name: 'Criteria'})));
    // Another view still opens over the page, and the toggle closes it.
    const openKeys = async () => {
      fireEvent.keyDown(document.activeElement!, {key: '?', shiftKey: true});
      expect(await screen.findByText('Show or hide the lines under key terms')).toBeVisible();
      expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    };
    await openKeys();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    act(() => title.focus());
    await openKeys();
    await userEvent.click(screen.getByRole('button', {name: 'Keys'}));
    await userEvent.click(await screen.findByRole('menuitemradio', {name: 'Criteria'}));
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    scrolled.mockRestore();
  });

  it('a window made narrow with Criteria open has it under the text, and the toggle is not pressed', async () => {
    serveFirst();
    const {choose} = mount(FIRST, QUEUE);
    await reading('Costa');
    await screen.findByText('AI suggests: Exclude');
    const toggle = () => screen.getByRole('button', {name: /right panel|side panel/i});
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    cover.value = true;
    choose({...FIRST});
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByText('AI suggests: Exclude')).toHaveLength(1);
  });

  it('an order that fails says so over the text, and Retry reads it again', async () => {
    const {ai: held} = serveFirst();
    held.order = null;
    mount(FIRST, QUEUE);
    await reading('Barros');
    expect(screen.getByText('Could not load the order by AI match. Records come in the usual order.')).toBeVisible();
    held.order = {line: 45, above: ['a3'], below: ['a1', 'a2'], not_scored: []};
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(screen.queryByText(/^Could not load the order/)).toBeNull());
    // The open record stays.
    expect(screen.getByRole('heading', {name: 'Barros title'})).toHaveFocus();
    key('e');
    await reading('Dias');
  });
});

describe('after a change to the choice', () => {
  it('side, match and order are gone at once', async () => {
    serveFirst();
    const {choose} = mount(FIRST, QUEUE);
    await reading('Costa');
    await screen.findByText('AI suggests: Exclude');
    choose(AFTER);
    expect(screen.queryByText('AI suggests: Exclude')).toBeNull();
    expect(screen.queryByText('18')).toBeNull();
    expect(screen.getByRole('button', {name: 'Show now'})).toBeVisible();
    expect(screen.getByRole('heading', {name: 'Costa title'})).toBeVisible();
    // The usual order, from its start.
    key('e');
    await reading('Barros');
  });

  it('two people see nothing of it', async () => {
    const {ai: held} = serveFirst();
    const {choose} = mount(FIRST, QUEUE);
    await reading('Costa');
    await screen.findByText('AI suggests: Exclude');
    choose(config({...TWO, ...ai('after')}));
    expect(screen.queryByText(/AI suggests|^18$/)).toBeNull();
    key('e');
    await screen.findByText('The AI match shows when both of you have answered.');
    await pause(50);
    expect(held.askedFindings).toEqual(['a2']);
  });
});

describe('All records', () => {
  const rows = () =>
    [...document.querySelectorAll('[data-record-row], [data-row-group]')].map((one) =>
      one.hasAttribute('data-row-group') ? one.textContent : one.querySelector('[data-row-open]')!.textContent,
    );

  it('by match has Above the line, Below the line and Not scored with their counts, and one scored group while there is no line', async () => {
    const {ai: held} = serveFirst({1: CHANGEABLE, 2: WAITS, 3: WAITS});
    held.results.a1 = {state: 'shown', match: 18, above_line: false};
    const {unmount} = mount(FIRST, 'all_records');
    await screen.findByText('Barros title');
    // The usual order asks for nothing by match.
    await pause(200);
    expect(held.asked).not.toContain('order');
    expect(rows()).toEqual(['Barros title', 'Costa title', 'Dias title']);
    await userEvent.click(button('Sort by AI match'));
    await waitFor(() =>
      expect(rows()).toEqual(['Above the line, 1', 'Costa title', 'Below the line, 1', 'Barros title', 'Not scored, 1', 'Dias title']),
    );
    expect(button('Sort by AI match')).toHaveAttribute('aria-pressed', 'true');
    // Beside an unanswered record stands no match.
    expect(screen.getByText('Costa title').closest('[data-record-row]')).not.toHaveTextContent(/match|\d\d$/);
    unmount();
    clearAnswerQueues();

    held.order = {line: null, above: ['a2', 'a1'], below: [], not_scored: ['a3']};
    mount(FIRST, 'all_records');
    await screen.findByText('Barros title');
    await userEvent.click(button('Sort by AI match'));
    await waitFor(() => expect(rows()).toEqual(['Scored, 2', 'Costa title', 'Barros title', 'Not scored, 1', 'Dias title']));
  });

  it('arrows go from record to record over the headings', async () => {
    serveFirst();
    mount(FIRST, 'all_records');
    await screen.findByText('Barros title');
    await userEvent.click(button('Sort by AI match'));
    await screen.findByText('Below the line, 1');
    act(() => button('Costa title').focus());
    key('ArrowDown');
    expect(button('Barros title')).toHaveFocus();
    key('ArrowDown');
    expect(button('Dias title')).toHaveFocus();
  });

  it('says that the order is on its way; one that fails leaves the usual one, says so and can be asked for again', async () => {
    const {ai: held} = serveFirst();
    const order = held.order;
    held.order = null;
    let release = () => {};
    held.holdOrder = new Promise<void>((done) => {
      release = done;
    });
    mount(FIRST, 'all_records');
    await screen.findByText('Barros title');
    await userEvent.click(button('Sort by AI match'));
    expect(await screen.findByText('Loading the order by AI match…')).toBeVisible();
    release();
    expect(await screen.findByText('Could not load the order by AI match. Records come in the usual order.')).toBeVisible();
    expect(screen.queryByText('Loading the order by AI match…')).toBeNull();
    expect(rows()).toEqual(['Barros title', 'Costa title', 'Dias title']);
    held.order = order;
    await userEvent.click(button('Retry'));
    // The button goes.
    expect(button('Sort by AI match')).toHaveFocus();
    await screen.findByText('Above the line, 1');
    expect(screen.queryByText(/order by AI match/)).toBeNull();
  });

  it.each([
    ['after the answer', AFTER],
    ['with two people', config({...TWO, ...ai('after')})],
    ['who does not review', {...FIRST, can_review: false}],
  ])('has no such sort %s', async (_, cfg) => {
    serveFirst();
    mount(cfg, 'all_records');
    await screen.findByText('Barros title');
    expect(screen.queryByRole('button', {name: 'Sort by AI match'})).toBeNull();
  });
});
