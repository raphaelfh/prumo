/**
 * ScreeningWorkspace — the full-text list + docked panel (spec §4,
 * §4.1, §4.2, §4.4, §4.6): every list-level state with the toolbar, the
 * role-based default view, decided rows staying in the current view, the URL
 * selection (`?article=`, a legacy `?assignment=`, a miss), "Start screening"
 * and the shell's Escape chain.
 */
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn()})}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {toast} from 'sonner';

import {screeningKeys} from '@/lib/query-keys/screening';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

import {
  ALPHA,
  assignmentFor,
  BETA,
  ftConfig,
  CONSENSUS,
  DECIDE_URL,
  fail,
  FT,
  GAMMA,
  MANAGER,
  ok,
  panel,
  records,
  RECORDS_URL,
  renderWorkspace,
  REVIEWER,
  row,
  search,
  serveAssignments,
  serveRecords,
  titleButton,
  VIEWER,
} from './screeningWorkspace.fixtures';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

settleRequestsBetweenTests();

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('ScreeningWorkspace — list-level states', () => {
  it('shows skeleton rows while the records load', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(RECORDS_URL, async () => {
        await held;
        return ok(records([], 'full_text'));
      }),
    );
    renderWorkspace();
    const busy = await screen.findByRole('region', {name: 'Loading screening…'});
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(6);
    release();
  });

  it('shows an error with retry', async () => {
    let attempts = 0;
    server.use(
      http.get(RECORDS_URL, () => {
        attempts += 1;
        return attempts === 1 ? fail(500, 'INTERNAL') : ok(records([ALPHA], 'full_text'));
      }),
    );
    const user = userEvent.setup();
    renderWorkspace();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('button', {name: 'Alpha trial'})).toBeInTheDocument();
  });

  it('a viewer sees no toolbar writes', async () => {
    serveRecords([ALPHA, BETA]);
    renderWorkspace({cfg: ftConfig({...VIEWER, enrolled: 7})});
    expect(await screen.findByRole('button', {name: 'Alpha trial'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Start screening'})).toBeNull();
  });
});

describe('ScreeningWorkspace — status views', () => {
  const CONFLICT = row({...FT, article_id: 'art4', assignment_id: 'a4', queue_rank: 4, title: 'Delta', status: 'conflict'});

  it.each([
    {role: 'manager with a second look', flags: MANAGER, rows: [ALPHA, CONFLICT], selected: /^Second look/},
    {role: 'manager without one', flags: MANAGER, rows: [ALPHA, GAMMA], selected: /^All/},
    {role: 'reviewer with a second look', flags: REVIEWER, rows: [ALPHA, CONFLICT], selected: /^Second look/},
    {role: 'reviewer without one', flags: REVIEWER, rows: [ALPHA, GAMMA], selected: /^To screen/},
    {role: 'consensus with a second look', flags: CONSENSUS, rows: [ALPHA, CONFLICT], selected: /^Second look/},
    {role: 'consensus without a conflict', flags: CONSENSUS, rows: [ALPHA, GAMMA], selected: /^To screen/},
    {role: 'viewer', flags: VIEWER, rows: [ALPHA, GAMMA], selected: /^All/},
  ])('defaults the status view by role ($role)', async ({flags, rows, selected}) => {
    serveRecords(rows);
    renderWorkspace({cfg: ftConfig(flags)});
    expect(await screen.findByRole('tab', {name: selected})).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps a decided row in the To screen view until the view or a filter changes', async () => {
    const current = serveRecords([ALPHA, BETA, GAMMA]);
    serveAssignments([ALPHA, BETA]);
    server.use(
      http.post(DECIDE_URL, () => {
        current.rows = [{...ALPHA, status: 'included', my_decision: 'include', outcome: 'include'}, BETA, GAMMA];
        return ok({...assignmentFor(ALPHA), status: 'decided'});
      }),
    );
    const user = userEvent.setup();
    const {unmount} = renderWorkspace();

    expect(await screen.findByRole('tab', {name: /^To screen/})).toHaveAttribute('aria-selected', 'true');
    expect(titleButton('Gamma review')).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Alpha trial'}));
    await user.click(await screen.findByRole('button', {name: /Include/}));

    await waitFor(() =>
      expect(within(titleButton('Alpha trial')!.closest('tr')!).getByText('Included')).toBeInTheDocument(),
    );

    await user.click(screen.getByRole('tab', {name: /^All/}));
    await user.click(screen.getByRole('tab', {name: /^To screen/}));
    expect(titleButton('Alpha trial')).toBeNull();
    expect(titleButton('Beta cohort')).not.toBeNull();
    unmount();

    // A fresh mount with the same data: nothing decided this session.
    renderWorkspace();
    expect(await screen.findByRole('button', {name: 'Beta cohort'})).toBeInTheDocument();
    expect(titleButton('Alpha trial')).toBeNull();
  });

  it('drops a decided row from the To screen view after a search edit', async () => {
    const current = serveRecords([ALPHA, BETA]);
    serveAssignments([ALPHA, BETA], (r) => ({...assignmentFor(r), exclusion_reasons: ['Wrong population']}));
    server.use(
      http.post(DECIDE_URL, () => {
        current.rows = [{...ALPHA, status: 'excluded', my_decision: 'exclude', outcome: 'exclude'}, BETA];
        return ok({...assignmentFor(ALPHA), status: 'decided'});
      }),
    );
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByRole('button', {name: 'Alpha trial'}));
    await user.click(await screen.findByRole('button', {name: /^Exclude/}));
    await user.click(await screen.findByRole('button', {name: /Wrong population/}));
    await waitFor(() =>
      expect(within(titleButton('Alpha trial')!.closest('tr')!).getByText('Excluded')).toBeInTheDocument(),
    );

    // jsdom has no layout, so react-resizable-panels treats every pointerdown
    // as a hit on the split handle and takes focus: type without the click.
    const searchBox = screen.getByPlaceholderText('Search records…');
    searchBox.focus();
    await user.keyboard('Alpha');
    expect(searchBox).toHaveValue('Alpha');
    expect(titleButton('Alpha trial')).toBeNull();
  });
});

describe('ScreeningWorkspace — selection', () => {
  it('opens a row in the panel and writes ?article=', async () => {
    serveRecords([ALPHA, BETA]);
    serveAssignments([ALPHA, BETA]);
    const user = userEvent.setup();
    renderWorkspace();
    expect(panel()).toBeNull();
    await user.click(await screen.findByRole('button', {name: 'Beta cohort'}));
    expect(search().get('article')).toBe('art2');
    expect(await screen.findByRole('heading', {name: 'Beta cohort'})).toBeInTheDocument();
    expect(panel()).not.toBeNull();
  });

  it('Start screening selects the first To screen in queue order and maximizes', async () => {
    serveRecords([{...BETA, queue_rank: 2}, GAMMA, {...ALPHA, queue_rank: 1}]);
    serveAssignments([ALPHA, BETA]);
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByRole('button', {name: 'Start screening'}));
    expect(search().get('article')).toBe('art1');
    expect(document.querySelector('[data-maximized="true"]')).not.toBeNull();
    expect(await screen.findByRole('heading', {name: 'Alpha trial'})).toBeInTheDocument();
  });

  it('passes the protocol criteria to the panel', async () => {
    server.use(
      http.get(RECORDS_URL, () =>
        ok({...records([ALPHA, BETA], 'full_text'), inclusion_criteria: ['Adults'], exclusion_reasons: ['Other']}),
      ),
    );
    serveAssignments([ALPHA, BETA]);
    const user = userEvent.setup();
    renderWorkspace({cfg: ftConfig({exclusion_reasons: ['Not ML']})});
    await user.click(await screen.findByRole('button', {name: 'Beta cohort'}));
    expect(await screen.findByRole('button', {name: 'Criteria (2)'})).toBeInTheDocument();
  });

  it('hides Start screening when nothing is left for me', async () => {
    serveRecords([GAMMA]);
    renderWorkspace();
    await screen.findByRole('tab', {name: /^To screen/});
    expect(screen.queryByRole('button', {name: 'Start screening'})).toBeNull();
  });

  it('leaves a possible duplicate out of the queue, in All with its own chip', async () => {
    serveRecords([{...ALPHA, held_as_duplicate: true}, BETA]);
    serveAssignments([ALPHA, BETA]);
    const user = userEvent.setup();
    renderWorkspace();

    expect(await screen.findByRole('tab', {name: /^To screen/})).toHaveTextContent('1');
    expect(titleButton('Alpha trial')).toBeNull();
    await user.click(screen.getByRole('tab', {name: /^All/}));
    expect(within(titleButton('Alpha trial')!.closest('tr')!).getByText('Possible duplicate')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Start screening'}));
    expect(search().get('article')).toBe('art2');
  });

  it.each([
    ['skips a possible duplicate', ALPHA],
    ['leaves a possible duplicate answered from All', {...ALPHA, held_as_duplicate: true}],
  ])('auto-advance %s', async (_, first) => {
    const third = {...GAMMA, status: 'to_screen' as const, my_decision: null, outcome: null};
    const fourth = {...third, article_id: 'art4', assignment_id: 'a4', queue_rank: 4, title: 'Delta trial'};
    const rows = [first, {...BETA, held_as_duplicate: true}, third, fourth];
    serveRecords(rows);
    const reads = serveAssignments(rows);
    server.use(http.post(DECIDE_URL, () => ok({...assignmentFor(ALPHA), status: 'awaiting_others'})));
    const user = userEvent.setup();
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&status=all&article=art1'});

    await user.click(await screen.findByRole('button', {name: /Include/}));

    await waitFor(() => expect(search().get('article')).toBe('art3'));
    // Nor is it read ahead.
    await waitFor(() => expect(reads.ids).toContain('a4'));
    expect(reads.ids).not.toContain('a2');
  });

  it('strips ?assignment= and opens nothing', async () => {
    serveRecords([ALPHA]);
    const calls = serveAssignments([ALPHA]);
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&assignment=a1'});
    await screen.findByRole('button', {name: 'Alpha trial'});
    await waitFor(() => expect(search().has('assignment')).toBe(false));
    expect(search().get('tab')).toBe('screening');
    expect(panel()).toBeNull();
    expect(calls.count).toBe(0);
  });

  it('clears a selection that is not a row and toasts', async () => {
    serveRecords([ALPHA]);
    const calls = serveAssignments([ALPHA]);
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=missing'});
    await screen.findByRole('button', {name: 'Alpha trial'});
    await waitFor(() => expect(search().has('article')).toBe(false));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('This article is not in this phase');
    expect(calls.count).toBe(0);
  });

  it('strips ?assignment= and clears a missing ?article= in the same first render', async () => {
    serveRecords([ALPHA]);
    serveAssignments([ALPHA]);
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&assignment=a1&article=missing', cached: [ALPHA]});
    // Cached rows: both edits are due on the first commit.
    expect(screen.getByRole('button', {name: 'Alpha trial'})).toBeInTheDocument();
    await waitFor(() => expect(search().has('article')).toBe(false));
    expect(search().has('assignment')).toBe(false);
    expect(search().get('tab')).toBe('screening');
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('clears a selection that drops out after a refetch', async () => {
    const current = serveRecords([ALPHA, BETA]);
    serveAssignments([ALPHA, BETA]);
    const {client} = renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=art1'});
    expect(await screen.findByRole('heading', {name: 'Alpha trial'})).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();

    current.rows = [BETA];
    await client.invalidateQueries({queryKey: screeningKeys.records('p1', 'full_text')});
    await waitFor(() => expect(search().has('article')).toBe(false));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('This article is not in this phase');
    expect(screen.getByRole('button', {name: 'Beta cohort'})).toBeInTheDocument();
  });

  it('toasts once when the selected record’s assignment read is gone, across re-renders', async () => {
    const current = serveRecords([ALPHA, BETA]);
    serveAssignments([BETA]);
    const user = userEvent.setup();
    const {client} = renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=art1'});
    await waitFor(() => expect(search().has('article')).toBe(false));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('This article is not in this phase');

    current.rows = [{...ALPHA, queue_rank: 5}, BETA];
    await client.invalidateQueries({queryKey: screeningKeys.records('p1', 'full_text')});
    await user.click(screen.getByRole('tab', {name: /^All/}));
    await screen.findByRole('button', {name: 'Beta cohort'});
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('Escape restores, then closes, then clears the selection, then the checked rows', async () => {
    serveRecords([ALPHA, BETA]);
    serveAssignments([ALPHA, BETA]);
    const user = userEvent.setup();
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=art1'});
    await screen.findByRole('heading', {name: 'Alpha trial'});
    const betaBox = screen.getByRole('checkbox', {name: 'Select Beta cohort'});
    await user.click(betaBox);
    expect(betaBox).toBeChecked();

    fireEvent.keyDown(window, {key: '|', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
    expect(document.querySelector('[data-maximized="true"]')).not.toBeNull();

    const escape = () => fireEvent.keyDown(document.body, {key: 'Escape'});
    escape();
    expect(document.querySelector('[data-maximized]')).toBeNull();
    expect(panel()).not.toBeNull();

    escape();
    expect(panel()).toBeNull();
    expect(search().get('article')).toBe('art1');

    escape();
    await waitFor(() => expect(search().has('article')).toBe(false));
    expect(betaBox).toBeChecked();

    escape();
    await waitFor(() => expect(screen.getByRole('checkbox', {name: 'Select Beta cohort'})).not.toBeChecked());
  });
});
