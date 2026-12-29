/** The limits of a strategy: added in a dialog, each with its reason. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  blocksStrategy,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
  openNote,
  REUSED_NOTE,
  LIMITS_NOTE,
} from '@/test/helpers/searchHarness';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

function start(document: StrategyDocument = blocksStrategy(word('asthma')), canReview = true) {
  serveSearches(() => [], canReview);
  const api = serveStrategy(strategyRead(document), {canReview});
  servePubmed();
  renderSearch(STRATEGY_PATH);
  return api;
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', {name}));
const openLimit = async (name: string) => {
  await press('Add a limit');
  await userEvent.click(await screen.findByRole('menuitem', {name}));
  return within(await screen.findByRole('dialog'));
};
/** Longer than the delay before a save. */
const pastTheSave = () => new Promise((resolve) => setTimeout(resolve, 1100));
type Dialog = Awaited<ReturnType<typeof openLimit>>;

const LIMITS: [string, string, (dialog: Dialog) => Promise<void>, object][] = [
  [
    'types',
    'Publication type',
    (dialog) => userEvent.click(dialog.getByRole('checkbox', {name: 'Review'})),
    {types: {types: ['Review']}},
  ],
  ['humans', 'Humans', async () => {}, {humans: {}}],
];

describe('LimitsSection', () => {
  it.each(LIMITS)('each limit needs a reason before it can be added: %s', async (key, name, choose, expected) => {
    const api = start();
    const dialog = await openLimit(name);
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/A limit can lose studies, so each one needs a reason\.$/);
    await choose(dialog);
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(dialog.getByRole('alert')).toHaveTextContent(
      'Write the reason in one line. It goes with the limit into the report.',
    );
    expect(dialog.getByRole('textbox', {name: 'Reason'})).toBeInvalid();
    expect(dialog.getByRole('textbox', {name: 'Reason'})).toHaveAccessibleDescription(/^Write the reason/);
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), '  Adults only  ');
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    const limit = (expected as Record<string, object>)[key];
    expect(api.puts[0].document).toMatchObject({limits: {[key]: {...limit, reason: 'Adults only'}}});
  });

  it('publication type with nothing chosen is not added', async () => {
    const api = start();
    const dialog = await openLimit('Publication type');
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Because');
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(dialog.getByRole('alert')).toHaveTextContent('Choose at least one.');
    expect(dialog.getByRole('group', {name: 'Publication type'})).toHaveAccessibleDescription('Choose at least one.');
    expect(dialog.getByRole('textbox', {name: 'Reason'})).toBeValid();
    expect(dialog.getByRole('textbox', {name: 'Reason'})).not.toHaveAccessibleDescription();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it('the menu offers publication type and humans only: dates and languages have their own panel', async () => {
    start();
    await press('Add a limit');
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Publication type', 'Humans']);
  });

  it('a limit shows its reason, and removing it takes it off', async () => {
    const humans = {
      ...blocksStrategy(word('asthma')),
      limits: {dates: null, languages: null, types: null, humans: {reason: 'Clinical question'}},
    } as StrategyDocument;
    const api = start(humans);
    expect(await screen.findByText('Clinical question')).toBeInTheDocument();
    await press('Remove Humans');
    expect(screen.queryByText('Clinical question')).toBeNull();
    expect(screen.getByRole('button', {name: 'Add a limit'})).toHaveFocus();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({limits: {humans: null}});
  });

  it.each([
    ['who can open the panel reads dates and languages there only', true],
    ['who can only read has them here, with their reasons', false],
  ])('%s', async (_, canReview) => {
    const document = {
      ...blocksStrategy(word('asthma')),
      limits: {
        dates: {from_date: '2010-01-01', to_date: null, reason: 'New drug'},
        languages: {languages: ['english'], reason: 'Read by us'},
        types: null,
        humans: null,
      },
    } as StrategyDocument;
    start(document, canReview);
    const section = within(await screen.findByRole('region', {name: canReview ? 'More limits' : 'Limits'}));
    for (const text of ['Publication dates', 'New drug', 'Language', 'Read by us']) {
      expect(section.queryAllByText(text)).toHaveLength(canReview ? 0 : 1);
    }
  });

  it('half a date in the open panel and half a source in its form are not sent, and a known article added meanwhile is', async () => {
    const api = start();
    await openNote(REUSED_NOTE);
    await userEvent.type(screen.getByRole('textbox', {name: 'What you took from it'}), 'The terms');
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a PMID or DOI'}), '31452104{Enter}');
    await press('Edit where and when to search');
    const dialog = within(await screen.findByRole('dialog', {name: 'Where and when to search'}));
    await userEvent.type(dialog.getByLabelText('Published from'), '2010-01-01');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({
      known_articles: [{kind: 'pmid', value: '31452104'}],
      reused: [],
      limits: {dates: null},
    });
    expect(dialog.getByLabelText('Published from')).toHaveValue('2010-01-01');
  });

  it('text mode has no limits, and an emptied limits note is sent as null', async () => {
    const api = start(textStrategy('asthma', {limits_note: 'Since 2010'}));
    await openNote(LIMITS_NOTE);
    await userEvent.clear(await screen.findByRole('textbox', {name: LIMITS_NOTE}));
    expect(screen.queryByRole('button', {name: 'Add a limit'})).toBeNull();
    expect(screen.getByRole('button', {name: REUSED_NOTE})).toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'Add a PMID or DOI'})).toBeInTheDocument();
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({limits_note: null});
  });

  it('closing the limit dialog returns the focus', async () => {
    start();
    const dialog = await openLimit('Humans');
    expect(
      dialog.getByText(
        'Leaves out records indexed for animals and not for humans. Records not indexed yet stay.',
      ),
    ).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Add a limit'})).toHaveFocus());
  });
});
