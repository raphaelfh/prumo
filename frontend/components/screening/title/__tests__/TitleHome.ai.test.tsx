/** The home's row of the AI match. */
import {screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import type {ScreeningConfigRead} from '@/services/screeningService';
import {LINE, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {config, MANAGER, onAiMatch, renderHome, row, serve, VIEWER} from '@/test/helpers/titleHome';

settleRequestsBetweenTests();
beforeEach(() => {
  localStorage.clear();
  onAiMatch.mockClear();
});

const ON = {ai: {title_abstract: {match: true}}} as Partial<ScreeningConfigRead>;
const aiRow = () => screen.findByRole('button', {name: /^AI match/});

describe('the AI match on the home', () => {
  it.each([
    ['a line', {}, {}, 'Line at 45.'],
    ['a reading', {}, {state: 'reading', read: 312}, 'AI has read 312 of 1,664.'],
    ['a reading that stopped', {}, {state: 'stopped', read: 312}, 'Stopped. 312 of 1,664 read.'],
    ['no line yet', {}, {line: {...LINE, value: null, suggested: null}}, 'No line yet. It appears after you keep 10 records.'],
    ['two people', {title_abstract_decides: 'two_people'}, {line: null}, 'Shows when both of you have answered.'],
  ] as const)('says %s, to a viewer too', async (_, cfg, held, said) => {
    serveAi(held);
    serve([row()], config({...VIEWER, ...ON, ...cfg}));
    const {user} = renderHome();
    expect(await aiRow()).toHaveTextContent(`AI match ${said}`);
    await user.click(await aiRow());
    expect(onAiMatch).toHaveBeenCalledTimes(1);
  });

  it('keep records with Setup closed, go home, and the sentence that the line moved shows once', async () => {
    localStorage.setItem('prumo:ai-line:u1:p1', '45');
    serveAi({line: {...LINE, value: 40, suggested: 40}});
    serve([row()], config({...MANAGER, ...ON}));
    const {unmount} = renderHome();
    expect(await aiRow()).toHaveTextContent('Line moved from 45 to 40 after your last answers.');
    unmount();
    renderHome();
    expect(await aiRow()).toHaveTextContent('Line at 40.');
    expect(within(await aiRow()).queryByText(/moved/)).toBeNull();
  });

  it('says nothing for a line set by hand', async () => {
    localStorage.setItem('prumo:ai-line:u1:p1', '45');
    serveAi({line: {...LINE, value: 30, by_hand: true, suggested: 40}});
    serve([row()], config(ON));
    renderHome();
    expect(await aiRow()).toHaveTextContent('Line at 30.');
    expect(await aiRow()).not.toHaveTextContent(/moved/);
  });

  it.each([
    ['off', {ai: {title_abstract: {match: false}}}],
    ['an old API', {}],
  ])('%s: neither drawn nor asked for', async (_, over) => {
    const ai = serveAi();
    serve([row()], config({...MANAGER, ...over} as Partial<ScreeningConfigRead>));
    renderHome();
    await screen.findByRole('heading', {level: 1, name: '1 left'});
    expect(screen.queryByRole('button', {name: /^AI match/})).toBeNull();
    expect(ai.asked).toEqual([]);
  });

  it('is not on the home of full text', async () => {
    const ai = serveAi();
    serve([row()], config({...MANAGER, ...ON}));
    renderHome({phase: 'full_text'});
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Loading screening…'})).toBeNull());
    expect(ai.asked).toEqual([]);
  });
});
