/** The Search section as the shell mounts it: a real history, the header slot and the leave guard. */
import {act, render} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {BrowserRouter, useSearchParams} from 'react-router';
import {http, HttpResponse} from 'msw';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {SearchSection} from '@/components/search/SearchSection';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {server} from '@/test/mocks/server';
import type {SearchRow} from '@/services/searchService';

export const SEARCHES_URL = '*/api/v1/projects/:projectId/searches';
export const LIST_PATH = '/projects/p1?tab=search';

export const searchRow = (over: Partial<SearchRow> = {}): SearchRow => ({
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
  strategy: null,
  can_change: false,
  ...over,
});

/** Serves the list; counts its reads. `hold` keeps the next answers back until it is called. */
export function serveSearches(searches: () => SearchRow[], canReview = true) {
  let gate: Promise<void> | null = null;
  const reads = {
    count: 0,
    hold(): () => void {
      let open = () => {};
      gate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
  };
  server.use(
    http.get(SEARCHES_URL, async () => {
      reads.count += 1;
      await gate;
      return HttpResponse.json({ok: true, data: {searches: searches(), can_review: canReview}});
    }),
  );
  return reads;
}

/** Two presses before React can render: `user.dblClick` lets it render in between. */
export const clickTwice = (element: HTMLElement) =>
  act(async () => {
    element.click();
    element.click();
  });

function Shell() {
  const actions = useHeaderActions();
  const go = useGuardedNavigate();
  const [params] = useSearchParams();
  return (
    <>
      <header>{actions}</header>
      <nav>
        <button type="button" onClick={() => go('/projects/p1?tab=prisma')}>
          Go to PRISMA
        </button>
        <button type="button" onClick={() => go(`${LIST_PATH}&searchPanel=paste`)}>
          Go to the paste panel
        </button>
        <button type="button" onClick={() => go(`${LIST_PATH}&searchPanel=log`)}>
          Go to another panel
        </button>
      </nav>
      {params.get('tab') === 'search' && <SearchSection projectId="p1" />}
      <LeaveGuardDialog />
    </>
  );
}

/** The history starts at `path`, after one entry outside the project. */
export function renderSearch(path: string = LIST_PATH) {
  window.history.replaceState(null, '', '/dashboard');
  window.history.pushState(null, '', path);
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <HeaderActionsProvider>
          <Shell />
        </HeaderActionsProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}
