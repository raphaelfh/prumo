/** The records the AI puts in To resolve: why, how many, and what Keep does with one. */
import {act, cleanup, fireEvent, renderHook, screen, waitFor} from '@testing-library/react';
import {QueryClientProvider} from '@tanstack/react-query';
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
import {useScreeningCounts} from '@/hooks/screening/useScreeningCounts';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {
  address, backend, button, CHANGEABLE, client, DIFFER, key, mine, mount, offline, notSaved, ONE, outcome, pause, peer, reading, TWO,
} from '@/test/helpers/openedRecord';
import {serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

const ON = {ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}}} as Partial<ScreeningConfigRead>;
const AI_ONE = config({...ONE, full_text_reviewer_count: null, full_text_decides: 'none', ...ON});
const AI_TWO = config({...TWO, full_text_reviewer_count: null, full_text_decides: 'none', ...ON});
const WHY = 'The AI found no reason to exclude. Randomised trial: unclear.';
const byAnswer = (n: number, id = 'd1') => ({
  assignment_id: `a${n}`, unclear: ['Randomised trial'], settle: {by: 'answer' as const, confirms_decision_id: id},
});
/** The number the header shows, from the cache of the page. */
const counted = () =>
  renderHook(() => useScreeningCounts('p1', true), {
    wrapper: ({children}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  }).result;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('To resolve from the AI', () => {
  it("gives the AI's reason and my answer, and the header counts the same", async () => {
    backend({1: CHANGEABLE, 2: DIFFER, 3: CHANGEABLE});
    const ai = serveAi();
    ai.differences = [byAnswer(1), {...byAnswer(2), settle: {by: 'ruling', seen_ruling_id: null} as never}];
    mount(AI_ONE, 'second_look');
    const count = counted();
    const whys = await screen.findAllByText(WHY);
    expect(whys).toHaveLength(2);
    // A long criterion takes no more of the list than this.
    whys.forEach((why) => expect(why).toHaveClass('line-clamp-2'));
    expect(screen.getAllByText(/You: Exclude/)).toHaveLength(2);
    expect(screen.queryByText('Dias title')).toBeNull();
    await waitFor(() => expect(count.current.second_look).toBe(2));
  });

  it.each([
    ['with the AI off', config({...AI_ONE, ai: {title_abstract: {match: false, shows: 'after', checking: false, accepted: false}}})],
    ['for a manager who does not review', {...AI_ONE, can_manage: true, can_review: false}],
  ])('asks for nothing %s', async (_, cfg) => {
    backend({1: CHANGEABLE});
    const ai = serveAi();
    ai.differences = [byAnswer(1)];
    mount(cfg, 'second_look');
    counted();
    await pause(50);
    expect(ai.asked).toEqual([]);
    expect(screen.queryByText(WHY)).toBeNull();
  });

  it('gives nothing more once the AI is turned off', async () => {
    backend({1: CHANGEABLE});
    serveAi().differences = [byAnswer(1)];
    const {choose} = mount(AI_ONE, 'second_look');
    const count = counted();
    await screen.findByText(WHY);
    await waitFor(() => expect(count.current.second_look).toBe(1));
    choose(config({...AI_ONE, ai: {title_abstract: {match: false, shows: 'after', checking: false, accepted: false}}} as Partial<ScreeningConfigRead>));
    expect(screen.queryByText(WHY)).toBeNull();
    await waitFor(() => expect(count.current.second_look).toBe(0));
  });

  it('that did not load says so, beside the others', async () => {
    backend({1: CHANGEABLE, 2: DIFFER});
    const ai = serveAi();
    ai.differences = [byAnswer(1)];
    ai.fails = true;
    mount(AI_ONE, 'second_look');
    expect(await screen.findByText('Could not load the AI match')).toBeVisible();
    expect(screen.getByText('Costa title')).toBeVisible();
    act(() => screen.getByRole('button', {name: 'Retry'}).click());
    expect(await screen.findByText(WHY)).toBeVisible();
  });

  it('Keep stores a row, the next one opens, and the number goes down by one', async () => {
    const {state} = backend({1: CHANGEABLE, 2: {...CHANGEABLE, my_decision: mine('d2', 'exclude')}});
    const ai = serveAi();
    ai.differences = [byAnswer(1), byAnswer(2, 'd2')];
    mount(AI_ONE, 'second_look');
    const count = counted();
    await screen.findAllByText(WHY);
    await waitFor(() => expect(count.current.second_look).toBe(2));
    fireEvent.click(screen.getByRole('button', {name: /^Start/}));
    await reading('Barros');
    expect(screen.getByText(WHY)).toHaveClass('truncate');
    ai.differences = [byAnswer(2, 'd2')];
    key('Enter');
    await reading('Costa');
    expect(state.decisions).toEqual([expect.objectContaining({id: 'a1', decision: 'exclude', confirms_decision_id: 'd1'})]);
    await waitFor(() => expect(count.current.second_look).toBe(1));
  });

  it('a kept record leaves the list and the number before they are read again', async () => {
    backend({1: CHANGEABLE, 2: {...CHANGEABLE, my_decision: mine('d2', 'exclude')}});
    const ai = serveAi();
    ai.differences = [byAnswer(1), byAnswer(2, 'd2')];
    mount(AI_ONE, 'second_look');
    const count = counted();
    await waitFor(() => expect(count.current.second_look).toBe(2));
    fireEvent.click(screen.getByRole('button', {name: /^Start/}));
    await reading('Barros');
    let release = () => {};
    ai.hold = new Promise<void>((done) => {
      release = done;
    });
    key('Enter');
    await reading('Costa');
    await waitFor(() => expect(count.current.second_look).toBe(1));
    release();
  });

  it('answer, B, Enter: the number on To resolve goes down by one', async () => {
    const {state} = backend({1: {status: 'awaiting_me'}, 2: {status: 'awaiting_me'}});
    const ai = serveAi();
    mount(AI_ONE, 'title_abstract&read=1');
    const count = counted();
    await reading('Barros');
    ai.differences = [byAnswer(1, 'new1')];
    key('e');
    await reading('Costa');
    await waitFor(() => expect(count.current.second_look).toBe(1));
    ai.findings.a1 = {
      state: 'shown', why_not_scored: null, outdated_by: null, match: 71, place: null, sentence: null, model: 'M', read_at: null,
      findings: [], settle: {by: 'answer', confirms_decision_id: 'new1'},
    };
    key('b');
    await reading('Barros');
    await screen.findAllByText('71');
    ai.differences = [];
    key('Enter');
    await reading('Costa');
    expect(state.decisions.map(({id}) => id)).toEqual(['a1', 'a1']);
    await waitFor(() => expect(count.current.second_look).toBe(0));
  });

  it('with the ruling door Keep sends a ruling', async () => {
    const {state} = backend({
      1: {
        status: 'decided', my_decision: mine('d1', 'exclude'), peer_decisions: [peer('d2', 'exclude')],
        outcome: outcome('consensus', 'exclude'),
      },
    });
    const ai = serveAi();
    ai.differences = [{...byAnswer(1), settle: {by: 'ruling', seen_ruling_id: null} as never}];
    mount(AI_TWO, 'second_look');
    await screen.findByText(WHY);
    fireEvent.click(screen.getByRole('button', {name: /^Start/}));
    await reading('Barros');
    key('Enter');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toEqual([expect.objectContaining({decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2'], seen_ruling_id: null})]);
    expect(state.decisions).toEqual([]);
  });

  it('Keep that was not saved is sent again with the answer it kept', async () => {
    const {state} = backend({1: CHANGEABLE});
    const ai = serveAi();
    ai.differences = [byAnswer(1)];
    mount(AI_ONE, 'second_look');
    await screen.findByText(WHY);
    fireEvent.click(screen.getByRole('button', {name: /^Start/}));
    await reading('Barros');
    state.refusals.push(offline);
    key('Enter');
    await notSaved();
    expect(state.decisions).toEqual([]);
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.decisions).toEqual([expect.objectContaining({confirms_decision_id: 'd1'})]);
  });
});
