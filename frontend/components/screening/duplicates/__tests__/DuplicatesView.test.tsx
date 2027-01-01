/**
 * The Duplicates screen: one group at a time, answered by key or button. Real English
 * copy; MSW for the API. Sizes and scrolling need a layout, so the E2E checks them.
 */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({
  useProjectMembers: () => ({data: [{user_id: 'u1', user_full_name: 'Ana'}]}),
}));

import {config, MANAGER, records, row} from '@/components/screening/__tests__/screening.fixtures';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {group, groupCopy} from '@/test/helpers/duplicateGroups';
import {BASE, ok, fail, PAIR, THREE, LAST, check, press, place, onGroup, button, said, tick, cover, start, serve, serveSources, show} from '@/test/helpers/duplicatesView';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

describe('DuplicatesView: a pair', () => {
  it('asks one question, with Different on the left and Same article on the right, both neutral', async () => {
    await start([PAIR]);
    expect(screen.getByText('Is this the same article twice? The copy marked Kept stays.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const [different, same] = [button('Different'), button('Same article')];
    expect(different.compareDocumentPosition(same)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(different.className).toContain('border-input bg-background');
    expect(same.className).toContain('border-input bg-background');
  });

  it('S removes the copy, says so once and shows the next group', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    expect(api.answers).toEqual([{version: 'v-k1', kept_article_id: 'k1', same: ['a1'], different: []}]);
    expect(said()).toBe('1 removed. Next: Title k3, 2 copies.');
    expect(screen.getByRole('group', {name: 'Kept, PubMed'})).toBeInTheDocument();
  });

  it('D sets the copy apart', async () => {
    const {api} = await start([PAIR]);
    press('d');
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(api.answers[0]).toMatchObject({same: [], different: ['a1']});
    expect(screen.queryByRole('button', {name: 'Different'})).toBeNull();
    // The last answer can still be taken back.
    expect(button('Undo')).toBeEnabled();
  });

  it('says that it looks like a removed record, though a pair has no ticks', async () => {
    const through = {article_id: 'x', title: 'Old copy', removed: true};
    await start([group('k1', [groupCopy('a1', {direct: false, joined_through: through})])]);
    expect(screen.getByText("Looks like 'Old copy', already removed, not like the kept one")).toBeInTheDocument();
  });
});

describe('DuplicatesView: with none left to compare', () => {
  const FULL = {phase: 'full_text' as const};
  it.each([
    ['title and abstract first', [row()], [row(FULL)], 'Go to Title & abstract', 'title_abstract'],
    ['full text, when only that has records left', [], [row(FULL)], 'Go to Full text', 'full_text'],
  ])('one button leads to %s; nothing goes there by itself, and Undo stays', async (_, titles, texts, name, view) => {
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/config', () => ok(config({...MANAGER, full_text_reviewer_count: 1}))),
      http.get('*/api/v1/projects/:projectId/screening/records', ({request}) =>
        ok(new URL(request.url).searchParams.get('phase') === 'full_text' ? records(texts, 'full_text') : records(titles)),
      ),
    );
    await start([PAIR]);
    press('d');
    const next = await screen.findByRole('button', {name});
    expect(button('Undo')).toBeEnabled();
    expect(screen.getByTestId('address')).toBeEmptyDOMElement();
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, {key: 'Enter'});
    expect(screen.getByTestId('address')).toHaveTextContent(`?screeningTab=${view}`);
    expect(next).toBeInTheDocument();
  });

  it('with nothing left to screen there is no button', async () => {
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/config', () => ok(config(MANAGER))),
      http.get('*/api/v1/projects/:projectId/screening/records', () => ok(records([]))),
    );
    await start([PAIR]);
    press('d');
    await screen.findByText('No duplicates to compare.');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('button', {name: /^Go to/})).toBeNull();
  });
});

describe('DuplicatesView: three or more', () => {
  it('starts with the direct copies ticked, says why another is not, and names every tick', async () => {
    await start([THREE]);
    expect(screen.getByText('Which of these are copies of the kept article?')).toBeInTheDocument();
    expect(tick(2)).toBeChecked();
    expect(tick(3)).not.toBeChecked();
    expect(tick(3)).toHaveAccessibleDescription('Looks like copy 2, not like the kept one');
    // Said once: the tick carries it.
    expect(screen.getByRole('group', {name: /^Copy 3/})).not.toHaveAttribute('aria-describedby');
    expect(button('Same article: remove 1. 1 more to compare')).toBeEnabled();
    expect(button('None is the same')).toBeEnabled();
  });

  it('a digit ticks its copy, and S sends what is ticked and what was unticked by hand', async () => {
    const {api} = await start([THREE]);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    press('3');
    expect(tick(3)).toBeChecked();
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('group', {name: 'Copy 3, PubMed'}));
    // A copy taller than the window is "in view" with its tick above it.
    expect(scrolled.mock.contexts[1]).toBe(tick(3));
    press('2');
    press('2', {repeat: true});
    press('9');
    expect(tick(2)).not.toBeChecked();
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    expect(api.answers[0]).toMatchObject({same: ['c2'], different: ['b2']});
  });

  it('scrolls to a tick the keyboard reaches, never under a finger that presses it', async () => {
    await start([THREE]);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const user = userEvent.setup();
    await user.click(tick(3));
    expect(tick(3)).toHaveFocus();
    expect(tick(3)).toBeChecked();
    expect(scrolled).not.toHaveBeenCalled();
    await user.tab({shift: true});
    expect(tick(2)).toHaveFocus();
    expect(scrolled.mock.contexts).toContain(tick(2));
  });

  it('S is off with nothing ticked, by key too', async () => {
    const {api} = await start([THREE]);
    press('2');
    expect(button('Same article')).toBeDisabled();
    press('s');
    press('d');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    expect(api.answers[0]).toMatchObject({same: [], different: ['b2', 'c2']});
  });

  it('keeps the ticks through a refetch of the same version, and drops them with the group', async () => {
    const {api, queryClient} = await start([THREE, LAST]);
    press('3');
    const before = api.reads;
    await act(() => invalidateScreening(queryClient, 'p1'));
    await waitFor(() => expect(api.reads).toBeGreaterThan(before));
    expect(tick(3)).toBeChecked();

    press('j');
    await onGroup(2, 2);
    press('k');
    await onGroup(1, 2);
    expect(tick(3)).not.toBeChecked();
  });

  it('shows work, an earlier answer of mine, and what is asked next', async () => {
    const mine = {at: '2026-11-03T12:00:00Z', by_name: 'Ana'};
    await start([
      {
        ...group('k2', [
          groupCopy('b2', {told_apart: mine, work: 'full_text'}),
          groupCopy('c2', {selected: true, in_study: true}),
        ]),
        more: 10,
      },
    ]);
    const second = within(screen.getByRole('group', {name: 'Copy 2, PubMed'}));
    expect(second.getByText('You said different on 3 Nov')).toBeInTheDocument();
    expect(second.getByText('Has full-text answers')).toBeInTheDocument();
    const third = within(screen.getByRole('group', {name: 'Copy 3, PubMed'}));
    expect(third.getByText('Selected outside this review')).toBeInTheDocument();
    expect(third.getByText('In a study')).toBeInTheDocument();
    expect(screen.getByText('10 more copies are asked next.')).toBeInTheDocument();
  });
});

describe('DuplicatesView: the copies', () => {
  it('names each value by its field, and folds an equal row into one line', async () => {
    await start([PAIR]);
    const copy = within(await screen.findByRole('group', {name: 'Copy 2, Source not recorded'}));
    expect(copy.getAllByRole('term').map((node) => node.textContent)).toEqual(['Title', 'DOI', 'Source']);
    expect(copy.getAllByRole('definition').map((node) => node.textContent)).toEqual(['Title a1', '10.1/x', 'Source not recorded']);
    const kept = within(screen.getByRole('group', {name: 'Kept, PubMed'}));
    expect(kept.getAllByRole('definition').map((node) => node.textContent)).toEqual(['Title k1', 'None', 'PubMed']);
    expect(within(screen.getByRole('list', {name: 'The same in all copies'})).getByText('Lancet')).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Copies to compare'})).toHaveAttribute('tabindex', '0');
  });

  it('tells two files apart by the source each was named with', async () => {
    const files = group('k4', [groupCopy('a4', {ingestion_source: 'RIS'})]);
    files.copies[0].ingestion_source = 'RIS';
    serve([files]);
    serveSources([{source: 'embase', label: null, article_ids: ['k4']}]);
    show();
    expect(await screen.findByRole('group', {name: 'Kept, Embase'})).toBeInTheDocument();
    const copy = within(screen.getByRole('group', {name: 'Copy 2, Source not recorded'}));
    expect(copy.getAllByRole('term').map((node) => node.textContent)).toContain('Source');
  });

  it('under 800, a card shows only its own differing rows, and nothing scrolls sideways', async () => {
    cover();
    await start([group('k2', [groupCopy('b2', {title: 'Title k2', doi: '10.1/x'}), groupCopy('c2', {title: 'Title k2', pmid: '7'})])]);
    const terms = (name: string) =>
      within(screen.getByRole('group', {name})).getAllByRole('term').map((node) => node.textContent);
    expect(terms('Kept, PubMed')).toEqual(['DOI', 'PMID']);
    expect(terms('Copy 2, PubMed')).toEqual(['DOI']);
    expect(terms('Copy 3, PubMed')).toEqual(['PMID']);
    expect(screen.queryByRole('region', {name: 'Copies to compare'})).toBeNull();
  });
});

describe('DuplicatesView: the Same button', () => {
  it('keeps its whole name, and a narrow bar shows above it what does not fit', async () => {
    await start([THREE]);
    const same = within(button('Same article: remove 1. 1 more to compare'));
    expect(same.getByText('. 1 more to compare')).toHaveClass('hidden', '@[36rem]/answers:inline');
    expect(screen.getByText('1 more to compare')).toHaveClass('@[36rem]/answers:hidden');
  });
});

describe('DuplicatesView: how a copy matches', () => {
  it.each([
    ['translated_title', 'The translated title is the same'],
    ['a_label_of_a_newer_server', 'This may be a copy of the kept one'],
  ])('%s: says it once, on the copy, without a number', async (match_label, words) => {
    await start([group('k', [groupCopy('a', {match_label})])]);
    expect(screen.getAllByText(words)).toHaveLength(1);
    // A pair has no tick to carry it.
    expect(screen.getByRole('group', {name: /^Copy 2/})).toHaveAccessibleDescription(words);
    expect(document.body.textContent).not.toMatch(/\d\s*%/);
    expect(document.body.textContent).not.toContain(match_label);
    expect(button('Same article')).toBeEnabled();
  });

  it('a ruling that the copy is different is said instead', async () => {
    const told_apart = {at: '2026-11-03T12:00:00Z', by_name: 'Bea'};
    await start([group('k', [groupCopy('a', {match_label: 'translated_title', told_apart})])]);
    expect(screen.getByText('Bea said different on 3 Nov')).toBeInTheDocument();
    expect(screen.queryByText('The translated title is the same')).toBeNull();
  });
});

describe('DuplicatesView: one press, one group', () => {
  it('a double S answers one group, with the call open and after it returned', async () => {
    const {api} = await start([PAIR, LAST]);
    let release = () => {};
    api.replies.push(
      () =>
        new Promise<Response>((resolve) => {
          release = () => {
            api.groups = [LAST];
            resolve(ok({verdict_ids: ['v1'], removed: 1, remaining: []}));
          };
        }),
    );
    press('s');
    press('s');
    await waitFor(() => expect(button('Same article')).toBeDisabled());
    quiet();
    press('s');
    press('d');
    // Neither moves nor takes back while it is being saved.
    press('j');
    press('u');
    expect(screen.getByRole('heading', {level: 2})).toHaveTextContent('Group 1 of 2');
    expect(button('Next group')).toBeDisabled();
    await waitFor(() => expect(api.answers).toHaveLength(1));
    release();
    await onGroup(1, 1);
    await waitFor(() => expect(button('Same article')).toBeEnabled());
    press('s');
    fireEvent.click(button('Same article'));
    fireEvent.click(button('Different'));
    expect(api.answers).toHaveLength(1);
    quiet();
    press('s', {repeat: true});
    expect(api.answers).toHaveLength(1);
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(2));
  });

  it('a double click answers one group', async () => {
    const {api} = await start([PAIR, LAST]);
    await userEvent.setup().dblClick(button('Same article'));
    await onGroup(1, 1);
    expect(api.answers).toHaveLength(1);
  });

  it('the next group shows from its top, and a refetch leaves the scroll alone', async () => {
    const {api, queryClient} = await start([PAIR, LAST]);
    const scroller = screen.getByRole('heading', {level: 2}).closest('.overflow-y-auto') as HTMLElement;
    scroller.scrollTop = 300;
    const before = api.reads;
    await act(() => invalidateScreening(queryClient, 'p1'));
    await waitFor(() => expect(api.reads).toBeGreaterThan(before));
    expect(scroller.scrollTop).toBe(300);
    press('s');
    await onGroup(1, 1);
    expect(scroller.scrollTop).toBe(0);
  });

  it('the focus goes to the heading with an answer by button', async () => {
    await start([PAIR, LAST]);
    await userEvent.setup().click(button('Different'));
    expect(await onGroup(1, 1)).toHaveFocus();
    expect(said()).toBe('Saved. Next: Title k3, 2 copies.');
  });
});

describe('DuplicatesView: Undo and moving', () => {
  it('U takes the last answer back and shows its group', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Undo')).toBeEnabled());
    api.groups = [LAST, PAIR];
    press('u');
    await onGroup(2, 2);
    expect(api.undos).toEqual([['v1']]);
    expect(said()).toBe('Undone.');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('offers no Undo when nothing new was said', async () => {
    const {api} = await start([PAIR, LAST]);
    api.replies.push(() => {
      api.groups = [LAST];
      return ok({verdict_ids: [], removed: 0, remaining: []});
    });
    press('d');
    await onGroup(1, 1);
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('says that an Undo is closed, and stops offering it', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Undo')).toBeEnabled());
    server.use(http.post(`${BASE}/undo`, () => fail(409, 'DUPLICATE_UNDO_CLOSED')));
    await userEvent.setup().click(button('Undo'));
    await waitFor(() => expect(said()).toBe('This can no longer be undone: something changed since.'));
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
    expect(api.undos).toEqual([]);
  });

  it('opens at the group of ?article=, and at the first for an unknown one', async () => {
    await start([PAIR, THREE], '/projects/p1?article=c2');
    expect(await onGroup(2, 2)).toBeInTheDocument();
    expect(button('Next group')).toBeDisabled();
    await userEvent.setup().click(button('Previous group'));
    await onGroup(1, 2);
  });

  it('falls to the first group for an unknown ?article=', async () => {
    await start([PAIR, THREE], '/projects/p1?article=gone');
    await onGroup(1, 2);
  });
});

describe('DuplicatesView: refusals', () => {
  it('a changed group saves nothing, is said once, and the new one shows', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(() => {
      api.groups = [{...THREE, copies: [PAIR.copies[0], ...THREE.copies.slice(1)]}];
      return fail(409, 'DUPLICATE_GROUP_CHANGED');
    });
    press('s');
    expect(await screen.findByText('Which of these are copies of the kept article?')).toBeInTheDocument();
    expect(said()).toBe('This group changed. Nothing was saved.');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  const confirmCopy = (id: string, over = {}) => ({
    article_id: id,
    title: `Title ${id}`,
    work: null,
    selected: false,
    in_study: false,
    ...over,
  });
  const needed = (copies: unknown[], kept_may_leave = false) => () =>
    fail(409, 'DUPLICATE_CONFIRM_NEEDED', {copies, kept_may_leave});

  it('asks before data leaves, and sends exactly the listed records', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(
      needed([confirmCopy('k1', {work: 'extraction'}), confirmCopy('a1', {selected: true, in_study: true})], true),
    );
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Title a1')).toBeInTheDocument();
    expect(dialog.getByText('Selected outside this review, part of a study')).toBeInTheDocument();
    expect(dialog.getByText('Their data stays.')).toBeInTheDocument();
    expect(dialog.getByText('Title k1')).toBeInTheDocument();
    expect(
      dialog.getByText('The kept article may wait under To resolve and leave the included list until it is settled.'),
    ).toBeInTheDocument();
    quiet();
    press('d');
    expect(api.answers).toHaveLength(1);

    await userEvent.setup().click(dialog.getByRole('button', {name: 'Same article'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.answers[1]).toEqual({...api.answers[0], confirmed: ['k1', 'a1']});
  });

  it('counts every record it removes, not only the listed ones', async () => {
    const {api} = await start([group('k4', ['b4', 'c4', 'd4'])]);
    api.replies.push(needed([confirmCopy('b4', {selected: true})]));
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('button', {name: 'Same article: remove 3'})).toBeInTheDocument();
  });

  it('Cancel saves nothing and keeps the group', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([confirmCopy('a1', {work: 'full_text'})]));
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.answers).toHaveLength(1);
    expect(screen.getByRole('heading', {level: 2})).toHaveFocus();
  });

  it('an empty list means that nothing needs confirming any more: it is sent again by itself', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([confirmCopy('a1', {work: 'full_text'})]), needed([]));
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Same article'}));
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(api.answers.map((body) => body.confirmed)).toEqual([undefined, ['a1'], []]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not send an empty confirmation twice', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([]), needed([]));
    press('s');
    await waitFor(() => expect(said()).toBe('Confirm what this removes, then answer again.'));
    expect(api.answers).toHaveLength(1);
  });

  it('a failure keeps the group and the Undo of the answer before', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Same article')).toBeEnabled());
    quiet();
    api.replies.push(() => fail(500, 'INTERNAL_ERROR'));
    press('s');
    await waitFor(() => expect(said()).toBe('Something went wrong. Try again.'));
    expect(button('Undo')).toBeEnabled();
    expect(screen.getByRole('heading', {level: 2})).toHaveTextContent('Group 1 of 1');
  });
});

describe('DuplicatesView: the panel', () => {
  it('Keys open pauses the keys, not the buttons', async () => {
    const {api} = await start([THREE, LAST]);
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    press('3');
    expect(tick(3)).toBeChecked();
    await user.click(button(/^Keys/));
    expect(screen.getByText('Answer keys wait while Keys is open. Esc closes it.')).toBeInTheDocument();
    press('3');
    press('s');
    press('j');
    expect(tick(3)).toBeChecked();
    expect(api.answers).toHaveLength(0);
    await user.click(button('Same article: remove 2'));
    await onGroup(1, 1);
    expect(api.answers).toHaveLength(1);
  });

  it('any view that covers the page pauses the keys', async () => {
    cover();
    const {api} = await start([PAIR]);
    await userEvent.setup().click(button('Toggle side panel'));
    press('d');
    press('Escape');
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    // The D pressed under the panel would have come first.
    expect(api.answers[0]).toMatchObject({same: ['a1'], different: []});
  });
});

describe('DuplicatesView: states', () => {
  const EMPTY = 'No duplicates to compare.';

  it.each([
    ['running', check({status: 'running', finished_at: null}), 'Checking 8 articles for duplicates.', false],
    ['failed', check({status: 'failed'}), 'The duplicate check did not finish.', false],
    ['never', check({status: 'never', finished_at: null}, {requestFailed: true}), 'The duplicate check did not finish.', false],
    ['unreadable', check(null, {stopped: true}), 'Could not read the duplicate check.', false],
    ['done', check(), EMPTY, true],
    ['of no records, not yet run', check({status: 'pending', finished_at: null, records: 0}), EMPTY, true],
  ])('with no groups and a check %s', async (_name, state, text, empty) => {
    const api = serve([]);
    show(state);
    await waitFor(() => expect(api.reads).toBe(1));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Loading duplicates')).toBeNull());
    expect(screen.queryByText(EMPTY) !== null).toBe(empty);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('shows the line of a check above the group', async () => {
    serve([PAIR]);
    show(check({status: 'running', finished_at: null}));
    await place();
    expect(screen.getByText('Checking 8 articles for duplicates.')).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('keeps one status region through loading, a failed list and Retry', async () => {
    serve([PAIR]);
    server.use(http.get(`${BASE}/groups`, () => fail(404, 'NOT_FOUND'), {once: true}));
    show();
    const region = screen.getByRole('status');
    expect(screen.getByLabelText('Loading duplicates')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByText('Could not load duplicates')).toBeInTheDocument();
    expect(button('Toggle side panel')).toBeInTheDocument();
    await userEvent.setup().click(button('Try again'));
    await place();
    expect(screen.getByRole('status')).toBe(region);
  });

  it('is still read while a panel view covers the page', async () => {
    cover();
    serve([PAIR]);
    const {rerender} = show(check({status: 'running', finished_at: null}));
    await place();
    await userEvent.setup().click(button('Toggle side panel'));
    expect(document.querySelector('main')).toHaveAttribute('inert');
    rerender(check());
    expect(said()).toBe('Check finished. 1 group to compare.');
    expect(screen.getByRole('status').closest('[inert]')).toBeNull();
  });

  it('says that a check ended', async () => {
    serve([PAIR]);
    const {rerender} = show(check({status: 'running', finished_at: null}));
    await place();
    rerender(check());
    expect(said()).toBe('Check finished. 1 group to compare.');
  });
});

describe('DuplicatesView: ?', () => {
  it('opens Keys, which lists what the page binds', async () => {
    await start([PAIR]);
    press('?', {shiftKey: true});
    const panel = within(screen.getByRole('complementary'));
    expect(panel.getByText('Show the keys')).toBeInTheDocument();
    // A key hint hides on touch; here the keys are the content.
    const keys = [...screen.getByRole('complementary').querySelectorAll('dl kbd')];
    expect(keys.map((key) => key.textContent)).toEqual(['S', 'D', '2', '9', 'U', 'J', 'K', '?']);
    for (const key of keys) expect(key).not.toHaveClass('[@media(pointer:coarse)]:hidden');
    expect(screen.getByText('Answer keys wait while Keys is open. Esc closes it.')).toBeInTheDocument();
  });
});
