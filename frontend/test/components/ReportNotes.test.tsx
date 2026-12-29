/** The notes for the report: one block that folds, says how each note stands and loses nothing that is typed. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {clearAllStrategyDrafts} from '@/stores/strategyDrafts';
import {
  blocksStrategy,
  LIMITS_NOTE,
  openNote,
  renderSearch,
  REUSED_NOTE,
  REVIEW_NOTE,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

const LATER = {timeout: 3000};
const SOURCE = {kind: 'strategy', note: 'Outcomes', reference: 'Doe 2020'};
const REVIEW = {name: 'Ana Souza', reviewed_on: '2026-01-10', note: null, query_text: 'asthma'};
const withReview = (query_text: string) => textStrategy('asthma', {version: 2, peer_review: {...REVIEW, query_text}});

function start(document: StrategyDocument = textStrategy(), canReview = true) {
  serveSearches(() => [], canReview);
  const api = serveStrategy(strategyRead(document), {canReview});
  servePubmed();
  renderSearch(STRATEGY_PATH);
  return api;
}
const fold = (name: string) => screen.findByRole('button', {name}, LATER);
const block = () => fold('Notes for your report');
const field = (name: string) => screen.getByRole('textbox', {name});

afterEach(() => clearAllStrategyDrafts());

describe('the notes for the report', () => {
  it('start closed when nothing is noted, and say that they do not change the search', async () => {
    start();
    expect(await block()).toHaveAttribute('aria-expanded', 'false');
    expect(await block()).toHaveAccessibleDescription('Does not change the search');
    expect(screen.queryByRole('button', {name: REVIEW_NOTE})).toBeNull();
    await userEvent.click(await block());
    for (const [name, state] of [
      [LIMITS_NOTE, 'Not noted yet'],
      [REUSED_NOTE, 'None'],
      [REVIEW_NOTE, 'None'],
    ]) {
      expect(await fold(name)).toHaveAccessibleDescription(state);
      expect(await fold(name)).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it.each([
    ['a limits note', textStrategy('asthma', {limits_note: 'Since 2010'}), LIMITS_NOTE, 'Noted'],
    ['one source', textStrategy('asthma', {reused: [SOURCE]}), REUSED_NOTE, '1 source'],
    ['two sources', textStrategy('asthma', {reused: [SOURCE, {...SOURCE, reference: 'Roe 2021'}]}), REUSED_NOTE, '2 sources'],
    ['a review', withReview('asthma'), REVIEW_NOTE, 'By Ana Souza'],
    ['a review of an earlier query', withReview('older'), REVIEW_NOTE, 'Reviewed on an earlier query'],
  ])('start open with %s, whose row says it while closed', async (_, document, name, state) => {
    start(document as StrategyDocument);
    expect(await block()).toHaveAttribute('aria-expanded', 'true');
    expect(await fold(name)).toHaveAttribute('aria-expanded', 'false');
    expect(await fold(name)).toHaveAccessibleDescription(state);
  });

  it('No limits used writes the note, saves it and keeps the focus in the box', async () => {
    const api = start();
    await openNote(LIMITS_NOTE);
    expect(field(LIMITS_NOTE)).toHaveAccessibleDescription(
      'This note does not limit the search. The limit itself goes in the query.',
    );
    await userEvent.click(screen.getByRole('button', {name: 'No limits used'}));
    expect(field(LIMITS_NOTE)).toHaveValue('No limits used.');
    expect(field(LIMITS_NOTE)).toHaveFocus();
    expect(screen.queryByRole('button', {name: 'No limits used'})).toBeNull();
    await waitFor(() => expect(api.puts).toHaveLength(1), LATER);
    expect(api.puts[0].document).toMatchObject({query_text: 'asthma', limits_note: 'No limits used.'});
    expect(await fold(LIMITS_NOTE)).toHaveAccessibleDescription('Noted');
  });

  it('a source half written stays while its row or the block is closed, which say so', async () => {
    start();
    await openNote(REUSED_NOTE);
    await userEvent.type(field('What you took from it'), 'The trial terms');
    await userEvent.click(await fold(REUSED_NOTE));
    expect(await fold(REUSED_NOTE)).toHaveFocus();
    expect(await fold(REUSED_NOTE)).toHaveAccessibleDescription('Not finished');
    await userEvent.click(await block());
    expect(await block()).toHaveAccessibleDescription('Not finished');
    await userEvent.click(await screen.findByRole('button', {name: 'Go to PRISMA'}));
    await userEvent.click(await screen.findByRole('button', {name: 'Keep editing'}));
    await openNote(REUSED_NOTE);
    expect(field('What you took from it')).toHaveValue('The trial terms');
  });

  it('do not close when the only source is removed', async () => {
    start(textStrategy('asthma', {reused: [SOURCE]}));
    await openNote(REUSED_NOTE);
    await userEvent.click(screen.getByRole('button', {name: 'Remove Doe 2020'}));
    expect(await block()).toHaveAttribute('aria-expanded', 'true');
    expect(await fold(REUSED_NOTE)).toHaveAttribute('aria-expanded', 'true');
  });

  it('of a concept strategy have no row for limits, which carry their own reasons', async () => {
    start(blocksStrategy(word('asthma')));
    await userEvent.click(await block());
    expect(await fold(REUSED_NOTE)).toBeVisible();
    expect(screen.queryByRole('button', {name: LIMITS_NOTE})).toBeNull();
  });

  it('show a viewer no empty row but the review, which holds the copy', async () => {
    start(textStrategy(), false);
    await userEvent.click(await block());
    expect(screen.queryByRole('button', {name: LIMITS_NOTE})).toBeNull();
    expect(screen.queryByRole('button', {name: REUSED_NOTE})).toBeNull();
    const review = within(await openNote(REVIEW_NOTE));
    expect(review.getByRole('button', {name: 'Copy for review'})).toBeVisible();
    expect(review.queryByRole('button', {name: 'Record a review'})).toBeNull();
  });
});
