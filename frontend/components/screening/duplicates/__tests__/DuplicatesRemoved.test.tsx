/** The Removed list of the Duplicates screen, in its side panel, with Restore and its Undo. */
import {act, screen, waitFor, within} from '@testing-library/react';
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

import type {DuplicateRemovedRead} from '@/services/duplicateGroupsService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {BASE, ok, fail, PAIR, press, button, said, start} from '@/test/helpers/duplicatesView';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

const removedRecord = (id: string, over: Partial<DuplicateRemovedRead['items'][number]> = {}) => ({
  article_id: id,
  title: `Removed ${id}`,
  ingestion_source: 'PUBMED',
  kept_article_id: 'k1',
  kept_title: 'Title k1',
  rule: 'doi_title' as const,
  removed_by_name: null,
  removed_at: '2026-10-03T10:00:00Z',
  ...over,
});

/** The removed list, a `size` page at a time; a Restore takes its record out. */
function serveRemoved(items: DuplicateRemovedRead['items'], size = 50) {
  const api = {
    items,
    restored: [] as string[],
    reads: 0,
    replies: [] as (() => Response | Promise<Response>)[],
  };
  server.use(
    http.get(`${BASE}/removed`, ({request}) => {
      api.reads += 1;
      const offset = Number(new URL(request.url).searchParams.get('offset'));
      return ok({total: api.items.length, items: api.items.slice(offset, offset + size)});
    }),
    http.post(`${BASE}/restore`, async ({request}) => {
      const {article_id: id} = (await request.json()) as {article_id: string};
      api.restored.push(id);
      const reply = api.replies.shift();
      if (reply) return reply();
      api.items = api.items.filter((item) => item.article_id !== id);
      return ok({verdict_id: `back-${id}`});
    }),
  );
  return api;
}

describe('DuplicatesView: Removed', () => {
  async function open(items: DuplicateRemovedRead['items'], size?: number) {
    const {api, ...view} = await start([PAIR]);
    const removed = serveRemoved(items, size);
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    await user.click(button(/^Removed/));
    const panel = within(screen.getByRole('complementary'));
    return {api, removed, user, panel, ...view};
  }
  const restoreOf = (panel: ReturnType<typeof within>, title: string) =>
    panel.getByRole('button', {name: 'Restore', description: title});

  it('says what was removed, from where, by which rule or person, and when', async () => {
    const {panel} = await open([
      removedRecord('r1'),
      removedRecord('r2', {rule: null, removed_by_name: 'Ana', ingestion_source: 'RIS'}),
    ]);
    const [first, second] = await panel.findAllByRole('listitem');
    expect(first).toHaveTextContent('Removed r1');
    expect(first).toHaveTextContent('PubMed');
    expect(first).toHaveTextContent('Same DOI');
    expect(first).toHaveTextContent('3 Oct');
    await waitFor(() => expect(second).toHaveTextContent('Source not recorded'));
    expect(second).toHaveTextContent('Ana');
    expect(second).not.toHaveTextContent('Same DOI');
  });

  it('says when nothing is removed', async () => {
    const {panel} = await open([]);
    expect(await panel.findByText('Nothing is removed.')).toBeInTheDocument();
  });

  it('shows more, a page at a time', async () => {
    const {panel, user} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    expect(await panel.findAllByRole('listitem')).toHaveLength(2);
    await user.click(panel.getByRole('button', {name: 'Show more'}));
    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(3));
    expect(panel.queryByRole('button', {name: 'Show more'})).toBeNull();
  });

  it('Show more by keyboard: the focus goes to the first row it brought', async () => {
    const {panel, user} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    await panel.findAllByRole('listitem');
    panel.getByRole('button', {name: 'Show more'}).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(restoreOf(panel, 'Removed r3')).toHaveFocus());
  });

  it('shows a record once when a colleague removes another between two pages', async () => {
    const {panel, user, removed} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    await panel.findAllByRole('listitem');
    removed.items = [removedRecord('r0'), ...removed.items];
    await user.click(panel.getByRole('button', {name: 'Show more'}));
    expect(await panel.findByText('Removed r3')).toBeInTheDocument();
    expect(panel.getAllByText('Removed r2')).toHaveLength(1);
  });

  it('asks for nothing while another view shows, and is read again when it is back', async () => {
    const {panel, user, removed} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    press('?', {shiftKey: true});
    const before = removed.reads;
    removed.items = [removedRecord('r0'), ...removed.items];
    await user.click(button('Same article'));
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(removed.reads).toBe(before);
    await user.click(panel.getByRole('button', {name: 'Keys'}));
    await user.click(await screen.findByRole('menuitemradio', {name: 'Removed'}));
    expect(await panel.findByText('Removed r0')).toBeInTheDocument();
  });

  it('an answer by key takes the focus from a Restore that goes off to the heading', async () => {
    const {panel, api} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    let release = () => {};
    api.replies.push(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(ok({verdict_ids: ['v1'], removed: 1, remaining: []}));
        }),
    );
    restoreOf(panel, 'Removed r1').focus();
    quiet();
    press('s');
    await waitFor(() => expect(restoreOf(panel, 'Removed r1')).toBeDisabled());
    expect(panel.getByRole('heading', {name: 'Removed articles'})).toHaveFocus();
    await waitFor(() => expect(api.answers).toHaveLength(1));
    release();
    await waitFor(() => expect(restoreOf(panel, 'Removed r1')).toBeEnabled());
  });

  it('Restore is off while on its way, then focuses the next row and offers Undo in the view', async () => {
    const {panel, user, api, removed} = await open([removedRecord('r1'), removedRecord('r2')]);
    await panel.findAllByRole('listitem');
    let release!: () => void;
    removed.replies.push(
      () =>
        new Promise((resolve) => {
          release = () => {
            removed.items = removed.items.filter((item) => item.article_id !== 'r1');
            resolve(ok({verdict_id: 'back-r1'}));
          };
        }),
    );
    await user.click(restoreOf(panel, 'Removed r1'));
    expect(restoreOf(panel, 'Removed r2')).toBeDisabled();
    quiet();
    press('s');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    expect(api.answers).toHaveLength(0);
    act(() => release());

    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(1));
    await waitFor(() => expect(restoreOf(panel, 'Removed r2')).toHaveFocus());
    expect(said()).toBe('Restored');
    await user.click(panel.getByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(said()).toBe('Undone.'));
    expect(api.undos).toEqual([['back-r1']]);
    expect(panel.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('restores by keyboard, and the heading keeps the focus after the last row', async () => {
    const {panel, user} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    restoreOf(panel, 'Removed r1').focus();
    await user.keyboard('{Enter}');
    expect(await panel.findByText('Nothing is removed.')).toBeInTheDocument();
    await waitFor(() => expect(panel.getByRole('heading', {name: 'Removed articles'})).toHaveFocus());
  });

  it('a record that is not removed anymore leaves the list, said once', async () => {
    const {panel, user, removed} = await open([removedRecord('r1'), removedRecord('r2')]);
    await panel.findAllByRole('listitem');
    removed.replies.push(() => {
      removed.items = removed.items.filter((item) => item.article_id !== 'r1');
      return fail(409, 'DUPLICATE_NOT_REMOVED');
    });
    await user.click(restoreOf(panel, 'Removed r1'));
    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(1));
    expect(said()).toBe('This article is not removed anymore.');
    expect(screen.getAllByText('This article is not removed anymore.')).toHaveLength(2);
    expect(panel.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('keeps loading and failure inside the panel', async () => {
    await start([PAIR]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(
        `${BASE}/removed`,
        async () => {
          await held;
          return fail(500, 'INTERNAL_ERROR');
        },
        {once: true},
      ),
    );
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    await user.click(button(/^Removed/));
    const panel = within(screen.getByRole('complementary'));
    expect(panel.getByLabelText('Loading removed articles')).toHaveAttribute('aria-busy', 'true');
    release();
    expect(await panel.findByText('Could not load removed articles')).toBeInTheDocument();
    expect(screen.getByRole('group', {name: 'Kept, PubMed'})).toBeInTheDocument();
    serveRemoved([removedRecord('r1')]);
    await user.click(panel.getByRole('button', {name: 'Try again'}));
    expect(await panel.findByText('Removed r1')).toBeInTheDocument();
  });
});
