import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {t} from '@/lib/copy';
import {server} from '@/test/mocks/server';
import {protocolReadWith} from '@/test/helpers/protocolFixtures';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
vi.mock('@/hooks/screening/useScreeningAi', () => ({
  useAiState: () => ({isPending: false, isError: false, isSuccess: true, data: {ai_visible: false, ai_visible_since: null, run: null}, refetch: vi.fn()}),
  useCalibration: () => ({isPending: false, isError: false, isSuccess: true, data: {prefix_size: null, keys: []}, refetch: vi.fn()}),
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({toast: {error: toastError}}));

import {MethodsView} from '@/components/reporting/MethodsView';

const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [], duplicates_by_rule: 0, duplicates_by_person: 0, duplicate_rule_version: null, title_abstract_reviewers: 2, full_text_reviewers: null, arbitrators: 1,
  title_abstract: {decided_by_one: 0, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0, choice_changes: []},
  full_text: {decided_by_one: 0, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0, choice_changes: []},
  full_text_in_progress: null, reports_not_retrieved: null, external_groups: [], eligibility_changes_after_screening: null,
  counts: {identified: [{source: 'pubmed', count: 10}], identified_total: 10, duplicates_removed: 0, screened: 10, not_yet_screened: 0,
    externally_selected: 0, externally_selected_groups: []},
};

beforeEach(() => {
  toastError.mockReset();
  server.use(
    http.get('*/api/v1/projects/:projectId/reporting/methods', () => HttpResponse.json({ok: true, data: FACTS})),
    http.get('*/api/v1/projects/:projectId/protocol', () => HttpResponse.json({ok: true, data: protocolReadWith({})})),
  );
});

describe('MethodsView copy failure', () => {
  it('tells the user the copy failed and never shows "Copied" when the clipboard rejects', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    render(
      <QueryClientProvider client={client}>
        <MethodsView projectId="p1" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Each title and abstract was screened by 2 reviewers/);
    // userEvent.setup() installs its own clipboard stub; make its write reject.
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await user.click(screen.getByRole('button', {name: t('reporting', 'methodsCopy')}));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t('common', 'copyFailed')));
    expect(screen.queryByText(t('reporting', 'methodsCopied'))).toBeNull();
    expect(screen.getByRole('button', {name: t('reporting', 'methodsCopy')})).toBeInTheDocument();
  });
});
