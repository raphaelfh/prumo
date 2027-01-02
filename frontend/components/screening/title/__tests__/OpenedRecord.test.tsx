/**
 * One title/abstract record opened by its address: what it offers, what the server stores, where the
 * page goes after, and what is said when an answer or a ruling is not stored. The addresses are read
 * by the real `screeningPlace`; real copy, queue and lists; only the API is mocked.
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

import {config, fail, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';

import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {held} from '@/test/helpers/held';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {
  ONE,
  TWO,
  mine,
  peer,
  outcome,
  listRow,
  backend,
  offline,
  signOut,
  client,
  mount,
  pause,
  reading,
  notSaved,
  key,
  button,
  answers,
  noAnswers,
  live,
  address,
  noteField,
  CHANGEABLE,
  DIFFER,
  closingAsks,
  elsewhere,
  navigate,
} from '@/test/helpers/openedRecord';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => {
  localStorage.clear();
  signOut.mockClear();
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('OpenedRecord: look again', () => {
  it('Keep writes nothing and goes back', async () => {
    const {state} = backend({1: CHANGEABLE});
    mount(ONE, 'title_abstract&show=all&article=art1');
    expect(await reading('Barros')).toHaveFocus();
    expect(answers()).toEqual(['Keep Exclude', 'Maybe', 'Include']);
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toEqual([]);
  });

  it.each([
    ['title_abstract&read=1&article=art1', 'Back to reading', 'title_abstract&read=1'],
    ['title_abstract&article=art1', 'Title & abstract', 'title_abstract'],
    ['title_abstract&show=all&article=art1', 'Title & abstract', 'title_abstract&show=all'],
    ['second_look&article=art1', 'To resolve', 'second_look'],
  ])('%s: Back reads "%s"', async (path, label, back) => {
    backend({1: CHANGEABLE, 2: {}});
    mount(ONE, path);
    await reading('Barros');
    await userEvent.click(within(screen.getByRole('banner')).getByRole('button', {name: label}));
    expect(address()).toBe(back);
  });

  it('a change waits for its save, then goes back', async () => {
    const {state} = backend({1: CHANGEABLE});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('i');
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    quiet();
    key('m'); // nothing is given on a record whose answer is on its way
    expect(address()).toBe('title_abstract&show=all&article=art1');
    release();
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions.map(({decision}) => decision)).toEqual(['include']);
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Include saved'));
  });

  it('another section pressed while a change is saved stays, also when the save ends before its page is drawn', async () => {
    const {state} = backend({1: CHANGEABLE});
    const save = held();
    state.hold = save.promise;
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('i');
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    // As in the browser: inside `act` React does not draw a page that waited, once another update came between.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    void navigate('/projects/p1?tab=overview');
    save.release();
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Include saved'));
    elsewhere.release();
    expect(await screen.findByText('Another section')).toBeInTheDocument();
    expect(address()).toBe('?tab=overview');
    vi.unstubAllGlobals();
  });

  it.each([
    ['Look again', CHANGEABLE],
    ['a first answer', {}],
  ])('%s says nothing of a sorted list, also with one', async (_, read) => {
    const {state} = backend({1: read, 2: {}});
    state.sortedAt = '2026-12-28T10:00:00Z';
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(state.decisions[0]).not.toHaveProperty('from_sorted_list');
  });

  it('a change carries its note', async () => {
    const {state} = backend({
      1: {...CHANGEABLE, my_decision: mine('d1', 'exclude', 'Wrong dose')},
    });
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    expect(noteField()).toHaveValue('Wrong dose');
    await userEvent.type(noteField(), ' after all');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(state.decisions[0]).toMatchObject({decision: 'include', rationale: 'Wrong dose after all'});
  });

  it.each(['Enter', 'the button'])('Keep with the note corrected stores the note, given with %s', async (by) => {
    const {state} = backend({1: {...CHANGEABLE, my_decision: mine('d1', 'exclude', 'Wrong dose')}});
    state.refusals = [offline];
    mount(ONE, 'title_abstract&show=all&article=art1');
    const heading = await reading('Barros');
    await userEvent.clear(noteField());
    await userEvent.type(noteField(), 'Wrong population');
    act(() => heading.focus());
    if (by === 'Enter') key('Enter');
    else await userEvent.click(button('Keep Exclude'));
    // Not saved, it is still that note that Keep sends.
    await notSaved();
    expect(state.decisions).toEqual([]);
    await userEvent.click(button('Keep Exclude'));
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toMatchObject([{decision: 'exclude', rationale: 'Wrong population'}]);
  });

  it('Keep with only spaces added to the note writes nothing', async () => {
    const {state} = backend({1: {...CHANGEABLE, my_decision: mine('d1', 'exclude', 'Wrong dose')}});
    mount(ONE, 'title_abstract&show=all&article=art1');
    const heading = await reading('Barros');
    await userEvent.type(noteField(), '  ');
    act(() => heading.focus());
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toEqual([]);
  });

  it("one person's Maybe answered again is a decision, not a ruling, and can be undone and changed", async () => {
    const {state} = backend({
      1: {status: 'conflict', my_decision: mine('d1', 'maybe'), can_change: true, can_resolve: true},
    });
    mount(ONE, 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Keep Maybe', 'Include']);
    key('i');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.decisions.map(({decision}) => decision)).toEqual(['include']);
    expect(state.rulings).toEqual([]);
    cleanup();

    mount(ONE, 'title_abstract&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Keep Include']);
    key('u');
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    expect(state.undone).toHaveLength(1);
    expect(await screen.findByRole('heading', {name: 'Barros title'})).toBeInTheDocument();
  });

  it.each(['title_abstract', 'title_abstract&show=to_screen'])(
    'a first answer to a record of %s goes back to the list, on the row that took its place',
    async (list) => {
      const {state} = backend({1: {}, 2: {}, 3: {}});
      mount(ONE, list);
      await userEvent.click(await screen.findByRole('button', {name: 'Costa title'}));
      await reading('Costa');
      key('e');
      await waitFor(() => expect(address()).toBe(list));
      await waitFor(() => expect(button('Dias title')).toHaveFocus());
      expect(screen.queryByRole('button', {name: 'Costa title'})).toBeNull();
      expect(state.decisions).toMatchObject([{id: 'a2', decision: 'exclude'}]);

      // After the last row stands none: the one before it.
      key('Enter');
      await userEvent.click(button('Dias title'));
      await reading('Dias');
      key('i');
      await waitFor(() => expect(button('Barros title')).toHaveFocus());
    },
  );

  it('an answer to a record found by search goes back to what was found', async () => {
    backend({1: {}, 2: {}, 3: {}});
    mount(ONE, 'title_abstract');
    await screen.findByRole('table');
    await userEvent.type(screen.getByPlaceholderText('Search articles…'), 'Costa');
    await userEvent.click(button('Costa title'));
    await reading('Costa');
    key('i');
    await waitFor(() => expect(address()).toBe('title_abstract'));
    expect(screen.getByPlaceholderText('Search articles…')).toHaveValue('Costa');
    expect(screen.getByText('No match here.')).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '2 left'})).toHaveFocus();
  });

  it('a record that waits for me takes a first answer, and All shows again', async () => {
    const {state} = backend({1: {}, 2: {}});
    mount(ONE, 'title_abstract&show=all&article=art2');
    await reading('Costa');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    key('e');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toMatchObject([{id: 'a2', decision: 'exclude'}]);
  });
});

describe('OpenedRecord: a record that takes no answer', () => {
  const TWO_PEOPLE = 'Two people decide, so only your last answer can be taken back.';
  it.each<[string, Partial<ScreeningAssignmentRead>, ScreeningConfigRead, string, string | null]>([
    ['my answer, alone so far', {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}, TWO, 'Waiting for others', TWO_PEOPLE],
    [
      'my answer, and a colleague gave one',
      {status: 'decided', my_decision: mine('d1', 'exclude'), peer_decisions: [peer('d2', 'exclude')], outcome: outcome('consensus', 'exclude')},
      TWO,
      'Excluded',
      TWO_PEOPLE,
    ],
    [
      'a full-text answer',
      {status: 'decided', my_decision: mine('d1', 'include'), outcome: outcome('solo', 'include')},
      ONE,
      'Included',
      'This article already has a full-text answer.',
    ],
    ['decided by a colleague', {status: 'decided', peer_decisions: [peer('d2', 'exclude')], outcome: outcome('solo', 'exclude')}, ONE, 'Excluded', null],
    ['in review', {status: 'awaiting_others'}, TWO, 'In review', null],
    ['a viewer', {status: 'awaiting_others'}, {...ONE, ...VIEWER}, 'In review', null],
  ])('%s', async (_case, read, cfg, status, sentence) => {
    const {state} = backend({1: read});
    mount(cfg, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    noAnswers();
    expect(screen.queryByRole('button', {name: 'Note'})).toBeNull();
    expect(screen.getByText(status)).toBeInTheDocument();
    if (sentence) expect(screen.getByText(sentence)).toBeInTheDocument();
    else expect(screen.queryByText(/can be taken back|full-text answer|no longer be changed/)).toBeNull();
    for (const pressed of ['e', 'm', 'i', 'Enter']) key(pressed);
    await pause(50);
    expect(state.decisions).toEqual([]);
    expect(address()).toBe('title_abstract&show=all&article=art1');
  });

  it('my last answer can be taken back there', async () => {
    const {state} = backend({1: {status: 'awaiting_others', my_decision: mine('d1', 'exclude')}});
    state.undoable = {assignment_id: 'a1', decision_id: 'd1', leaves_included: false};
    mount(TWO, 'title_abstract&article=art1');
    await reading('Barros');
    await userEvent.click(await screen.findByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    expect(state.undone).toMatchObject([{decision_id: 'd1'}]);
  });

  it('U takes nothing back where another record holds my last answer', async () => {
    const {state} = backend({
      1: {status: 'awaiting_others', my_decision: mine('d1', 'exclude')},
      2: {status: 'awaiting_others', my_decision: {...mine('d2', 'include'), created_at: '2026-01-02T00:00:00Z'}},
    });
    state.undoable = {assignment_id: 'a2', decision_id: 'd2', leaves_included: false};
    mount(TWO, 'title_abstract&article=art1');
    await reading('Barros');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
    key('u');
    await pause(100);
    expect(state.undone).toEqual([]);
    expect(address()).toBe('title_abstract&article=art1');
  });
});

describe('OpenedRecord: settling', () => {
  it('shows the answers and their notes, sends the ids shown, then opens the next', async () => {
    const {state} = backend({
      1: DIFFER,
      2: DIFFER,
    });
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    expect(screen.getAllByText('You').at(-1)!.parentElement).toHaveTextContent('You: Exclude');
    const notes = screen.getByRole('region', {name: 'Notes'});
    expect(notes).toHaveTextContent('YouWrong dose');
    expect(notes).toHaveTextContent('AnaAdults only');
    await userEvent.click(button('Note'));
    expect(noteField()).toHaveValue('');
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(address()).toBe('second_look&article=art2'));
    expect(state.rulings).toMatchObject([
      {id: 'a1', decision: 'include', rationale: 'We talked', ruled_on_decision_ids: ['d1', 'd2']},
    ]);
    expect(state.decisions).toEqual([]);
    expect(await reading('Costa')).toHaveFocus();

    // After the last one, the list.
    key('e');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(await screen.findByRole('heading', {name: 'Nothing to resolve'})).toBeInTheDocument();
    expect(state.rulings).toHaveLength(2);
  });

  it('after the last of title/abstract comes the first of full text, with its phase', async () => {
    backend({1: DIFFER}, {fullText: [listRow(3, {phase: 'full_text', assignment_id: 'f3', status: 'conflict'})]});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await waitFor(() => expect(client.isFetching()).toBe(0)); // what comes next is in the full-text list
    key('i');
    await waitFor(() => expect(address()).toBe('second_look&article=art3&phase=full_text'));
  });

  it('there is no Maybe without a full-text step', async () => {
    const {state} = backend({1: DIFFER});
    mount(config({...TWO, full_text_reviewer_count: null, full_text_decides: 'none'}), 'second_look&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Include']);
    key('m');
    await pause(50);
    expect(state.rulings).toEqual([]);
  });

  it('a settled record can be settled again; Keep writes nothing', async () => {
    const settled = {...DIFFER, status: 'decided', outcome: outcome('arbitrated', 'include')} as const;
    const {state} = backend({1: settled});
    mount(TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    expect(answers()).toEqual(['Change to Exclude', 'Change to Maybe', 'Keep Include']);
    key('Enter');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.rulings).toEqual([]);
    cleanup();

    mount(TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('e');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.rulings).toMatchObject([{decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2']}]);
  });

  it.each([
    ['you', outcome('arbitrated', 'include', true, null, 'Me'), 'Settled as Include by you'],
    ['a colleague', outcome('arbitrated', 'include', false, null, 'Ana'), 'Settled as Include by Ana'],
    ['somebody without a name', outcome('arbitrated', 'include'), 'Settled as Include'],
  ])('a record settled by %s says so first, then both answers', async (_, settled, said) => {
    backend({1: {...DIFFER, status: 'decided', outcome: settled}});
    mount(TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    const first = screen.getByText(said);
    const line = first.parentElement!.parentElement!;
    expect(line.textContent).toBe(`${said}You: ExcludeAna: Include`);
  });

  it('a settled record shows the reason of an Exclude with the text, not in the bar, where it would cut the names', async () => {
    const mine = {...DIFFER.my_decision, exclusion_reason: 'Wrong population'};
    backend({1: {...DIFFER, my_decision: mine, status: 'decided', outcome: outcome('arbitrated', 'include')}});
    mount(TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    expect(screen.getByRole('region', {name: 'Reasons'})).toHaveTextContent('YouWrong population');
    expect(screen.getAllByText('Wrong population')).toHaveLength(1);
  });

  it('after a ruling the next record says what was settled, and the way back to it corrects it', async () => {
    const {state} = backend({1: DIFFER, 2: DIFFER, 3: DIFFER});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    expect(screen.queryByText('Settled as Include.')).toBeNull();
    key('i');
    await reading('Costa');
    expect(await screen.findByText('Settled as Include.')).toBeInTheDocument();
    expect(screen.getByText('Barros 2020.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();

    await userEvent.click(button('Look again'));
    await waitFor(() => expect(address()).toBe('second_look&article=art1'));
    await reading('Barros');
    expect(screen.getByText('Settled as Include by you')).toBeInTheDocument();
    // Of the open record the line above says nothing more.
    expect(screen.queryByText('Settled as Include.')).toBeNull();
    await userEvent.click(button('Change to Exclude'));
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toMatchObject([
      {id: 'a1', decision: 'include', seen_ruling_id: null},
      {id: 'a1', decision: 'exclude', seen_ruling_id: 'mine1'},
    ]);
    expect(await screen.findByText('Settled as Exclude.')).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '2 to resolve'})).toBeInTheDocument();
  });

  it.each([
    ['the next record', 'title_abstract&read=1', {}],
    ['the list', 'title_abstract&show=all', {status: 'awaiting_others' as const, my_decision: mine('d9', 'include')}],
  ])('settled from Look again: %s says what was settled, not the older answer', async (_, from, second) => {
    backend({1: DIFFER, 2: second});
    mount(TWO, `${from}&article=art1`);
    await reading('Barros');
    key('e');
    await waitFor(() => expect(address()).toBe(from));
    expect(await screen.findByText('Settled as Exclude.')).toBeInTheDocument();
    expect(screen.getByText('Barros 2020.')).toBeInTheDocument();
    expect(screen.queryByText(/^You: /)).toBeNull();
    // A new ruling corrects it.
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
    expect(button('Look again')).toBeInTheDocument();
  });

  it('an answer given after it is the last one again', async () => {
    backend({1: DIFFER, 2: {}, 3: {}});
    mount(TWO, 'title_abstract&read=1&article=art1');
    await reading('Barros');
    key('e');
    await reading('Costa');
    expect(await screen.findByText('Settled as Exclude.')).toBeInTheDocument();
    quiet();
    key('i');
    await reading('Dias');
    expect(await screen.findByText('You: Include.')).toBeInTheDocument();
    expect(screen.queryByText('Settled as Exclude.')).toBeNull();
    await waitFor(() => expect(button('Undo')).toBeEnabled());
  });

  it('a colleague settled it again: the line is gone', async () => {
    const {patch} = backend({1: DIFFER, 2: DIFFER});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    await reading('Costa');
    expect(await screen.findByText('Settled as Include.')).toBeInTheDocument();
    patch('a1', {ruling_id: 'r9', outcome: outcome('arbitrated', 'exclude', false, null, 'Ana')});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.queryByText('Settled as Include.')).toBeNull());
  });

  it('says how many are left to resolve, and on a settled record nothing', async () => {
    backend({1: DIFFER, 2: DIFFER, 3: {...DIFFER, status: 'decided', outcome: outcome('arbitrated', 'include')}});
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    expect(await screen.findByText('2 to resolve')).toBeInTheDocument();
    key('i');
    await reading('Costa');
    expect(screen.getByText('1 to resolve')).toBeInTheDocument();
    cleanup();
    mount(TWO, 'title_abstract&show=all&article=art3');
    await reading('Dias');
    expect(screen.queryByText(/to resolve$| left$/)).toBeNull();
  });

  it('Keep with a note is a ruling with that note, also when the first try is lost', async () => {
    const {state} = backend({1: {...DIFFER, status: 'decided', ruling_id: 'r1', outcome: outcome('arbitrated', 'include', true)}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&show=all&article=art1');
    const heading = await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    act(() => heading.focus());
    key('Enter');
    await userEvent.click(await screen.findByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked', seen_ruling_id: 'r1'}]);
  });

  it('U takes nothing back while settling: the line does not say what it would take', async () => {
    const {state} = backend({1: DIFFER, 2: DIFFER, 3: {status: 'awaiting_others', my_decision: mine('d9', 'include')}});
    state.undoable = {assignment_id: 'a3', decision_id: 'd9', leaves_included: false};
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    await waitFor(() => expect(address()).toBe('second_look&article=art2'));
    await reading('Costa');
    key('u');
    await pause(100);
    expect(state.undone).toEqual([]);
    expect(address()).toBe('second_look&article=art2');
  });

  it('a stale 409 reloads and says so; the choice stays, and is sent on the new answers', async () => {
    const {state, patch} = backend({1: DIFFER});
    state.refusals = [
      () => {
        patch('a1', {peer_decisions: [peer('d3', 'maybe')]});
        return fail(409, 'SCREENING_STALE_DECISIONS');
      },
    ];
    mount(TWO, 'second_look&article=art1');
    const heading = await reading('Barros');
    await userEvent.click(button('Include'));
    expect(
      await screen.findByText('The answers changed since you opened this article. It has been reloaded.'),
    ).toBeInTheDocument();
    await notSaved(() => heading);
    expect(screen.getByText('Ana').parentElement).toHaveTextContent('Ana: Maybe');
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    key('i');
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toMatchObject([{decision: 'include', ruled_on_decision_ids: ['d1', 'd3']}]);
  });
});

describe('OpenedRecord: what was not stored stays', () => {
  it('a change without a connection: the choice and its note stay, and Retry sends them', async () => {
    const {state} = backend({1: CHANGEABLE});
    state.refusals = [offline];
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('Small');
    expect(address()).toBe('title_abstract&show=all&article=art1');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toMatchObject([{decision: 'include', rationale: 'Small'}]);
  });

  it('…Keep then takes it back: what stood is what the server holds', async () => {
    const {state} = backend({1: CHANGEABLE});
    state.refusals = [offline];
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('i');
    await notSaved();
    await userEvent.click(screen.getByRole('button', {name: /^Keep Exclude/}));
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    expect(state.decisions).toEqual([]);
  });

  it('…and kept over a ruling that did arrive, it goes without the note of the other one', async () => {
    const {state, patch} = backend({1: {...DIFFER, status: 'decided', outcome: outcome('arbitrated', 'include')}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Wrong dose');
    act(() => noteField().blur());
    await userEvent.click(button('Change to Exclude'));
    await notSaved();
    patch('a1', {outcome: outcome('arbitrated', 'exclude', true)}); // read only when it is sent again
    await userEvent.click(screen.getByRole('button', {name: /^Keep Include/}));
    await waitFor(() => expect(state.rulings).toHaveLength(1));
    expect(state.rulings[0].decision).toBe('include');
    expect(state.rulings[0].rationale ?? null).toBeNull();
  });

  it('a change the record takes no more: the choice, its note, the reason and Retry are there', async () => {
    const {state, patch} = backend({1: CHANGEABLE});
    state.refusals = [
      () => {
        patch('a1', {can_change: false});
        return fail(409, 'SCREENING_DECISION_FINAL');
      },
    ];
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'Small');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    await waitFor(() => expect(client.isFetching()).toBe(0)); // and once the record is read again
    expect(answers()).toEqual(['Include']);
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('Small');
    expect(address()).toBe('title_abstract&show=all&article=art1');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.decisions).toMatchObject([{decision: 'include', rationale: 'Small'}]));
  });

  it.each(['refused', 'not sent'])('an answer that was %s counts as unsaved until it is stored or left', async (why) => {
    const {state} = backend({1: {}, 2: CHANGEABLE, 3: {}});
    if (why === 'refused') {
      state.refusals = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    } else {
      state.refusals = [offline];
      mount(ONE, 'title_abstract&read=1');
      await reading('Barros');
      key('e');
      await screen.findByRole('button', {name: 'Retry'});
      cleanup();
    }
    mount(ONE, 'title_abstract&show=all&article=art2');
    await reading('Costa');
    expect(closingAsks()).toBe(why === 'not sent');
    await userEvent.click(button('Include'));
    if (why === 'not sent') {
      await userEvent.click(button('Retry')); // the other record's
      await screen.findByText('Another answer had to be saved first. Send this one again.');
    } else await screen.findByText('This article already has all its reviewers.');
    await notSaved();

    expect(closingAsks()).toBe(true);
    await userEvent.click(button('Sign out'));
    const question = await screen.findByRole('alertdialog');
    expect(question).toHaveTextContent('answer');
    expect(signOut).not.toHaveBeenCalled();
    await userEvent.click(within(question).getByRole('button', {name: 'Keep editing'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    if (why === 'refused') await userEvent.click(button('Title & abstract'));
    else await userEvent.click(button('Retry'));
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    await waitFor(() => expect(closingAsks()).toBe(false));
    await userEvent.click(button('Sign out'));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it.each(['the answer', 'Retry'])(
    'a ruling not saved on a record that then closed is still a ruling, sent by %s',
    async (by) => {
      const {state, patch} = backend({1: DIFFER});
      state.refusals = [offline, () => fail(409, 'SCREENING_NOT_IN_CONFLICT')];
      mount(TWO, 'second_look&article=art1');
      await reading('Barros');
      key('e'); // my own answer was Exclude too
      await notSaved();
      patch('a1', {can_resolve: false});
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(answers()).toEqual(['Exclude']));
      const press = () => userEvent.click(button(by === 'Retry' ? 'Retry' : 'Exclude'));
      await press();
      await waitFor(() => expect(state.refusals).toEqual([]));
      expect(state.decisions).toEqual([]);
      await notSaved();
      await press();
      await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'exclude', ruled_on_decision_ids: ['d1', 'd2']}]));
      expect(state.decisions).toEqual([]);
    },
  );

  it('Retry sends the note as it reads now', async () => {
    const {state} = backend({1: DIFFER});
    state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    key('i');
    await screen.findByRole('button', {name: 'Retry'});
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked'}]));
  });

  it('nothing is typed while an answer is saved: the letters would answer the next record', async () => {
    const {state} = backend({1: DIFFER, 2: DIFFER});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    await userEvent.click(button('Include'));
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    expect(noteField()).toBeDisabled();
    expect(button('Note')).toBeDisabled();
    release();
    await reading('Costa');
    expect(button('Note')).toBeEnabled();
    expect(state.rulings).toMatchObject([{id: 'a1', rationale: 'We talked'}]);
  });

  it('a change refused after the person went back is said in the list, once to a screen reader', async () => {
    const {state} = backend({1: CHANGEABLE});
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    state.refusals = [() => fail(409, 'SCREENING_PHASE_ADVANCED')];
    mount(ONE, 'title_abstract&show=all&article=art1');
    await reading('Barros');
    key('i');
    await screen.findByText('Saving…');
    key('Escape');
    await waitFor(() => expect(address()).toBe('title_abstract&show=all'));
    release();
    expect(await within(screen.getByRole('main')).findByText(/^Barros 2020: /)).toBeInTheDocument();
    expect(live()).toHaveTextContent(/^Barros 2020: /);
    expect(screen.getAllByRole('status').filter((each) => /Barros/.test(each.textContent))).toEqual([live()]);
  });

  it('a ruling while the answer of another record is not saved: that one first, then this one', async () => {
    const {state} = backend({1: {}, 2: DIFFER, 3: {}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&read=1');
    await reading('Barros');
    key('e');
    await screen.findByRole('button', {name: 'Retry'});
    cleanup();
    mount(TWO, 'second_look&article=art2');
    await reading('Costa');
    key('i');
    await waitFor(() => expect(button('Include')).toHaveAccessibleDescription(/Not saved/));
    expect(screen.getByText('Barros 2020')).toBeInTheDocument();
    await pause(50);
    expect(state.rulings).toEqual([]);
    await userEvent.click(button('Retry'));
    expect(await screen.findByText('Another answer had to be saved first. Send this one again.')).toBeInTheDocument();
    expect(state.decisions).toMatchObject([{id: 'a1', decision: 'exclude'}]);
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{id: 'a2', decision: 'include'}]));
  });

  it('…and while that one is on its way it is not said to be saved', async () => {
    const WAITED = 'Another answer had to be saved first. Send this one again.';
    const {state} = backend({1: {}, 2: DIFFER, 3: {}});
    state.refusals = [offline];
    mount(TWO, 'title_abstract&read=1');
    await reading('Barros');
    key('e');
    await screen.findByRole('button', {name: 'Retry'});
    cleanup();
    mount(TWO, 'second_look&article=art2');
    await reading('Costa');
    await userEvent.click(button('Include'));
    let release = () => {};
    state.hold = new Promise((resolve) => {
      release = resolve;
    });
    await userEvent.click(button('Retry'));
    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    expect(screen.queryByText(WAITED)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
    expect(button('Include')).not.toHaveAttribute('aria-describedby'); // the line says Saving, not "Not saved"
    expect(closingAsks()).toBe(true);
    release();
    expect(await screen.findByText(WAITED)).toBeInTheDocument();
    expect(state.decisions).toMatchObject([{id: 'a1', decision: 'exclude'}]);
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(button('Include')).toHaveAccessibleDescription('Not saved.');
  });

  it('Retry of a ruling a colleague made the same way meanwhile: it is theirs, and my note was not stored', async () => {
    const {state, patch} = backend({1: DIFFER, 2: DIFFER});
    state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    await userEvent.click(button('Include'));
    await screen.findByRole('button', {name: 'Retry'});
    patch('a1', {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'include', false)});
    await userEvent.click(button('Retry'));
    expect(
      await screen.findByText('A colleague settled this article the same way. Your note was not stored.'),
    ).toBeInTheDocument();
    await notSaved();
    expect(live()).toHaveTextContent('A colleague settled this article the same way.');
    expect(state.rulings).toEqual([]);
    expect(address()).toBe('second_look&article=art1');
    expect(noteField()).toHaveValue('We talked');
    // Sent again, it is a ruling of mine.
    await userEvent.click(button('Retry'));
    await waitFor(() => expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked'}]));
  });
});
