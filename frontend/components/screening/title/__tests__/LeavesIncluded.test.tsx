/**
 * An included article with answers in data extraction or quality assessment: Undo, or an answer that takes it out of
 * the included articles, asks once and says that those answers are kept. Real screens, queue and copy.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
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
import {DIFFER, ONE, TWO, address, backend, button, key, mine, mount, noteField, outcome, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

const INCLUDED = {
  status: 'decided' as const,
  my_decision: mine('d1', 'include'),
  can_change: true,
  outcome: outcome('solo', 'include'),
};
const QUESTION = 'Take Barros 2020 out of the included articles?';
const OPENED = 'title_abstract&show=all&article=art1';

/** Barros is included and has answers; its Include is the last answer given. */
function included({hasAnswers = true} = {}) {
  const {state} = backend({1: INCLUDED, 2: {}});
  if (hasAnswers) state.inForms.add('art1');
  state.undoable = {assignment_id: 'a1', decision_id: 'd1', leaves_included: hasAnswers};
  return state;
}
const question = () => screen.findByRole('alertdialog', {name: QUESTION});

describe('an included article with answers in data extraction or quality assessment', () => {
  it.each(['Exclude', 'Maybe'])('%s asks, and is given once it is confirmed', async (answer) => {
    const state = included();
    mount(ONE, OPENED);
    await reading('Barros');
    await userEvent.click(button(answer));
    const asked = await question();
    expect(asked).toHaveTextContent(/^.*It has answers in data extraction or quality assessment\. They are kept/);
    expect(within(asked).getByRole('button', {name: 'Cancel'})).toHaveFocus();
    expect(state.decisions).toEqual([]);

    await userEvent.click(within(asked).getByRole('button', {name: answer}));
    await waitFor(() => expect(state.decisions).toMatchObject([{id: 'a1', decision: answer.toLowerCase()}]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('Cancel changes nothing and stays', async () => {
    const state = included();
    mount(ONE, OPENED);
    await reading('Barros');
    key('e');
    await userEvent.click(within(await question()).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(address()).toBe(OPENED);
    expect(state.decisions).toEqual([]);
  });

  it('a ruling that excludes it asks too', async () => {
    const {state} = backend({1: {...DIFFER, status: 'decided', ruling_id: 'r1', outcome: outcome('arbitrated', 'include')}, 2: {}});
    state.inForms.add('art1');
    mount(TWO, OPENED);
    await reading('Barros');
    await userEvent.click(button('Change to Exclude'));
    await userEvent.click(within(await question()).getByRole('button', {name: 'Exclude'}));
    await waitFor(() => expect(state.rulings).toMatchObject([{id: 'a1', decision: 'exclude'}]));
  });

  it.each([
    ['in the list', 'title_abstract&show=all', null],
    ['in the queue', 'title_abstract&read=1', 'Costa'],
    ['on its own page', OPENED, 'Barros'],
  ])('Undo %s asks first', async (_, at, open) => {
    const state = included();
    mount(ONE, at);
    if (open) await reading(open);
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    const asked = await question();
    expect(state.undone).toEqual([]);
    await userEvent.click(within(asked).getByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(state.undone).toHaveLength(1));
  });

  it('Undo asks also where no other answer can take it out, as two people decide by now', async () => {
    const state = included({hasAnswers: false});
    state.undoable!.leaves_included = true;
    mount(ONE, 'title_abstract&show=all');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    expect(await question()).toBeInTheDocument();
    expect(state.undone).toEqual([]);
  });
});

describe('nothing is asked', () => {
  it('of an article without such answers', async () => {
    const state = included({hasAnswers: false});
    mount(ONE, OPENED);
    await reading('Barros');
    key('e');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('by Undo of an Include that only changed the note: the Include before it comes back', async () => {
    const state = included();
    mount(ONE, OPENED);
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Adults only');
    act(() => noteField().blur());
    key('i');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toMatchObject([{decision: 'include', rationale: 'Adults only'}]);

    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(state.undone).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('by Undo where the server says that it stays included', async () => {
    const state = included();
    state.undoable!.leaves_included = false;
    mount(ONE, 'title_abstract&show=all');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(state.undone).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('for an answer that keeps it included', async () => {
    const state = included();
    mount(ONE, OPENED);
    await reading('Barros');
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(state.decisions).toEqual([]);
  });
});
