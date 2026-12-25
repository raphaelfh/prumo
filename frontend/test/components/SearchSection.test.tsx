import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {SearchSection} from '@/components/search/SearchSection';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';
import type {SearchRow} from '@/services/searchService';

const URL = '*/api/v1/projects/:projectId/searches';

const row = (over: Partial<SearchRow>): SearchRow => ({
  id: 's1',
  source: 'embase',
  source_label: null,
  searched_on: '2026-12-01',
  kind: 'database',
  platform: null,
  query_text: null,
  query_origin: 'pasted',
  limits_note: null,
  reported_count: 812,
  not_imported_reason: null,
  reading: null,
  skipped: [],
  imported: 812,
  refused: 0,
  files: [],
  import_run: null,
  not_found_count: 0,
  not_found: [],
  created_at: '2026-12-01T10:00:00Z',
  created_by_name: 'Ana',
  corrected_at: null,
  withdrawn_at: null,
  withdrawn_by_name: null,
  can_change: false,
  ...over,
});

const answer = (searches: SearchRow[], can_review = true) =>
  HttpResponse.json({ok: true, data: {searches, can_review}});

/** Serves the list; returns how many times it was read. */
function serve(searches: () => SearchRow[], canReview = true) {
  const reads = {count: 0};
  server.use(
    http.get(URL, () => {
      reads.count += 1;
      return answer(searches(), canReview);
    }),
  );
  return reads;
}

function setup() {
  const {wrapper: Wrapper} = createQueryWrapper();
  return render(
    <Wrapper>
      <SearchSection projectId="p1" />
    </Wrapper>,
  );
}

const rows = (group: string) =>
  within(screen.getByRole('region', {name: group}))
    .getAllByRole('listitem')
    .filter((item) => item.hasAttribute('data-search-id'));
const ids = (group: string) => rows(group).map((item) => item.getAttribute('data-search-id'));

afterEach(() => vi.useRealTimers());

describe('SearchSection', () => {
  it('shows skeleton rows, then both groups, newest first', async () => {
    serve(() => [
      row({id: 'old', searched_on: '2026-10-01'}),
      row({id: 'reg', source: 'ictrp', kind: 'register', imported: 0, reported_count: 0}),
      row({id: 'new', source: 'pubmed', searched_on: '2026-12-20'}),
    ]);
    setup();
    expect(screen.getByTestId('search-list-skeleton')).toBeInTheDocument();

    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByTestId('search-list-skeleton')).toBeNull();
    expect(ids('Databases')).toEqual(['new', 'old']);
    expect(ids('Registers')).toEqual(['reg']);
    const first = within(rows('Databases')[0]);
    expect(first.getByText('PubMed')).toBeInTheDocument();
    expect(first.getByText('Dec 20, 2026')).toBeInTheDocument();
    expect(first.getByText('812 found')).toBeInTheDocument();
    expect(first.getByText('812 imported')).toBeInTheDocument();
    expect(first.getByRole('button', {name: 'Show the query'})).toBeInTheDocument();
  });

  it('says there is no search yet', async () => {
    serve(() => []);
    setup();
    expect(await screen.findByText('No search yet')).toBeInTheDocument();
    expect(screen.getByText(/Every search is kept here/)).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('a failed read offers to try again', async () => {
    server.use(
      http.get(URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500})),
    );
    setup();
    expect(await screen.findByText('Could not load the searches')).toBeInTheDocument();
    serve(() => [row({})]);
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('region', {name: 'Databases'})).toBeInTheDocument();
  });

  it('a viewer reads the rows, is told why, and gets no write control', async () => {
    serve(() => [row({})], false);
    setup();
    expect(await screen.findByText(/Only reviewers and managers/)).toBeInTheDocument();
    expect(rows('Databases')).toHaveLength(1);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Show the query']);
  });

  it('a reviewer is not told they can only read', async () => {
    serve(() => [row({})]);
    setup();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByText(/Only reviewers and managers/)).toBeNull();
  });

  it('a withdrawn search is struck and says who and when', async () => {
    serve(() => [row({withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia'})]);
    setup();
    expect(await screen.findByText('Withdrawn by Bia on Dec 10, 2026')).toBeInTheDocument();
    expect(screen.getByText('Embase').closest('s')).not.toBeNull();
  });

  it('dates the last search of a source on its newest live row only', async () => {
    serve(() => [
      row({id: 'withdrawn', searched_on: '2026-12-20', withdrawn_at: '2026-12-21T12:00:00Z'}),
      row({id: 'newest', searched_on: '2026-12-01'}),
      row({id: 'older', searched_on: '2026-09-01'}),
      row({id: 'other', source: 'other', source_label: 'PsycINFO', searched_on: '2026-08-01'}),
    ]);
    setup();
    await screen.findByRole('region', {name: 'Databases'});
    const dated = rows('Databases')
      .filter((item) => within(item).queryByText(/^Last searched/))
      .map((item) => item.getAttribute('data-search-id'));
    expect(dated).toEqual(['newest', 'other']);
  });

  it('keeps what was run, skipped and not returned inside the row details', async () => {
    serve(() => [
      row({
        source: 'pubmed',
        query_text: 'asthma AND hea*',
        reading: '"asthma"[MeSH Terms]',
        skipped: ['hea*'],
        imported: 810,
        not_found_count: 2,
        not_found: ['111', '222'],
      }),
      row({id: 'none', searched_on: '2026-11-01'}),
    ]);
    setup();
    await screen.findByRole('region', {name: 'Databases'});
    expect(screen.queryByText('asthma AND hea*')).toBeNull();
    expect(screen.queryByText('111, 222')).toBeNull();

    const [first, second] = rows('Databases');
    await userEvent.click(within(first).getByRole('button', {name: 'Show the query'}));
    expect(within(first).getByText('As run')).toBeInTheDocument();
    expect(within(first).getByText('asthma AND hea*')).toBeInTheDocument();
    expect(within(first).getByText('PubMed read it as')).toBeInTheDocument();
    expect(within(first).getByText('"asthma"[MeSH Terms]')).toBeInTheDocument();
    expect(within(first).getByText('PubMed skipped')).toBeInTheDocument();
    expect(within(first).getByText('hea*')).toBeInTheDocument();
    expect(within(first).getByText('111, 222')).toBeInTheDocument();

    await userEvent.click(within(second).getByRole('button', {name: 'Show the query'}));
    expect(within(second).getByText('The query was not kept')).toBeInTheDocument();
  });

  it.each(['pending', 'running'] as const)('reads again every 3 s while an import is %s, then stops', async (status) => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    let current: 'pending' | 'running' | 'completed' = status;
    const reads = serve(() => [
      row({import_run: {sync_run_id: 'r1', status: current, error_code: null, done: 0, total: 812, can_retry: false}}),
    ]);
    setup();
    await screen.findByRole('region', {name: 'Databases'});
    expect(reads.count).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(reads.count).toBe(2);

    current = 'completed';
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(reads.count).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads.count).toBe(3);
  });
});
