/**
 * A record opened from a list, when what stands under the person changes: a colleague settles it
 * meanwhile, what had the focus goes, the person leaves, or the record is not there. The rest is in `OpenedRecord.test.tsx`.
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
import {held} from '@/test/helpers/held';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {
  ONE,
  TWO,
  outcome,
  backend,
  offline,
  signOut,
  client,
  mount,
  reading,
  notSaved,
  key,
  button,
  answers,
  live,
  address,
  noteField,
  CHANGEABLE,
  DIFFER,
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

describe('OpenedRecord: a colleague settles the record differently meanwhile', () => {
  const SAID = 'A colleague settled this article as Exclude meanwhile.';
  const theirs = {status: 'decided', ruling_id: 'r9', outcome: outcome('arbitrated', 'exclude')} as const;

  it.each(['the first try', 'Retry'])('%s does not override it: how it was settled shows, and the choice and note stay', async (sent) => {
    const {state, patch} = backend({1: DIFFER, 2: DIFFER});
    if (sent === 'Retry') state.refusals = [offline];
    mount(TWO, 'second_look&article=art1');
    const heading = await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(noteField(), 'We talked');
    act(() => noteField().blur());
    if (sent === 'Retry') {
      await userEvent.click(button('Include'));
      await notSaved();
    }
    patch('a1', theirs);
    await userEvent.click(button(sent === 'Retry' ? 'Retry' : 'Include'));

    expect(await screen.findByText(SAID)).toBeInTheDocument();
    await notSaved(() => heading);
    expect(live()).toHaveTextContent(SAID);
    expect(state.rulings).toEqual([]);
    expect(address()).toBe('second_look&article=art1');
    expect(answers()).toEqual(['Keep Exclude', 'Change to Maybe', 'Change to Include']);
    expect(button('Change to Include')).toHaveAccessibleDescription('Not saved.');
    expect(noteField()).toHaveValue('We talked');
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();

    // Decided again with theirs in view.
    await userEvent.click(button('Change to Include'));
    await waitFor(() =>
      expect(state.rulings).toMatchObject([{decision: 'include', rationale: 'We talked', seen_ruling_id: 'r9'}]),
    );
  });

  it('…and Keep takes theirs, and sends nothing', async () => {
    const {state, patch} = backend({1: DIFFER});
    mount(TWO, 'second_look&article=art1');
    const heading = await reading('Barros');
    patch('a1', theirs);
    await userEvent.click(button('Include'));
    await screen.findByText(SAID);
    await notSaved(() => heading);
    await userEvent.click(screen.getByRole('button', {name: /^Keep Exclude/}));
    await waitFor(() => expect(address()).toBe('second_look'));
    expect(state.rulings).toEqual([]);
  });

  it('a ruling that had to wait for another answer is sent as it was given, though the list was read since', async () => {
    const {state, patch} = backend({1: {}, 2: DIFFER, 3: {}});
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
    await userEvent.click(button('Retry')); // the other record's
    await screen.findByText('Another answer had to be saved first. Send this one again.');
    patch('a2', theirs);
    await act(() => client.invalidateQueries());
    await screen.findByRole('button', {name: /^Keep Exclude/});
    await userEvent.click(button('Retry'));
    expect(await screen.findByText(SAID)).toBeInTheDocument();
    expect(state.rulings).toEqual([]);
  });
});

describe('The focus never falls to the body', () => {
  it('the list opened with nothing in focus: its heading, with no frame', async () => {
    backend({1: CHANGEABLE});
    mount(ONE, 'title_abstract');
    const heading = await screen.findByRole('heading', {name: 'You are done'});
    expect(heading).toHaveFocus();
    expect(heading).toHaveClass('outline-hidden');
    expect(heading.className).not.toMatch(/focus(-visible)?:/);
  });

  it('the last record under To resolve is settled: its heading', async () => {
    backend({1: DIFFER});
    mount(TWO, 'second_look');
    await userEvent.click(await screen.findByRole('button', {name: 'Barros title'}));
    await reading('Barros');
    key('i');
    await screen.findByRole('heading', {name: 'Nothing to resolve'});
    expect(screen.getByRole('heading', {name: 'Nothing to resolve'})).toHaveFocus();
  });

  it('the focused row leaves the list: its heading', async () => {
    const {patch} = backend({1: DIFFER, 2: DIFFER});
    mount(TWO, 'second_look');
    const row = await screen.findByRole('button', {name: 'Costa title'});
    act(() => row.focus());
    patch('a2', {status: 'decided', can_resolve: true, outcome: outcome('arbitrated', 'include')});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(screen.getByRole('heading', {name: '1 to resolve'})).toHaveFocus();
  });

  it('…but one that nobody was in takes no focus', async () => {
    const {patch} = backend({1: DIFFER, 2: DIFFER});
    mount(TWO, 'second_look');
    const row = await screen.findByRole('button', {name: 'Costa title'});
    act(() => row.focus());
    act(() => row.blur());
    patch('a2', {status: 'decided', can_resolve: true, outcome: outcome('arbitrated', 'include')});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(document.body).toHaveFocus();
  });
});

describe('OpenedRecord: a record that is not there', () => {
  const GONE = 'That article is no longer here, or you may not open it.';
  const PLACES = [
    ['title_abstract&article=', 'title_abstract'],
    ['second_look&article=', 'second_look'],
    ['title_abstract&show=all&article=', 'title_abstract&show=all'],
  ];
  const CASES = PLACES.flatMap(([path, back]) =>
    ([null, 403, 404] as const).map((status) => [path, status ?? 'not in the read', back, status] as const),
  );
  it.each(CASES)('%s (%s) goes back with one sentence', async (path, _case, back, status) => {
    const {state} = backend({1: CHANGEABLE});
    state.unreadable = status;
    mount(ONE, `${path}${status ? 'art1' : 'nobody'}`);
    await waitFor(() => expect(address()).toBe(back));
    expect(await within(screen.getByRole('main')).findAllByText(GONE)).toHaveLength(1);
    expect(live()).toHaveTextContent(GONE);
  });

  it('…also to the queue, until the next step there, and to the home when nothing is left to read', async () => {
    backend({1: {}, 2: {}});
    mount(ONE, 'title_abstract&read=1&article=nobody');
    await waitFor(() => expect(address()).toBe('title_abstract&read=1'));
    await reading('Barros');
    expect(within(screen.getByRole('main')).getByText(GONE)).toBeInTheDocument();
    key('j');
    await reading('Costa');
    expect(within(screen.getByRole('main')).queryByText(GONE)).toBeNull();
    cleanup();
    clearAnswerQueues();

    backend({1: CHANGEABLE});
    mount(ONE, 'title_abstract&read=1&article=nobody');
    await waitFor(() => expect(address()).toBe('title_abstract'));
    expect(await within(screen.getByRole('main')).findByText(GONE)).toBeInTheDocument();
  });
});

describe('OpenedRecord: the person leaves while it is saved', () => {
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
});
