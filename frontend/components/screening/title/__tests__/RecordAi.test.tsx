/** What the AI found, in Criteria of the open record: after the answer, or by Show now. */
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
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {
  address, backend, button, CHANGEABLE, key, listRow, live, mine, mount, ONE, outcome, pause, peer, reading, TWO,
} from '@/test/helpers/openedRecord';
import {PROTOCOL, serveTerms} from '@/test/helpers/keyTerms';
import {FOUND, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

const ON = {ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}}, exclusion_reasons: ['Animal study']} as Partial<ScreeningConfigRead>;
const AI_ONE = config({...ONE, ...ON});
const AI_TWO = config({...TWO, ...ON});
const CRITERIA = {inclusion: ['Adults', 'Randomised trial']};
const withText = (n: number, read: Partial<ScreeningAssignmentRead>, abstract = 'Adults walked every day.') => ({
  ...read,
  article: {...assignmentFor(listRow(n)).article, abstract},
});
const WAITS = {status: 'awaiting_me'} as const;
const QUEUE = 'title_abstract&read=1';
const PANEL = 'prumo:side-panel:u1:screening-record';
const criteria = () => within(screen.getByRole('complementary', {name: /Criteria/}));
const showNow = () => screen.queryByRole('button', {name: 'Show now'});
const lit = () => [...document.querySelectorAll('[data-ai-quote]')].map((one) => one.textContent);

beforeEach(() => {
  localStorage.clear();
  cover.value = false;
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
  act(() => setSingleKeys(true));
});

describe('Show now', () => {
  const open = async (cfg = AI_ONE, read: Partial<ScreeningAssignmentRead> = WAITS) => {
    backend({1: withText(1, read), 2: withText(2, WAITS)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = FOUND;
    mount(cfg, QUEUE);
    await reading('Barros');
    return ai;
  };

  it('the warning stands before the press, and nothing is asked for', async () => {
    const ai = await open();
    expect(await screen.findByText('AI match after you answer')).toBeVisible();
    expect(screen.getByText('Show now marks your answer: AI seen before answering.')).toBeVisible();
    expect(showNow()).toHaveAccessibleDescription('Show now marks your answer: AI seen before answering.');
    await pause(50);
    expect([...ai.askedFindings, ...ai.askedResults]).toEqual([]);
  });

  it('pressed, shows the findings and the match without a side of the line, and says so', async () => {
    const ai = await open();
    await userEvent.click(await screen.findByRole('button', {name: 'Show now'}));
    expect(await screen.findByText('Your answer will be marked: AI seen before answering.')).toBeVisible();
    expect(ai.askedFindings).toEqual(['a1!']);
    expect(ai.askedResults).toEqual([]);
    expect(screen.getByText('71')).toBeVisible();
    expect(screen.queryByText(/the line/)).toBeNull();
    expect(showNow()).toBeNull();
    expect(screen.getByRole('heading', {name: 'Barros title'})).toHaveFocus();
    await waitFor(() => expect(live()).toHaveTextContent('AI match 71. AI seen before answering.'));
  });

  it('says that it loads until the reply is there', async () => {
    const ai = await open();
    let release = () => {};
    ai.hold = new Promise<void>((done) => {
      release = done;
    });
    key('r');
    expect(await screen.findByText('Loading the AI match…')).toBeVisible();
    release();
    expect(await screen.findByText('71')).toBeVisible();
    expect(screen.queryByText('Loading the AI match…')).toBeNull();
  });

  it('its reply is dropped where another record or answer has come since', async () => {
    const ai = await open();
    let release = () => {};
    ai.hold = new Promise<void>((done) => {
      release = done;
    });
    key('r');
    await waitFor(() => expect(ai.askedFindings).toEqual(['a1!']));
    key('e');
    await reading('Costa');
    release();
    await pause(50);
    expect(screen.queryByText('It is about adults.')).toBeNull();
    expect(live()).not.toHaveTextContent('AI seen before answering');
    expect(showNow()).toBeVisible();
  });

  it('is gone, with what it showed, once two people decide', async () => {
    backend({1: withText(1, WAITS)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = FOUND;
    const {choose} = mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('r');
    expect(await screen.findByText('71')).toBeVisible();
    choose(AI_TWO);
    expect(screen.queryByText('71')).toBeNull();
    expect(screen.queryByText('It is about adults.')).toBeNull();
    expect(showNow()).toBeNull();
    key('r');
    await pause(50);
    expect(ai.askedFindings).toEqual(['a1!']);
  });

  it('R with Criteria closed opens it at the button and sends nothing, with Criteria open it presses it', async () => {
    localStorage.setItem(PANEL, JSON.stringify({open: false, view: 'criteria'}));
    const ai = await open();
    key('r');
    await waitFor(() => expect(button('Show now')).toHaveFocus());
    await pause(50);
    expect(ai.askedFindings).toEqual([]);
    key('r');
    await waitFor(() => expect(ai.askedFindings).toEqual(['a1!']));
  });

  it('works by touch over the text, with single keys off', async () => {
    cover.value = true;
    act(() => setSingleKeys(false));
    const ai = await open();
    fireEvent.click(button('Criteria'));
    const press = await screen.findByRole('button', {name: 'Show now'});
    expect(press.className).toContain('[@media(pointer:coarse)]');
    key('r');
    await pause(20);
    expect(ai.askedFindings).toEqual([]);
    await userEvent.click(press);
    await waitFor(() => expect(ai.askedFindings).toEqual(['a1!']));
  });

  it('R over the text finds the button there', async () => {
    cover.value = true;
    await open();
    key('r');
    await waitFor(() => expect(button('Show now')).toHaveFocus());
  });

  it('a record that was not read says so and is not marked', async () => {
    const ai = await open();
    ai.findings.a1 = {...FOUND, state: 'not_read', match: null, place: null, sentence: null, model: null, read_at: null, findings: []};
    key('r');
    expect(await screen.findByText('The AI has not read this article.')).toBeVisible();
    expect(screen.queryByText(/Your answer will be marked/)).toBeNull();
  });

  it('the next record is not asked for by it', async () => {
    const ai = await open();
    key('r');
    await waitFor(() => expect(ai.askedFindings).toEqual(['a1!']));
    key('e');
    await reading('Costa');
    expect(await screen.findByRole('button', {name: 'Show now'})).toBeVisible();
    await pause(50);
    expect(ai.askedFindings).toEqual(['a1!']);
  });

  it.each([
    ['with the AI off', config({...ONE, exclusion_reasons: ['Animal study']})],
    ['for who does not review', {...AI_ONE, can_review: false}],
  ])('is absent %s', async (_, cfg) => {
    const ai = await open(cfg);
    key('r');
    await pause(50);
    expect(showNow()).toBeNull();
    expect(screen.queryByText(/AI/)).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });

  it('is absent with two people, where it says only when the match shows', async () => {
    const ai = await open(AI_TWO);
    expect(await screen.findByText('The AI match shows when both of you have answered.')).toBeVisible();
    key('r');
    await pause(50);
    expect(showNow()).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });

  it('is absent on a record that a colleague decided', async () => {
    backend({1: withText(1, {status: 'decided', outcome: outcome('solo', 'exclude')})}, CRITERIA);
    const ai = serveAi();
    mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('r');
    await pause(50);
    expect(showNow()).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });

  it('a quote lit on one record lights nothing on the next', async () => {
    const ai = await open();
    ai.findings.a2 = FOUND;
    key('r');
    await userEvent.click(await screen.findByRole('button', {name: 'Adults walked'}));
    expect(lit()).toEqual(['Adults walked']);
    key('e');
    await reading('Costa');
    key('r');
    await screen.findByRole('button', {name: 'Adults walked'});
    expect(lit()).toEqual([]);
  });

  it('R does nothing at full text', async () => {
    backend({}, {...CRITERIA, texts: {1: {status: 'awaiting_me'}}});
    const ai = serveAi();
    mount(AI_ONE, 'full_text&read=1');
    await reading('Barros');
    key('r');
    await pause(50);
    expect(showNow()).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });
});

describe('Look again', () => {
  const look = async (read: Partial<ScreeningAssignmentRead> = CHANGEABLE, cfg = AI_ONE, abstract?: string) => {
    const served = backend({1: withText(1, read, abstract)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = FOUND;
    ai.results.a1 = {state: 'shown', match: 71, above_line: true};
    mount(cfg, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    return {ai, ...served};
  };

  it('opens Criteria and gives back what was open', async () => {
    const closed = JSON.stringify({open: false, view: 'criteria'});
    localStorage.setItem(PANEL, closed);
    const {ai} = await look();
    expect(await screen.findByText('Above the line')).toBeVisible();
    expect(ai.askedFindings).toEqual(['a1']);
    expect(localStorage.getItem(PANEL)).toBe(closed);
  });

  it.each([
    ['for a record that has no answer of mine', WAITS, AI_ONE],
    ['with the AI off', CHANGEABLE, config({...ONE, exclusion_reasons: ['Animal study']})],
    ['while a second answer is waited for', {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}, AI_TWO],
  ] as Array<[string, Partial<ScreeningAssignmentRead>, ScreeningConfigRead]>)('does not open it %s', async (_, read, cfg) => {
    localStorage.setItem(PANEL, JSON.stringify({open: false, view: 'criteria'}));
    const {ai} = await look(read, cfg);
    await pause(50);
    expect(screen.queryByText('Randomised trial')).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });

  it('a changed answer asks for nothing more about the record it leaves', async () => {
    const {ai, state} = await look();
    await screen.findByText('Above the line');
    key('i');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toHaveLength(1);
    await pause(50);
    expect(ai.askedFindings).toEqual(['a1']);
  });

  it('with two people, a record that waits says only when the match shows', async () => {
    const {ai} = await look({status: 'awaiting_others', my_decision: mine('d1', 'exclude')}, AI_TWO);
    expect(await screen.findByText('The AI match shows when both of you have answered.')).toBeVisible();
    await pause(50);
    expect([...ai.askedFindings, ...ai.askedResults]).toEqual([]);
  });

  it('each criterion has its verdict and quotes, and no button stands inside a button', async () => {
    await look();
    const row = await screen.findByRole('button', {name: /1 Adults Met/});
    expect(row).toBeVisible();
    expect(screen.getByRole('button', {name: 'Adults walked'})).toBeVisible();
    expect(screen.getByRole('button', {name: /2 Randomised trial Unclear/})).toBeVisible();
    expect(document.querySelector('button button')).toBeNull();
  });

  it('a quote lights its passage, and pressed again no more', async () => {
    await look();
    await userEvent.click(await screen.findByRole('button', {name: 'Adults walked'}));
    expect(lit()).toEqual(['Adults walked']);
    expect(live()).toHaveTextContent('In the abstract.');
    await userEvent.click(screen.getByRole('button', {name: 'Adults walked'}));
    expect(lit()).toEqual([]);
  });

  it('after the text changed a quote stays and lights nothing', async () => {
    await look(CHANGEABLE, AI_ONE, 'Children walked every day.');
    expect(await screen.findByText('Adults walked')).toBeVisible();
    expect(screen.queryByRole('button', {name: 'Adults walked'})).toBeNull();
    key('1');
    expect(lit()).toEqual([]);
  });

  it('with findings open the key terms turn grey, and a digit lights the quote', async () => {
    serveTerms(PROTOCOL);
    await look();
    await screen.findByRole('button', {name: 'Adults walked'});
    const marks = () => [...document.querySelectorAll('[data-key-term]')];
    await waitFor(() => expect(marks().length).toBeGreaterThan(0));
    marks().forEach((mark) => expect(mark).toHaveClass('decoration-muted-foreground'));
    key('1');
    expect(lit()).toEqual(['Adults walked']);
  });

  it('a digit lights the first quote of its criterion, and the same one again turns it off', async () => {
    await look();
    await screen.findByRole('button', {name: 'Adults walked'});
    key('1');
    expect(lit()).toEqual(['Adults walked']);
    expect(screen.getByRole('button', {name: /1 Adults Met/})).toHaveAttribute('aria-pressed', 'true');
    key('2');
    expect(lit()).toEqual([]);
    key('1');
    key('1');
    expect(lit()).toEqual([]);
  });

  it('that did not load says so, and Retry asks once more', async () => {
    backend({1: withText(1, CHANGEABLE)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = FOUND;
    ai.fails = 'findings';
    mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    expect(await screen.findByText('Could not load the AI match')).toBeVisible();
    await userEvent.click(button('Retry'));
    expect(await screen.findByText('71')).toBeVisible();
  });

  it('is said whole: why the findings do not fit the answer', async () => {
    backend({1: withText(1, CHANGEABLE)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = FOUND;
    ai.results.a1 = {state: 'shown', match: 71, above_line: false, unfit: {kind: 'nothing_against', criteria: ['Randomised trial']}};
    mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    const why = await criteria().findByText('The AI found no reason to exclude. Randomised trial: unclear.');
    expect(why).not.toHaveClass('truncate');
    expect(screen.getByText('Below the line')).toBeVisible();
  });
});

describe('Keep through the door of the findings', () => {
  it('stores the answer once more, also in Look again', async () => {
    const {state} = backend({1: withText(1, CHANGEABLE)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = {...FOUND, settle: {by: 'answer', confirms_decision_id: 'd1'}};
    mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await screen.findByText('71');
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toEqual([expect.objectContaining({id: 'a1', decision: 'exclude', confirms_decision_id: 'd1'})]);
  });

  it('stays open when Criteria is closed after it was served', async () => {
    const {state} = backend({1: withText(1, CHANGEABLE)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = {...FOUND, settle: {by: 'answer', confirms_decision_id: 'd1'}};
    localStorage.setItem(PANEL, JSON.stringify({open: false, view: 'criteria'}));
    mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await screen.findByText('71');
    await userEvent.click(screen.getByRole('button', {name: /right panel|side panel/i}));
    expect(screen.queryByText('71')).toBeNull();
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toHaveLength(1);
  });

  it('is shut once the AI is turned off: Keep goes back and stores nothing', async () => {
    const {state} = backend({1: withText(1, CHANGEABLE)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = {...FOUND, settle: {by: 'answer', confirms_decision_id: 'd1'}};
    const {choose} = mount(AI_ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await screen.findByText('71');
    choose(config({...ONE, exclusion_reasons: ['Animal study']}));
    expect(screen.queryByText('71')).toBeNull();
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toEqual([]);
  });

  it('with the ruling door Keep sends a ruling', async () => {
    const agreed = {
      status: 'decided', my_decision: mine('d1', 'exclude'), peer_decisions: [peer('d2', 'exclude')], outcome: outcome('consensus', 'exclude'),
    } satisfies Partial<ScreeningAssignmentRead>;
    const {state} = backend({1: withText(1, agreed)}, CRITERIA);
    const ai = serveAi();
    ai.findings.a1 = {...FOUND, settle: {by: 'ruling', seen_ruling_id: null}};
    mount(AI_TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await screen.findByText('71');
    key('Enter');
    await waitFor(() => expect(state.rulings).toHaveLength(1));
    expect(state.rulings[0]).toMatchObject({id: 'a1', decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2'], seen_ruling_id: null});
    expect(state.decisions).toEqual([]);
  });
});
