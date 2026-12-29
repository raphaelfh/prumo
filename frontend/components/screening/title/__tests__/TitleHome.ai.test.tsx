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

describe('AI first on the home', () => {
  const FIRST = {ai: {title_abstract: {match: true, shows: 'before'}}} as Partial<ScreeningConfigRead>;
  const orderRow = () => screen.findByRole('button', {name: /^Reading order/});

  it('the home row says that records come by AI match', async () => {
    const ai = serveAi();
    ai.order = {
      line: 45,
      above: Array.from({length: 212}, (_, n) => `x${n}`),
      below: Array.from({length: 1436}, (_, n) => `y${n}`),
      not_scored: Array.from({length: 16}, (_, n) => `z${n}`),
    };
    serve([row()], config({...MANAGER, ...FIRST}));
    renderHome();
    await waitFor(async () =>
      expect(await orderRow()).toHaveTextContent(
        'Records come by AI match. 212 above the line, 1,436 below, 16 not scored.',
      ),
    );
    expect(screen.getByRole('button', {name: /^Who decides/})).toHaveTextContent('One person decides, AI first.');
  });

  it('without a line it says how many are scored', async () => {
    const ai = serveAi();
    ai.order = {line: null, above: ['x', 'y'], below: [], not_scored: []};
    serve([row()], config(FIRST));
    renderHome();
    await waitFor(async () => expect(await orderRow()).toHaveTextContent('Records come by AI match. 2 scored, 0 not scored.'));
  });

  it('an order that fails to load leaves the usual one and says so', async () => {
    serveAi().order = null;
    serve([row()], config(FIRST));
    renderHome();
    await waitFor(
      async () =>
        expect(await orderRow()).toHaveTextContent('Could not load the order by AI match. Records come in the usual order.'),
      {timeout: 4000},
    );
  });

  it('Retry in its row asks for the order again, and the row keeps the focus', async () => {
    const ai = serveAi();
    ai.order = null;
    serve([row()], config(FIRST));
    const {user} = renderHome();
    const retry = await screen.findByRole('button', {name: 'Retry'}, {timeout: 4000});
    expect(retry).toHaveAccessibleDescription(/^Reading order Could not load the order by AI match\./);
    ai.order = {line: null, above: ['x', 'y'], below: [], not_scored: []};
    await user.click(retry);
    await waitFor(async () => expect(await orderRow()).toHaveTextContent('2 scored, 0 not scored.'));
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
    expect(await orderRow()).toHaveFocus();
  });

  it('has no Retry while the order is there', async () => {
    const ai = serveAi();
    ai.order = {line: null, above: ['x'], below: [], not_scored: []};
    serve([row()], config(FIRST));
    renderHome();
    await waitFor(async () => expect(await orderRow()).toHaveTextContent('1 scored'));
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
  });

  it('is not asked for by who does not answer', async () => {
    const ai = serveAi();
    serve([row()], config({...VIEWER, ...FIRST}));
    renderHome();
    await aiRow();
    expect(screen.queryByRole('button', {name: /^Reading order/})).toBeNull();
    expect(ai.asked).not.toContain('order');
  });
});
