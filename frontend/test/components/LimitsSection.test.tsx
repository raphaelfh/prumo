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
    'dates',
    'Publication dates',
    (dialog) => userEvent.type(dialog.getByLabelText('From'), '2010-01-01'),
    {dates: {from_date: '2010-01-01', to_date: null}},
  ],
  [
    'languages',
    'Language',
    (dialog) => userEvent.click(dialog.getByRole('checkbox', {name: 'English'})),
    {languages: {languages: ['english']}},
  ],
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
    expect(await screen.findByText('None. A limit can lose studies, so each one needs a reason.')).toBeInTheDocument();
    const dialog = await openLimit(name);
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

  it.each([
    ['Language', 'Choose at least one.'],
    ['Publication type', 'Choose at least one.'],
    ['Publication dates', 'Write one date at least, the first before the second.'],
  ])('%s with nothing chosen is not added', async (name, message) => {
    const api = start();
    const dialog = await openLimit(name);
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Because');
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(dialog.getByRole('alert')).toHaveTextContent(message);
    const control =
      name === 'Publication dates' ? dialog.getByLabelText('From') : dialog.getByRole('group', {name});
    expect(control).toHaveAccessibleDescription(message);
    if (name === 'Publication dates') expect(control).toBeInvalid();
    expect(dialog.getByRole('textbox', {name: 'Reason'})).toBeValid();
    expect(dialog.getByRole('textbox', {name: 'Reason'})).not.toHaveAccessibleDescription();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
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
    ['dates in the wrong order are refused', '2020-01-01', '2010-01-01'],
    ['a year before 1800 is refused', '1700-01-01', ''],
  ])('%s', async (_, from, to) => {
    const api = start();
    const dialog = await openLimit('Publication dates');
    await userEvent.type(dialog.getByLabelText('From'), from);
    if (to) await userEvent.type(dialog.getByLabelText('To'), to);
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Because');
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(dialog.getByRole('alert')).toHaveTextContent('Write one date at least, the first before the second.');
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it.each([
    [['From'], 'From: write a whole date that exists, or clear it.'],
    [['To'], 'To: write a whole date that exists, or clear it.'],
  ])('a date typed in part marks its own box only: %s', async (partial, message) => {
    const api = start();
    const dialog = await openLimit('Publication dates');
    // jsdom has no parts of a date: the box is told what the browser would say of it.
    for (const name of partial) {
      Object.defineProperty(dialog.getByLabelText(name), 'validity', {value: {badInput: true}});
    }
    const whole = partial[0] === 'From' ? 'To' : 'From';
    await userEvent.type(dialog.getByLabelText(whole), '2010-01-01');
    await userEvent.type(dialog.getByRole('textbox', {name: 'Reason'}), 'Because');
    await userEvent.click(dialog.getByRole('button', {name: 'Add'}));
    expect(dialog.getByRole('alert')).toHaveTextContent(message);
    expect(dialog.getByLabelText(partial[0])).toBeInvalid();
    expect(dialog.getByLabelText(partial[0])).toHaveAccessibleDescription(message);
    expect(dialog.getByLabelText(whole)).toBeValid();
    expect(dialog.getByLabelText(whole)).not.toHaveAccessibleDescription();
    await pastTheSave();
    expect(api.puts).toHaveLength(0);
  });

  it('half a date in the open dialog and half a source in its form are not sent, and a known article added meanwhile is', async () => {
    const api = start();
    await press('Add a source');
    await userEvent.type(screen.getByRole('textbox', {name: 'What you took from it'}), 'The terms');
    await userEvent.type(screen.getByRole('textbox', {name: 'Add a PMID or DOI'}), '31452104{Enter}');
    const dialog = await openLimit('Publication dates');
    await userEvent.type(dialog.getByLabelText('From'), '2010-01-01');
    await waitFor(() => expect(api.puts).toHaveLength(1), {timeout: 3000});
    expect(api.puts[0].document).toMatchObject({
      known_articles: [{kind: 'pmid', value: '31452104'}],
      reused: [],
      limits: {dates: null},
    });
    expect(dialog.getByLabelText('From')).toHaveValue('2010-01-01');
  });

  it('text mode has no limits, and an emptied limits note is sent as null', async () => {
    const api = start(textStrategy('asthma', {limits_note: 'Since 2010'}));
    await userEvent.clear(await screen.findByRole('textbox', {name: /^Limits in this query/}));
    expect(screen.queryByRole('button', {name: 'Add a limit'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Add a source'})).toBeInTheDocument();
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
