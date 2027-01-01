/** Setup's block of the AI match, in every state and for every role. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false, reload: () => {}})}));

import {config, MANAGER, REVIEWER, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {AiMatch} from '@/components/screening/ai/AiMatch';
import {SetupPlaceContext} from '@/components/screening/title/setupPlace';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {LINE, OFFER, progress, refused, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
beforeEach(() => localStorage.clear());

const LINE_KEY = 'prumo:ai-line:u1:p1';
const MOVED = 'Line moved from 45 to 40 after your last answers.';

function show(
  role: Partial<ScreeningConfigRead> = MANAGER,
  {isOpen = true, decides = 'one_person'}: {isOpen?: boolean; decides?: 'one_person' | 'two_people'} = {},
) {
  server.use(
    http.get('*/api/v1/projects/:projectId/screening/policy', () =>
      HttpResponse.json({
        ok: true,
        data: {
          title_abstract: {id: 'ta-1', decides, ai_match: true, line: null},
          full_text: null,
          reviewer_capable: 2,
          can_remove_full_text: true,
        },
      }),
    ),
  );
  const cfg = config({...role, title_abstract_decides: decides, ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}}});
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const at = (open: boolean, lineAsked = 0) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
        <SetupPlaceContext value={{isOpen: open, lineAsked, leave: () => {}}}>
          <AiMatch projectId="p1" config={cfg} />
        </SetupPlaceContext>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(at(isOpen));
  return {client, move: (open: boolean, lineAsked?: number) => view.rerender(at(open, lineAsked))};
}
const buttons = () => screen.queryAllByRole('button').map((one) => one.textContent);
const pause = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('the reading', () => {
  it('asks for nothing while Setup is closed', async () => {
    const ai = serveAi();
    show(MANAGER, {isOpen: false});
    await pause();
    expect(ai.asked).toEqual([]);
  });

  it('says how far it is, and offers nothing while it reads', async () => {
    const ai = serveAi({state: 'reading', read: 312});
    show();
    expect(await screen.findByText('AI has read 312 of 1,664.')).toBeVisible();
    await pause();
    expect(buttons()).toEqual([]);
    expect(ai.asked).not.toContain('offer');
  });

  it('reading that stopped offers Continue to a manager only', async () => {
    const ai = serveAi({state: 'stopped', why: 'no_progress', read: 312});
    show();
    const user = userEvent.setup();
    expect(await screen.findByText('The AI has stopped reading: nothing new for 10 minutes.')).toBeVisible();
    expect(buttons()).toEqual(['Continue']);
    ai.progress = progress({state: 'reading', read: 312});
    await user.click(screen.getByRole('button', {name: 'Continue'}));
    await waitFor(() => expect(buttons()).toEqual([]));
    expect(ai.writes).toEqual([{action: 'continue', phase: 'title_abstract'}]);
    // The button went away: the focus is on the block, not lost.
    expect(screen.getByRole('region', {name: 'AI match'})).toHaveFocus();
  });

  it.each([
    ['reviewer', REVIEWER],
    ['viewer', VIEWER],
  ])('a %s reads the same without controls', async (_, role) => {
    const ai = serveAi({state: 'stopped', why: null, read: 312});
    show(role);
    expect(await screen.findByText('The AI has stopped reading.')).toBeVisible();
    expect(screen.getByText('AI has read 312 of 1,664.')).toBeVisible();
    expect(screen.getByText(/^56 of the 58 articles/)).toBeVisible();
    await pause();
    for (const control of ['button', 'slider', 'link', 'checkbox']) expect(screen.queryByRole(control)).toBeNull();
    expect(ai.asked).toEqual(['progress']);
  });

  it('reads what is left under the same consent, and never two buttons at a time', async () => {
    const ai = serveAi({read: 1645, failed: 3}, {not_read: 3});
    show();
    expect(await screen.findByText('3 articles not read.')).toBeVisible();
    expect(screen.getAllByText('3 articles not read.')).toHaveLength(1);
    expect(screen.getByText('16 articles have no abstract and are not read.')).toBeVisible();
    await waitFor(() => expect(buttons()).toEqual(['Read them']));
    expect(screen.queryByText(/^The AI will read/)).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Read them'}));
    await waitFor(() => expect(ai.writes).toEqual([{action: 'read', phase: 'title_abstract'}]));
  });

  it('new criteria offer a new reading', async () => {
    const ai = serveAi(
      {state: 'stopped', why: 'criteria_changed', read: 0, line: {...LINE, value: null, suggested: null, kept: 0, kept_above: null}},
      {outdated: 1648},
    );
    show();
    expect(
      await screen.findByText('What the AI is asked has changed. 1,648 articles were read before.'),
    ).toBeVisible();
    expect(screen.getByText(/^The AI will read 1,648 articles with Claude Haiku 4.5, on your key/)).toBeVisible();
    expect(buttons()).toEqual(['Read them']);
    ai.refuseWrite = () => refused('SCREENING_AI_OFFER_CHANGED', {offer: {...OFFER, records: 1650}});
    await userEvent.click(screen.getByRole('button', {name: 'Read them'}));
    expect(ai.writes[0]).toEqual({action: 'read', phase: 'title_abstract', consent: OFFER});
    expect(await screen.findByText(/^The AI will read 1,650 articles/)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('What the AI would read has changed. Check it and try again.');
  });

  it('a key that is gone says so, with the way on', async () => {
    const ai = serveAi({state: 'stopped', why: 'key_lost'});
    ai.refuseOffer = () => refused('LLM_ENGINE_RETIRED');
    show();
    expect(await screen.findByRole('link', {name: 'Choose an AI engine'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=settings&section=ai-engine',
    );
    // One sentence with the reason, not two.
    expect(screen.getByText('The AI has stopped reading: the key or the model no longer works.')).toBeVisible();
    expect(screen.queryByText('The AI model of this project is no longer available.')).toBeNull();
    expect(buttons()).toEqual([]);
  });

  it('a line is not started by hand beside a reading that waits for a button', async () => {
    const none = {...LINE, value: null, suggested: null, kept: 4, kept_above: null};
    const ai = serveAi({state: 'stopped', why: 'no_progress', read: 312, line: none});
    const {client} = show();
    await screen.findByText('No line yet. It appears after you keep 10 articles.');
    await pause();
    expect(buttons()).toEqual(['Continue']);
    ai.progress = progress({state: 'reading', read: 313, line: none});
    await client.invalidateQueries();
    await waitFor(() => expect(buttons()).toEqual(['Set one by hand']));
  });

  it('says that it did not load, and tries again', async () => {
    serveAi();
    let fails = true;
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/ai', () =>
        fails
          ? HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 403})
          : HttpResponse.json({ok: true, data: progress()}),
      ),
    );
    show();
    expect(await screen.findByText('Could not load the AI match')).toBeVisible();
    fails = false;
    await userEvent.click(screen.getByRole('button', {name: 'Retry'}));
    expect(await screen.findByText('AI has read 1,648 of 1,664.')).toBeVisible();
  });
});

describe('the line', () => {
  it('is stored on the choice that was read', async () => {
    const ai = serveAi();
    show();
    fireEvent.change(await screen.findByRole('slider', {name: 'Line'}), {target: {value: '38'}});
    ai.progress = progress({line: {...LINE, value: 38, by_hand: true}});
    await userEvent.click(screen.getByRole('button', {name: 'Set line at 38'}));
    expect(await screen.findByRole('button', {name: 'Back to 45'})).toBeVisible();
    expect(ai.writes).toEqual([{phase: 'title_abstract', value: 38, expected_policy_id: 'ta-1'}]);
    expect(screen.getByText(/A line set by hand ends when what the AI is asked changes\./)).toBeVisible();
  });

  it('has no slider while the criteria are other ones', async () => {
    serveAi({state: 'stopped', why: 'criteria_changed', read: 0});
    show();
    await screen.findByText(/^The AI will read/);
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('is not there while two people decide', async () => {
    serveAi({line: null});
    show(MANAGER, {decides: 'two_people'});
    expect(await screen.findByText('The AI match shows when both of you have answered.')).toBeVisible();
    expect(screen.queryByText(/line/i)).toBeNull();
  });

  it('that moved is said once', async () => {
    localStorage.setItem(LINE_KEY, '45');
    serveAi({line: {...LINE, value: 40, suggested: 40}});
    const {move} = show();
    expect(await screen.findByText(MOVED)).toBeVisible();
    expect(localStorage.getItem(LINE_KEY)).toBe('40');
    move(false);
    move(true);
    await pause();
    expect(screen.queryByText(MOVED)).toBeNull();
  });

  it('says nothing for a line set by hand, nor on a first visit', async () => {
    localStorage.setItem(LINE_KEY, '45');
    serveAi({line: {...LINE, value: 30, by_hand: true, suggested: 40}});
    const {move} = show();
    await screen.findByRole('slider');
    expect(screen.queryByText(/^Line moved/)).toBeNull();
    move(false);
    localStorage.clear();
    move(true);
    await pause();
    expect(screen.queryByText(/^Line moved/)).toBeNull();
  });

  it('gets the focus when it is asked for, once it is there', async () => {
    serveAi();
    const {move} = show(MANAGER, {isOpen: false});
    move(true, 1);
    await waitFor(() => expect(screen.getByRole('slider')).toHaveFocus());
  });

  it('without a slider the block gets the focus', async () => {
    serveAi();
    const {move} = show(REVIEWER, {isOpen: false});
    move(true, 1);
    await waitFor(() => expect(screen.getByRole('region', {name: 'AI match'})).toHaveFocus());
  });
});
