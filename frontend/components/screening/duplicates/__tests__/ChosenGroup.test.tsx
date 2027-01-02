/** The articles a person selected in a list, compared as one group. Real English copy; MSW for the API. */
import {act, screen, waitFor} from '@testing-library/react';
import {http} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({
  useProjectMembers: () => ({data: [{user_id: 'u1', user_full_name: 'Ana'}]}),
}));

import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {group, groupCopy} from '@/test/helpers/duplicateGroups';
import {BASE, button, check, fail, ok, press, said, serve, show, tick} from '@/test/helpers/duplicatesView';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';
import type {DuplicateGroupRead} from '@/services/duplicateGroupsService';

settleRequestsBetweenTests();
stopAnswerClock();

const ADDRESS = {
  pathname: '/projects/p1',
  search: '?tab=screening&screeningTab=duplicates&compare=k1,a1',
  state: {returnTo: '/projects/p1?tab=articles'},
};
const heading = () => screen.findByRole('heading', {level: 2, name: 'Articles you selected'});

/** `read` answers the read of the selected articles. */
function serveChosen(read: () => Response | Promise<Response>) {
  const api = serve([]);
  const asked: string[][] = [];
  server.use(
    http.get(`${BASE}/groups`, ({request}) => {
      asked.push(new URL(request.url).searchParams.getAll('chosen'));
      return read();
    }),
  );
  return {api, asked};
}

async function startChosen(chosen: DuplicateGroupRead) {
  const served = serveChosen(() => ok({total: 1, offset: 0, groups: [chosen]}));
  show(check(), ADDRESS);
  await screen.findByRole('group', {name: /^Kept/});
  quiet();
  return served;
}

describe('DuplicatesView: articles a person selected', () => {
  it('asks the same question, with no other group to move to and nothing stored', async () => {
    const {api, asked} = await startChosen(group('k1', ['a1']));
    await heading();
    expect(screen.getByText('Is this the same article twice? The copy marked Kept stays.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Next group'})).toBeNull();
    expect(asked[0]).toEqual(['k1', 'a1']);
    expect(api.answers).toEqual([]);
  });

  it('S sends them by name, leads back to the list, and U shows them again', async () => {
    const {api} = await startChosen(group('k1', ['a1']));
    press('s');
    expect(await screen.findByText('Your answer is saved.')).toBeInTheDocument();
    expect(api.answers).toEqual([
      {version: 'v-k1', kept_article_id: 'k1', same: ['a1'], different: [], chosen: ['k1', 'a1']},
    ]);
    expect(said()).toBe('1 removed.');
    press('u');
    expect(await screen.findByRole('group', {name: /^Kept/})).toBeInTheDocument();
    expect(api.undos).toEqual([['v1']]);
    quiet();
    press('s');
    await screen.findByText('Your answer is saved.');
    button(/^Back to the list/).click();
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('?tab=articles'));
  });

  it('once answered they are not asked for again; Undo waits for them, and never says that they cannot be compared', async () => {
    let gate: Promise<void> | null = null;
    let isBack = () => {};
    const chosen = group('k1', ['a1']);
    const {api, asked} = serveChosen(async () => {
      // Removed by the answer until it is taken back.
      if (api.answers.length > api.undos.length) return fail(409, 'ARTICLE_REMOVED_DUPLICATE');
      if (gate) await gate;
      return ok({total: 1, offset: 0, groups: [chosen]});
    });
    show(check(), ADDRESS);
    await screen.findByRole('group', {name: /^Kept/});
    quiet();
    press('s');
    await screen.findByText('Your answer is saved.');
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(asked).toHaveLength(1);

    gate = new Promise((done) => (isBack = done));
    press('u');
    await waitFor(() => expect(api.undos).toHaveLength(1));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryByText('These articles cannot be compared')).toBeNull();
    isBack();
    expect(await screen.findByRole('group', {name: /^Kept/})).toBeInTheDocument();
  });

  it('says of no copy that it is asked next: an unticked one is not', async () => {
    const apart = groupCopy('b1', {told_apart: {by_name: null, at: '2026-11-03T10:00:00Z'}});
    await startChosen(group('k1', ['a1', apart]));
    expect(tick(3)).not.toBeChecked();
    expect(button('Same article: remove 1')).toBeEnabled();
  });

  it.each([
    ['already removed', () => fail(409, 'ARTICLE_REMOVED_DUPLICATE'), 'One of these articles was already removed as a duplicate.'],
    ['gone', () => fail(404, 'NOT_FOUND'), 'One of these articles is no longer in the project.'],
  ])('with one that is %s it says so, and offers no retry', async (_, read, text) => {
    serveChosen(read);
    show(check(), ADDRESS);
    expect(await screen.findByText('These articles cannot be compared')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /try again|retry/i})).toBeNull();
  });
});
