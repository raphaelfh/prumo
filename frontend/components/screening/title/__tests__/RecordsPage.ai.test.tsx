/** What the page of title and abstract says of the AI, and what it asks for. */
import {act, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);

import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {answered, config, heading, MANAGER, onAiMatch, renderPage, restartRows, row, serve, VIEWER} from '@/test/helpers/recordsPage';
import {LINE, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
beforeEach(() => {
  restartRows();
  localStorage.clear();
  onAiMatch.mockClear();
});

const ON = {ai: {title_abstract: {match: true}}} as Partial<ScreeningConfigRead>;
const titles = () => [...document.querySelectorAll('[data-row-open]')].map((one) => one.textContent);
const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe('the AI match on the page', () => {
  it.each([
    ['a reading', {state: 'reading', read: 312}, 'AI has read 312 of 1,664.'],
    ['a reading that stopped', {state: 'stopped', read: 312}, 'The AI has stopped reading. 312 of 1,664 read.'],
  ] as const)('says %s, to a viewer too', async (_, held, said) => {
    serveAi(held);
    serve([row()], config({...VIEWER, ...ON}));
    renderPage();
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Open Setup'})).toBeNull();
  });

  it('a manager goes to Setup from a reading that stopped', async () => {
    serveAi({state: 'stopped', read: 312});
    serve([row()], config({...MANAGER, ...ON}));
    const {user} = renderPage();
    await screen.findByText('The AI has stopped reading. 312 of 1,664 read.');
    await user.click(screen.getByRole('button', {name: 'Open Setup'}));
    expect(onAiMatch).toHaveBeenCalledTimes(1);
  });

  it('says nothing once all is read', async () => {
    const ai = serveAi();
    serve([row()], config({...MANAGER, ...ON}));
    renderPage();
    await heading('1 left');
    await waitFor(() => expect(ai.asked.length).toBeGreaterThan(0));
    await pause(50);
    expect(screen.queryByText(/AI|Line/)).toBeNull();
  });

  it('that the line moved shows once', async () => {
    localStorage.setItem('prumo:ai-line:u1:p1', '45');
    serveAi({line: {...LINE, value: 40, suggested: 40}});
    serve([row()], config({...MANAGER, ...ON}));
    const {unmount} = renderPage();
    expect(await screen.findByText('Line moved from 45 to 40 after your last answers.')).toBeInTheDocument();
    unmount();
    renderPage();
    await heading('1 left');
    await pause(50);
    expect(screen.queryByText(/moved/)).toBeNull();
  });

  it('says nothing for a line set by hand', async () => {
    localStorage.setItem('prumo:ai-line:u1:p1', '45');
    const ai = serveAi({line: {...LINE, value: 30, by_hand: true, suggested: 40}});
    serve([row()], config(ON));
    renderPage();
    await waitFor(() => expect(ai.asked.length).toBeGreaterThan(0));
    await pause(50);
    expect(screen.queryByText(/moved/)).toBeNull();
  });

  it.each([
    ['off', {ai: {title_abstract: {match: false}}}],
    ['an old API', {}],
  ])('%s: neither drawn nor asked for', async (_, over) => {
    const ai = serveAi();
    serve([row(), answered(1)], config({...MANAGER, ...over} as Partial<ScreeningConfigRead>));
    const {user} = renderPage();
    await heading('1 left');
    await user.click(screen.getByRole('button', {name: 'All 2'}));
    await pause(300);
    expect(screen.queryByText(/AI/)).toBeNull();
    expect(ai.asked).toEqual([]);
    expect(ai.askedResults).toEqual([]);
  });

  it('is not on the page of full text', async () => {
    const ai = serveAi();
    serve([row()], config({...MANAGER, ...ON}));
    renderPage({phase: 'full_text'});
    await pause(300);
    expect(ai.asked).toEqual([]);
  });

  it('To screen asks for no result, and Answered for no more than All does', async () => {
    const ai = serveAi();
    // What I answered while a second person is awaited is in both, and asked for in neither.
    const rows = () => [
      row(),
      answered(1, {assignment_id: 'done'}),
      answered(2, {assignment_id: 'waits', status: 'waiting'}),
      row({assignment_id: 'theirs', status: 'in_review'}),
    ];
    serve(rows(), config({...MANAGER, ...ON}));
    const {user} = renderPage();
    await screen.findByRole('table');
    await pause(300);
    expect(ai.askedResults).toEqual([]);
    await user.click(screen.getByRole('button', {name: /^Answered/}));
    await waitFor(() => expect(ai.askedResults).toEqual(['done']));
    await user.click(screen.getByRole('button', {name: /^All/}));
    await pause(300);
    expect([...new Set(ai.askedResults)]).toEqual(['done']);
  });
});

it('of the lines that only inform one shows at a time, what the AI does before the duplicate check', async () => {
  serveAi({state: 'reading', read: 312});
  serve([row()], config({...MANAGER, ...ON}));
  renderPage({check: {records: 12, status: 'running'} as DuplicateCheckRead});
  const reading = await screen.findByText('AI has read 312 of 1,664.');
  const check = screen.getByText(/12/, {selector: 'p[data-news]'});
  // jsdom has no stylesheet: this is the selector that ListFrame hides.
  const second = '[data-news] ~ [data-news]';
  expect(reading.closest('[data-news]')!.matches(second)).toBe(false);
  expect(check.matches(second)).toBe(true);
  expect(check.parentElement).toHaveClass('[&>[data-news]~[data-news]]:hidden');
});

describe('AI matches nobody asked for', () => {
  it.each(['', '&show=to_screen'])('with nothing left the list opens on all, and asks for none (%s)', async (at) => {
    const ai = serveAi();
    ai.results.x1 = {state: 'shown', match: 71};
    serve([answered(1, {assignment_id: 'x1'}), answered(2, {assignment_id: 'x2'})], config({...MANAGER, ...ON}));
    const {user} = renderPage({at});
    await screen.findByRole('table');
    await pause(300);
    expect(ai.askedResults).toEqual([]);
    expect(screen.queryByRole('columnheader', {name: 'AI match'})).toBeNull();
    await user.click(screen.getByRole('button', {name: /^Answered/}));
    expect(await screen.findByText('71')).toBeInTheDocument();
  });

  it('only the rows in sight are asked for, more as they come', async () => {
    const top = (element: HTMLElement) => {
      const at = element.closest('[data-index]')?.getAttribute('data-index');
      return at ? Number(at) * 50 - (element.closest('[data-record-scroller]')?.scrollTop ?? 0) : 0;
    };
    const layout = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-record-scroller') ? 150 : 50;
      return {top: top(this), bottom: top(this) + height, height, width: 800, left: 0, right: 800, x: 0, y: top(this), toJSON: () => ({})};
    });
    const ai = serveAi();
    serve(Array.from({length: 9}, (_, n) => answered(20 - n, {assignment_id: `x${n + 1}`})), config({...MANAGER, ...ON}));
    renderPage({at: '&show=answered'});
    await waitFor(() => expect(ai.askedResults).toEqual(['x1', 'x2', 'x3']));
    const scroller = document.querySelector<HTMLElement>('[data-record-scroller]')!;
    scroller.scrollTop = 100;
    act(() => void scroller.dispatchEvent(new Event('scroll')));
    await waitFor(() => expect([...new Set(ai.askedResults)]).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']));
    layout.mockRestore();
  });
});

describe('AI first on the page', () => {
  const FIRST = {ai: {title_abstract: {match: true, shows: 'before'}}} as Partial<ScreeningConfigRead>;

  it('an order that fails to load leaves the usual one and says so; Retry asks again', async () => {
    const ai = serveAi();
    ai.order = null;
    serve([row({assignment_id: 'x'}), row({assignment_id: 'y'})], config(FIRST));
    const {user} = renderPage();
    const said = 'Could not load the order by AI match. Articles come in the usual order.';
    expect(await screen.findByText(said, {}, {timeout: 4000})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Record 1'})).toBeInTheDocument();
    ai.order = {line: null, above: ['y', 'x'], below: [], not_scored: []};
    await user.click(screen.getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
    expect(titles()).toEqual(['Record 2', 'Record 1']);
    // One group over every row would say nothing.
    expect(document.querySelector('[data-row-group]')).toBeNull();
  });

  it('one group beside a line keeps its name: it says on which side all that is left stands', async () => {
    serveAi().order = {line: 45, above: [], below: ['x'], not_scored: []};
    serve([row({assignment_id: 'x'})], config(FIRST));
    renderPage();
    expect(await screen.findByText('Below the line, 1')).toBeInTheDocument();
  });

  it('is not asked for by who does not answer, nor with nothing left', async () => {
    const ai = serveAi();
    serve([row()], config({...VIEWER, ...FIRST}));
    const {unmount} = renderPage();
    await heading('1 article. 0 decided.');
    await pause(200);
    unmount();
    serve([answered(1)], config(FIRST));
    renderPage();
    await heading('You are done');
    await pause(200);
    expect(ai.asked).not.toContain('order');
  });
});
