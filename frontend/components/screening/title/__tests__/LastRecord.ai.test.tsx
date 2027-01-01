/** The AI match of the last record: in the bar while the next one is read, and said once. */
import {act, cleanup, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);

import {config} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {backend, button, key, live, mine, mount, offline, ONE, outcome, pause, reading, TWO} from '@/test/helpers/openedRecord';
import {serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

const ON = {ai: {title_abstract: {match: true}}} as Partial<ScreeningConfigRead>;
const AI_ONE = config({...ONE, ...ON});
const AI_TWO = config({...TWO, ...ON});
const WAITS = {status: 'awaiting_me'} as const;
const QUEUE = 'title_abstract&read=1';
const LONG = 'A randomised trial with a follow-up of at least twelve months. '.repeat(8).trim();

const last = () => screen.getByText('Last article:').closest('p')!;
const said = () => live().textContent;
function held() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {promise, release: () => act(async () => release())};
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('The match of the last record', () => {
  it('shows after the answer is stored, with why the findings do not fit', async () => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71, unfit: {kind: 'nothing_against', criteria: ['Randomised trial']}};
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(last()).toHaveTextContent('Barros 2020. You: Exclude. AI match 71'));
    expect(last()).toHaveTextContent('The AI found no reason to exclude. Randomised trial: unclear.');
    expect(ai.askedResults).toEqual(['a1']);
  });

  it('answers at a steady pace while every AI reply is held', async () => {
    const {state} = backend({1: WAITS, 2: WAITS, 3: WAITS});
    const ai = serveAi();
    const wait = held();
    ai.hold = wait.promise;
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    key('i');
    await reading('Dias');
    key('e');
    await waitFor(() => expect(state.decisions.map(({id}) => id)).toEqual(['a1', 'a2', 'a3']));
    await wait.release();
  });

  it('an unsaved answer asks for no result', async () => {
    const {state} = backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    const save = held();
    state.hold = save.promise;
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await pause(50);
    expect(last()).toHaveTextContent('Barros 2020. You: Exclude.');
    expect(ai.askedResults).toEqual([]);
    state.refusals.push(offline);
    await save.release();
    await screen.findByText('Not saved.');
    await pause(50);
    expect(ai.askedResults).toEqual([]);
  });

  it('after Undo the match leaves the bar', async () => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(last()).toHaveTextContent('AI match 71'));
    key('u');
    await reading('Barros');
    expect(screen.queryByText('Last article:')).toBeNull();
  });

  it('after Undo the match of the record before is shown and not spoken', async () => {
    backend({1: {status: 'decided', my_decision: mine('d1', 'exclude'), can_change: true, outcome: outcome('solo', 'exclude')}, 2: WAITS, 3: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    ai.results.a2 = {state: 'shown', match: 12};
    mount(AI_ONE, QUEUE);
    await reading('Costa');
    key('e');
    await reading('Dias');
    await waitFor(() => expect(said()).toContain('AI match 12.'));
    key('u');
    await reading('Costa');
    await waitFor(() => expect(last()).toHaveTextContent('AI match 71'));
    await pause(50);
    expect(said()).not.toContain('71');
  });

  it('is spoken once, for the last answer only', async () => {
    backend({1: WAITS, 2: WAITS, 3: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    ai.results.a2 = {state: 'shown', match: 12, unfit: {kind: 'against', criteria: ['Adults']}};
    const wait = held();
    ai.hold = wait.promise;
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1']));
    key('i');
    await reading('Dias');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1', 'a2']));
    await wait.release();
    const words = 'Costa 2020. AI match 12. The AI found a criterion that speaks against it: Adults.';
    await waitFor(() => expect(said()).toContain(words));
    expect(said()).not.toContain('71');
    // Another view of the same answer says nothing more.
    const node = [...live().querySelectorAll('p')].find((one) => one.textContent === words);
    key('b');
    await reading('Costa');
    await pause(50);
    expect([...live().querySelectorAll('p')].find((one) => one.textContent === words)).toBe(node);
  });

  it.each(['hidden', 'not_read', 'not_scored', 'outdated'] as const)('says and shows nothing while it is %s', async (state) => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state};
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1']));
    await pause(50);
    expect(said()).not.toContain('AI');
    expect(last()).toHaveTextContent(/You: Exclude\.$/);
  });

  it.each([
    ['with the AI off', ONE, {}],
    ['for who does not review', {...AI_ONE, can_review: false}, {}],
    ['with an older server', config({...ONE, ai: undefined} as Partial<ScreeningConfigRead>), {}],
    ['while a second answer is waited for', AI_TWO, {status: 'awaiting_others', outcome: null, can_change: false}],
  ] as Array<[string, ScreeningConfigRead, Partial<ScreeningAssignmentRead>]>)('asks for nothing %s', async (_, cfg, over) => {
    backend({
      1: {status: 'decided', my_decision: mine('d1', 'exclude'), can_change: true, outcome: outcome('solo', 'exclude'), ...over},
      2: WAITS,
    });
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    mount(cfg, QUEUE);
    await reading('Costa');
    expect(last()).toHaveTextContent('You: Exclude.');
    await pause(50);
    expect(ai.askedResults).toEqual([]);
  });

  it('a failed result says nothing', async () => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.fails = true;
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1']));
    await pause(50);
    expect(last()).toHaveTextContent(/You: Exclude\.$/);
  });

  // jsdom has no layout: these pin the class contract.
  it('the longest reason is cut and the number and both buttons are not', async () => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71, unfit: {kind: 'against', criteria: [LONG]}};
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    expect(await screen.findByText(new RegExp(`speaks against it: ${LONG.slice(0, 40)}`))).toHaveClass('truncate');
    expect(screen.getByText('71').closest('.shrink-0')).not.toBeNull();
    // The name has the first line without the number.
    expect(screen.getByText('Barros 2020.').parentElement).not.toHaveTextContent('71');
    for (const name of ['Look again', 'Undo']) expect(button(name)).toHaveClass('shrink-0');
  });

  it('the bar does not move when the match arrives', async () => {
    backend({1: WAITS, 2: WAITS});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71, unfit: {kind: 'against', criteria: ['Adults']}};
    const wait = held();
    ai.hold = wait.promise;
    mount(AI_ONE, QUEUE);
    await reading('Barros');
    key('e');
    await reading('Costa');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1']));
    // The words take all the room there is before it comes, so the buttons stand at the end already.
    const before = [last(), button('Undo')];
    expect(last()).toHaveClass('flex-1', 'min-h-10');
    await wait.release();
    await waitFor(() => expect(last()).toHaveTextContent('AI match 71'));
    expect([last(), button('Undo')]).toEqual(before);
    expect(last().parentElement).toHaveClass('w-full');
  });
});
