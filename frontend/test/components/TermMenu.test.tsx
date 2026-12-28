/** The one menu of a term: how it is matched, its heading's options and its removal. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  DOCUMENT_PATH,
  renderSearch,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  termAction,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import type {BlocksStrategy, Term} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts, patchStrategyDraft} from '@/stores/strategyDrafts';

const MESH_HEADING = '*/api/v1/projects/:projectId/search-strategy/mesh/heading';
const HEART: Term = {kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower: true};
const COARSE = '[@media(pointer:coarse)]:min-h-11';

async function start(...terms: Term[]) {
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(blocksStrategy(...terms)));
  renderSearch(STRATEGY_PATH);
  await screen.findByRole('group', {name: 'Population'});
  return api;
}

/** MeSH's answer for one heading; answers what was asked. */
function serveHeading(synonyms: string[]) {
  const asked: unknown[] = [];
  server.use(
    http.post(MESH_HEADING, async ({request}) => {
      asked.push(await request.json());
      return HttpResponse.json({ok: true, data: {descriptor: 'D006333', heading: 'Heart Failure', synonyms}});
    }),
  );
  return asked;
}

const group = () => within(screen.getByRole('group', {name: 'Population'}));
const box = () => group().getByRole('textbox', {name: 'Add a term'});
const trigger = (term: string) => screen.getByRole('button', {name: `Options for ${term}`});
const row = () => within(group().getByRole('listitem'));
const open = (term: string) => userEvent.click(trigger(term));

type Api = ReturnType<typeof serveStrategy>;
const terms = (api: Api) => (api.puts.at(-1)?.document as BlocksStrategy | undefined)?.concepts[0].terms;
const saved = (api: Api, expected: object[]) => waitFor(() => expect(terms(api)).toEqual(expected), {timeout: 3000});
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

afterEach(() => {
  // Else the page saves what is left as it goes, and the next test's server gets it.
  act(() => clearAllStrategyDrafts());
});

describe('TermMenu', () => {
  it('a phrase is switched to nearby words and back', async () => {
    const api = await start(word('heart failure'));
    await termAction('heart failure', 'Nearby words');
    await saved(api, [{kind: 'nearby', text: 'heart failure'}]);
    expect(row().getByText('Nearby words')).toBeInTheDocument();
    expect(trigger('heart failure')).toHaveFocus();
    await open('heart failure');
    expect(screen.getByRole('menuitemradio', {name: 'Nearby words'})).toBeChecked();
    await userEvent.click(screen.getByRole('menuitemradio', {name: 'Exact phrase'}));
    await saved(api, [word('heart failure')]);
    expect(row().getByText('Title or abstract')).toBeInTheDocument();
  });

  it.each([
    ['one word', word('sepsis'), 'sepsis'],
    ['a wildcard', word('heart fail*'), 'heart fail*'],
    ['a heading', HEART, 'Heart Failure'],
  ] as const)('%s offers no nearby words', async (_, term, text) => {
    await start(term);
    await open(text);
    expect(screen.getByRole('menuitem', {name: 'Remove'})).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
  });

  it('narrower headings go off and on', async () => {
    const api = await start(HEART);
    expect(row().getByText('With narrower headings')).toBeInTheDocument();
    await termAction('Heart Failure', 'With narrower headings');
    await saved(api, [{...HEART, narrower: false}]);
    expect(row().getByText('Without narrower headings')).toBeInTheDocument();
    await open('Heart Failure');
    const item = screen.getByRole('menuitemcheckbox', {name: 'With narrower headings'});
    expect(item).not.toBeChecked();
    await userEvent.click(item);
    await saved(api, [HEART]);
  });

  it('synonyms of a heading already there show under the box', async () => {
    const asked = serveHeading(['Cardiac Failure', 'Myocardial Failure']);
    await start(HEART);
    await userEvent.type(box(), 'half a te');
    await termAction('Heart Failure', 'Synonyms from MeSH');
    expect(await group().findByRole('button', {name: 'Add Cardiac Failure'})).toBeInTheDocument();
    expect(group().getByText('Other names of Heart Failure are under Add a term.')).toHaveAttribute('role', 'status');
    expect(asked).toEqual([{heading: 'Heart Failure'}]);
    expect(box()).toHaveValue('half a te');
    expect(trigger('Heart Failure')).toHaveFocus();
    await userEvent.click(group().getByRole('button', {name: 'Dismiss'}));
    expect(group().queryByRole('button', {name: 'Add Cardiac Failure'})).toBeNull();
    expect(group().queryByText(/Other names of/)).toBeNull();
    expect(box()).toHaveFocus();
  });

  it('no other name to add is said', async () => {
    serveHeading(['Cardiac Failure']);
    await start(HEART, word('cardiac failure'));
    await termAction('Heart Failure', 'Synonyms from MeSH');
    expect(await group().findByText('MeSH gives no other name to add.')).toBeInTheDocument();
    expect(group().queryByRole('button', {name: 'Dismiss'})).toBeNull();
  });

  it('after the last name is added, MeSH has no other to give', async () => {
    serveHeading(['Cardiac Failure']);
    await start(HEART);
    await termAction('Heart Failure', 'Synonyms from MeSH');
    await userEvent.click(await group().findByRole('button', {name: 'Add Cardiac Failure'}));
    expect(group().getByText('MeSH gives no other name to add.')).toHaveAttribute('role', 'status');
    expect(group().queryByRole('button', {name: 'Dismiss'})).toBeNull();
    expect(box()).toHaveFocus();
  });

  it('the names of one heading go as another is asked', async () => {
    serveHeading(['Cardiac Failure']);
    await start(HEART, {kind: 'mesh', heading: 'Shock', descriptor: 'D012769', narrower: true});
    await termAction('Heart Failure', 'Synonyms from MeSH');
    await group().findByRole('button', {name: 'Add Cardiac Failure'});
    server.use(http.post(MESH_HEADING, () => HttpResponse.error()));
    await termAction('Shock', 'Synonyms from MeSH');
    expect(await group().findByRole('alert')).toHaveTextContent(/MeSH did not answer/);
    expect(group().queryByRole('button', {name: 'Add Cardiac Failure'})).toBeNull();
  });

  it('MeSH down is said and changes nothing', async () => {
    server.use(
      http.post(MESH_HEADING, () =>
        HttpResponse.json({ok: false, error: {code: 'EXTERNAL_SERVICE_ERROR', message: 'x'}}, {status: 502}),
      ),
    );
    const api = await start(HEART);
    await termAction('Heart Failure', 'Synonyms from MeSH');
    expect(await group().findByRole('alert')).toHaveTextContent(/MeSH did not answer/);
    expect(box()).toHaveAttribute('aria-invalid', 'false');
    expect(trigger('Heart Failure')).toHaveFocus();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('Remove moves the focus to the next term, then to the box', async () => {
    const api = await start(word('one'), word('two'), word('three'));
    await termAction('two', 'Remove');
    expect(trigger('three')).toHaveFocus();
    await termAction('three', 'Remove');
    expect(trigger('one')).toHaveFocus();
    await termAction('one', 'Remove');
    expect(box()).toHaveFocus();
    await saved(api, []);
  });

  it.each([
    ['the row that stays comes after', 'word', 'Nearby words', 'nearby'],
    ['the row that stays comes before', 'nearby', 'Exact phrase', 'word'],
  ] as const)('a change that merges two rows moves the focus to it: %s', async (_, changed, item, kind) => {
    const api = await start(word('heart failure'), {kind: 'nearby', text: 'heart failure'});
    const buttons = () => group().getAllByRole('button', {name: 'Options for heart failure'});
    await userEvent.click(buttons()[changed === 'word' ? 0 : 1]);
    await userEvent.click(screen.getByRole('menuitemradio', {name: item}));
    await saved(api, [{kind, text: 'heart failure'}]);
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]).toHaveFocus();
  });

  it('the menu works by keyboard and gives the focus back', async () => {
    await start(word('heart failure'));
    act(() => trigger('heart failure').focus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', {name: 'Exact phrase'})).toHaveFocus());
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', {name: 'Nearby words'})).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(trigger('heart failure')).toHaveFocus());
  });

  it('the menu does not stand over another view', async () => {
    serveSearches(() => []);
    serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
    renderSearch(DOCUMENT_PATH);
    await userEvent.click(screen.getByRole('button', {name: 'Strategy view'}));
    await userEvent.click(await screen.findByRole('button', {name: 'Options for asthma'}));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('in a conflict the menu is off', async () => {
    await start(word('asthma'));
    expect(trigger('asthma')).toBeEnabled();
    act(() => {
      patchStrategyDraft('p1', {conflict: {current: strategyRead(blocksStrategy(word('theirs')), 2), yourQueryText: ''}});
    });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger('asthma')).toBeDisabled();
  });

  it('the items are 44 px high on touch', async () => {
    await start(word('heart failure'), HEART);
    for (const [term, count] of [['heart failure', 3], ['Heart Failure', 3]] as const) {
      await open(term);
      const items = ['menuitem', 'menuitemradio', 'menuitemcheckbox'].flatMap((role) => screen.queryAllByRole(role));
      expect(items).toHaveLength(count);
      for (const item of items) expect(item).toHaveClass(COARSE);
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    }
  });
});
