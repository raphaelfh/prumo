import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

import {PrismaDiagramView} from '@/components/reporting/PrismaDiagramView';

const PRISMA_URL = '*/api/v1/projects/:projectId/prisma';
const COUNTS = {
  identified: [{source: 'pubmed', count: 5}],
  identified_total: 5,
  duplicates_removed: 0,
  records_not_found: 0,
  other_removed: 0,
  externally_selected: 0,
  externally_selected_groups: [],
  screened: 5,
  screened_decided: 3,
  excluded: 1,
  excluded_by_reason: [{reason: 'x', count: 1}],
  excluded_reasons_differ: 0,
  excluded_without_reason: 0,
  sought_for_retrieval: 2,
  ta_included: 2,
  ta_maybe: 0,
  reports_not_retrieved: null,
  reports_assessed: null,
  reports_excluded_by_reason: null,
  reports_included: null,
  full_text_in_progress: null,
  studies_included: null,
  studies_reconciled_at: null,
  studies_reconciled_reports: null,
  studies_current_reports: null,
  invariant_violations: [] as string[],
};

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <PrismaDiagramView projectId="p1" />
    </QueryClientProvider>,
  );
}

describe('PrismaDiagramView', () => {
  it('renders an accessible figure with a title, a description and a text alternative', async () => {
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: COUNTS})));
    view();
    const figure = await screen.findByRole('img', {name: /PRISMA 2020 flow diagram/i});
    expect(figure.querySelector('title')).not.toBeNull();
    expect(figure.querySelector('desc')).not.toBeNull();
    expect(within(figure).getByText('Records screened')).toBeInTheDocument();
    const alternative = screen.getByRole('list', {name: 'Text alternative to the flow diagram'});
    expect(within(alternative).getAllByRole('listitem').length).toBeGreaterThan(3);
    expect(within(alternative).getByText(/Records screened\. Screened: 5\./)).toBeInTheDocument();
  });

  it('shows a warning instead of a diagram when an invariant is broken', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        HttpResponse.json({ok: true, data: {...COUNTS, invariant_violations: ['identified_total']}}),
      ),
    );
    view();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/cannot be drawn/i);
    expect(alert).toHaveTextContent('identified_total');
    expect(screen.queryByRole('img', {name: /PRISMA 2020 flow diagram/i})).toBeNull();
  });

  it('shows a loading state, then an error with retry', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500}),
      ),
    );
    view();
    expect(screen.getByLabelText('Loading the flow diagram')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
    expect(screen.getByText('Could not load the flow diagram')).toBeInTheDocument();
  });
});
