/**
 * The Undo of my last answer on the page of its record, after I settled another one. Real screens, queue and copy.
 */
import {act, cleanup, screen, waitFor} from '@testing-library/react';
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

import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {DIFFER, ONE, TWO, address, backend, bar, button, key, mine, mount, navigate, outcome, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('OpenedRecord: my last answer, once I settled another record', () => {
  const settle = async () => {
    await userEvent.click(button('Include'));
    await waitFor(() => expect(address()).toBe('second_look'));
  };

  it('two people decide: its page still takes it back', async () => {
    const {state} = backend({1: {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}, 2: DIFFER});
    state.undoable = {assignment_id: 'a1', decision_id: 'd1', leaves_included: false};
    mount(TWO, 'second_look&article=art2');
    await reading('Costa');
    await settle();
    expect(state.rulings).toHaveLength(1);

    act(() => void navigate('?tab=screening&screeningTab=title_abstract&article=art1'));
    await reading('Barros');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    expect(state.undone).toMatchObject([{decision_id: 'd1'}]);
  });

  it('one person decides: its page names the answer that Undo takes back, not the settled one', async () => {
    const {state} = backend({
      1: {status: 'decided', my_decision: mine('d1', 'exclude'), can_change: true, outcome: outcome('solo', 'exclude')},
      2: DIFFER,
    });
    state.undoable = {assignment_id: 'a1', decision_id: 'd1', leaves_included: false};
    mount(ONE, 'second_look&article=art2');
    await reading('Costa');
    await settle();

    act(() => void navigate('?tab=screening&screeningTab=title_abstract&article=art1'));
    await reading('Barros');
    await screen.findByRole('button', {name: 'Undo'});
    expect(bar()).toHaveTextContent('Your answer: Exclude');
    expect(bar()).not.toHaveTextContent('Settled');
    key('u');
    await waitFor(() => expect(state.undone).toMatchObject([{decision_id: 'd1'}]));
  });
});
