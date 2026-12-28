/** The one box of a concept: a phrase, nearby words, a MeSH heading or a keyword. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  renderSearch,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  termAction,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {clearAllStrategyDrafts, patchStrategyDraft} from '@/stores/strategyDrafts';
import type {BlocksStrategy, StrategyDocument} from '@/lib/search/strategyDocument';

const MESH_SEARCH = '*/api/v1/projects/:projectId/search-strategy/mesh/search';
const LOOK_UP_SENDS = 'Looking up a heading sends the word to MeSH, at the U.S. National Library of Medicine.';
const MESH_HEADING = '*/api/v1/projects/:projectId/search-strategy/mesh/heading';

type Term = BlocksStrategy['concepts'][number]['terms'][number];
const word = (text: string): Term => ({kind: 'word', text});

const blocks = (terms: Term[] = []) =>
  ({
    version: 1,
    mode: 'blocks',
    concepts: [{id: 'c1', name: 'People', element: null, terms}],
    limits: {dates: null, languages: null, types: null, humans: null},
    known_articles: [],
    reused: [],
  }) as unknown as StrategyDocument;

async function start(options?: Parameters<typeof serveStrategy>[1], terms: Term[] = []) {
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(blocks(terms)), options);
  renderSearch(STRATEGY_PATH);
  const people = within(await screen.findByRole('group', {name: 'People'}));
  return {api, people};
}

type Scope = ReturnType<typeof within>;
const box = (scope: Scope) => scope.getByRole('textbox', {name: 'Add a term'});
const button = (scope: Scope, name: string) => scope.getByRole('button', {name});
const offered = (scope: Scope, name: string) => scope.queryByRole('button', {name});
const press = (scope: Scope, name: string) => userEvent.click(button(scope, name));

type Api = ReturnType<typeof serveStrategy>;
const terms = (api: Api) => (api.puts.at(-1)?.document as BlocksStrategy | undefined)?.concepts[0].terms ?? [];
const saved = (api: Api, expected: Term[]) => waitFor(() => expect(terms(api)).toEqual(expected), {timeout: 3000});
const afterDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 1000)));

/** MeSH through our two routes; the heading answer is held until `answer` is called. */
function holdMesh() {
  const asked: unknown[] = [];
  let answer = () => {};
  const gate = new Promise<void>((resolve) => (answer = resolve));
  server.use(
    http.post(MESH_SEARCH, async ({request}) => {
      asked.push(await request.json());
      return HttpResponse.json({ok: true, data: {headings: [{descriptor: 'D006333', heading: 'Heart Failure'}]}});
    }),
    http.post(MESH_HEADING, async () => {
      await gate;
      return HttpResponse.json({ok: true, data: {descriptor: 'D006333', heading: 'Heart Failure', synonyms: []}});
    }),
  );
  return {asked, answer: () => answer()};
}

afterEach(() => {
  // Else the page saves what is left as it goes, and the next test's server gets it.
  act(() => clearAllStrategyDrafts());
});

describe('AddTermBox', () => {
  it('Enter adds the text as a phrase and empties the box', async () => {
    const {api, people} = await start();
    await userEvent.type(box(people), 'heart attack{Enter}');
    await saved(api, [word('heart attack')]);
    expect(box(people)).toHaveValue('');
    expect(box(people)).toHaveFocus();
    expect(people.getAllByRole('textbox').map((one) => one.getAttribute('aria-label'))).toEqual([
      'Concept name',
      'Add a term',
    ]);
  });

  it('a phrase is added as nearby words', async () => {
    const {api, people} = await start();
    await userEvent.type(box(people), 'heart   failure');
    // On screen, for who has no pointer to rest on the button.
    expect(people.getByText('Finds the words next to each other, in any order.')).not.toHaveClass('sr-only');
    expect(button(people, 'Add as nearby words')).toHaveAccessibleDescription(
      'Finds the words next to each other, in any order.',
    );
    await press(people, 'Add as nearby words');
    await saved(api, [{kind: 'nearby', text: 'heart failure'}]);
    expect(box(people)).toHaveValue('');
    expect(box(people)).toHaveFocus();
  });

  it.each(['asthma', 'heart fail*'])('one word or a wildcard is not offered as nearby words: %s', async (text) => {
    const {people} = await start();
    await userEvent.type(box(people), text);
    expect(button(people, 'Add as a phrase')).toBeEnabled();
    expect(offered(people, 'Add as nearby words')).toBeNull();
    expect(people.queryByText('Finds the words next to each other, in any order.')).toBeNull();
  });

  it('Look up in MeSH asks with the text of the box, and typing asks nothing', async () => {
    const {asked} = holdMesh();
    const {people} = await start();
    await userEvent.type(box(people), 'heart failure');
    await afterDelay();
    expect(asked).toEqual([]);
    expect(people.queryByText(LOOK_UP_SENDS)).toBeNull();
    await press(people, 'Look up in MeSH');
    expect(await people.findByRole('button', {name: 'Heart Failure'})).toBeInTheDocument();
    expect(people.getByText(LOOK_UP_SENDS)).toBeVisible();
    expect(asked).toEqual([{text: 'heart failure'}]);
    expect(box(people)).toHaveFocus();
  });

  it('Enter adds a phrase also while headings show', async () => {
    holdMesh();
    const {api, people} = await start();
    await userEvent.type(box(people), 'heart failure');
    await press(people, 'Look up in MeSH');
    await people.findByRole('button', {name: 'Heart Failure'});
    await userEvent.keyboard('{Enter}');
    await saved(api, [word('heart failure')]);
    expect(offered(people, 'Heart Failure')).toBeNull();
    expect(people.queryByText(LOOK_UP_SENDS)).toBeNull();
  });

  it('a keyword goes in only when it is pressed, from an empty box too', async () => {
    const {api, people} = await start({keywords: ['sepsis', 'shock', 'fever', 'sepsis']});
    const opener = () => button(people, 'Keywords of the protocol');
    expect(opener()).toHaveAttribute('aria-expanded', 'false');
    expect(offered(people, 'Add sepsis')).toBeNull();
    await userEvent.click(opener());
    expect(opener()).toHaveAttribute('aria-expanded', 'true');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    expect(people.getAllByRole('button', {name: 'Add sepsis'})).toHaveLength(1);
    await press(people, 'Add shock');
    expect(button(people, 'Add fever')).toHaveFocus();
    await press(people, 'Add fever');
    expect(button(people, 'Add sepsis')).toHaveFocus();
    await press(people, 'Add sepsis');
    expect(box(people)).toHaveFocus();
    await saved(api, [word('shock'), word('fever'), word('sepsis')]);
    expect(offered(people, 'Keywords of the protocol')).toBeNull();
  });

  it('with a text only the keywords that hold it show', async () => {
    const {people} = await start({keywords: ['Septic shock', 'fever']});
    await userEvent.type(box(people), 'SHOCK');
    const list = within(people.getByRole('list', {name: 'Keywords of the protocol'}));
    expect(list.getByRole('button', {name: 'Add Septic shock'})).toBeInTheDocument();
    expect(people.getByText('Keywords of the protocol')).toBeInTheDocument();
    expect(offered(people, 'Add fever')).toBeNull();
    expect(offered(people, 'Keywords of the protocol')).toBeNull();
  });

  it('a heading and a keyword of the same words never show together', async () => {
    holdMesh();
    const {people} = await start({keywords: ['heart failure']});
    await userEvent.type(box(people), 'heart failure');
    expect(button(people, 'Add heart failure')).toBeInTheDocument();
    await press(people, 'Look up in MeSH');
    const headings = within(await people.findByRole('list', {name: 'MeSH headings'}));
    expect(headings.getByRole('button', {name: 'Heart Failure'})).toBeInTheDocument();
    expect(offered(people, 'Add heart failure')).toBeNull();
    expect(people.queryByText('Keywords of the protocol')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(offered(people, 'Heart Failure')).toBeNull();
    expect(button(people, 'Add heart failure')).toBeInTheDocument();
  });

  it('keywords that differ only in case or spaces show once, as first written', async () => {
    const {people} = await start({keywords: ['Septic Shock', 'septic  shock', 'fever']});
    await press(people, 'Keywords of the protocol');
    const list = within(people.getByRole('list', {name: 'Keywords of the protocol'}));
    expect(list.getAllByRole('button').map((one) => one.textContent)).toEqual(['Septic Shock', 'fever']);
    await userEvent.click(list.getByRole('button', {name: 'Add Septic Shock'}));
    expect(button(people, 'Add fever')).toHaveFocus();
  });

  it('a term the concept has empties the box and adds nothing', async () => {
    const {api, people} = await start(undefined, [word('sepsis')]);
    await userEvent.type(box(people), 'Sepsis{Enter}');
    expect(box(people)).toHaveValue('');
    expect(box(people)).toHaveFocus();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('a term that is not taken stays in the box', async () => {
    const {api, people} = await start();
    await userEvent.type(box(people), 'sepsis');
    // The conflict is there before the page has drawn it.
    act(() => {
      patchStrategyDraft('p1', {conflict: {current: strategyRead(blocks([word('theirs')]), 2), yourQueryText: ''}});
      fireEvent.submit(box(people).closest('form')!);
    });
    expect(screen.getByRole('textbox', {name: 'Add a term', hidden: true})).toHaveValue('sepsis');
    expect(api.puts).toHaveLength(0);
  });

  it('in a concept that became full with a text in the box every way to add is off', async () => {
    const {people} = await start(
      {keywords: ['heart failure']},
      Array.from({length: 99}, (_, i) => word(`w${i}`)),
    );
    await userEvent.type(box(people), 'heart fail');
    await press(people, 'Add heart failure');
    expect(box(people)).toHaveValue('heart fail');
    expect(box(people)).toHaveAttribute('readonly');
    for (const name of ['Add as a phrase', 'Add as nearby words', 'Look up in MeSH'])
      expect(button(people, name)).toBeDisabled();
  });

  it('a keyword the concept has is not offered', async () => {
    const {people} = await start({keywords: ['Sepsis', 'fever']}, [word('sepsis')]);
    await press(people, 'Keywords of the protocol');
    expect(button(people, 'Add fever')).toBeInTheDocument();
    expect(offered(people, 'Add Sepsis')).toBeNull();
  });

  it('a refused keyword says why', async () => {
    const {api, people} = await start({keywords: ['"septic"']});
    await press(people, 'Keywords of the protocol');
    await press(people, 'Add "septic"');
    expect(people.getByRole('alert')).toHaveTextContent('Leave out quotation marks and square brackets.');
    expect(box(people)).toHaveAccessibleDescription('Leave out quotation marks and square brackets.');
    expect(button(people, 'Add "septic"')).toHaveFocus();
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });

  it('Escape closes the keywords and gives the box back', async () => {
    const {people} = await start({keywords: ['fever']});
    await press(people, 'Keywords of the protocol');
    button(people, 'Add fever').focus();
    await userEvent.keyboard('{Escape}');
    expect(offered(people, 'Add fever')).toBeNull();
    expect(box(people)).toHaveFocus();
  });

  it('Down and Up walk the ways to add, Escape gives the box back', async () => {
    const {people} = await start();
    expect(people.queryByRole('group', {name: 'Ways to add'})).toBeNull();
    expect(box(people)).not.toHaveAccessibleDescription();
    await userEvent.type(box(people), 'heart failure');
    expect(box(people)).toHaveAccessibleDescription('Press Down for more ways to add.');
    const ways = within(people.getByRole('group', {name: 'Ways to add'}));
    const [phrase, nearby, lookUp] = ways.getAllByRole('button');
    await userEvent.keyboard('{ArrowDown}');
    expect(phrase).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(nearby).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(lookUp).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(phrase).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}');
    expect(box(people)).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}{Escape}');
    expect(box(people)).toHaveFocus();
    expect(box(people)).toHaveValue('heart failure');
  });

  it('Enter while MeSH is asked adds nothing', async () => {
    const {answer} = holdMesh();
    const {api, people} = await start({keywords: ['heart failure']});
    await userEvent.type(box(people), 'heart failure');
    await press(people, 'Look up in MeSH');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    expect(box(people)).toHaveAttribute('readonly');
    for (const name of ['Add as a phrase', 'Add as nearby words', 'Look up in MeSH', 'Heart Failure'])
      expect(button(people, name)).toBeDisabled();
    await userEvent.type(box(people), '{Enter}');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
    answer();
    await saved(api, [{kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower: true}]);
  });

  it('a heading removed while MeSH is asked for it again goes in', async () => {
    const HEART: Term = {kind: 'mesh', heading: 'Heart Failure', descriptor: 'D006333', narrower: true};
    const {answer} = holdMesh();
    const {api, people} = await start(undefined, [HEART, word('shock')]);
    await userEvent.type(box(people), 'heart failure');
    await press(people, 'Look up in MeSH');
    await userEvent.click(await people.findByRole('button', {name: 'Heart Failure'}));
    await termAction('Heart Failure', 'Remove');
    answer();
    await saved(api, [word('shock'), HEART]);
    expect(box(people)).toHaveValue('');
  });

  it('a pasted list stays in the box as one line', async () => {
    const {api, people} = await start();
    await userEvent.click(box(people));
    // A line separator: jsdom drops a `\n` from an input's value, where a browser pastes a space.
    await userEvent.paste('a\u2028b');
    expect(box(people)).toHaveValue('a b');
    await userEvent.clear(box(people));
    await userEvent.paste('a'.repeat(201));
    await userEvent.keyboard('{Enter}');
    expect(people.getByRole('alert')).toHaveTextContent('Use 200 characters or fewer.');
    await userEvent.clear(box(people));
    await userEvent.paste('"heart attack" OR stroke');
    await userEvent.keyboard('{Enter}');
    expect(people.getByRole('alert')).toHaveTextContent('Leave out quotation marks and square brackets.');
    expect(box(people)).toHaveValue('"heart attack" OR stroke');
    await afterDelay();
    expect(api.puts).toHaveLength(0);
  });
});
