/** The PRISMA page says of AI what Methods says, and nothing where nothing is stored. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {AiUseStatement} from '@/components/prisma/AiUseStatement';
import {server} from '@/test/mocks/server';

function show(facts: Record<string, unknown>) {
  let asked = 0;
  server.use(
    http.get('*/api/v1/projects/:projectId/reporting/methods', () => {
      asked += 1;
      return HttpResponse.json({ok: true, data: {search_term_suggestions: [], forms: {in_review: 0, forms: []}, ...facts}});
    }),
  );
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AiUseStatement projectId="p1" />
    </QueryClientProvider>,
  );
  return () => asked;
}

describe('AiUseStatement', () => {
  it('says an earlier pre-screen, with a button that copies it', async () => {
    show({
      screening_ai: {
        title_abstract: null,
        earlier_runs: [{ran_at: '2026-11-03T10:00:00Z', model: 'Claude Haiku 4.5', records: 40}],
        checks: [],
      },
    });
    expect(
      await screen.findByText('An earlier AI pre-screen read 40 records on Nov 3, 2026 (Claude Haiku 4.5).'),
    ).toBeVisible();
    expect(screen.getByRole('region', {name: 'AI use'})).toBeVisible();
    expect(screen.getByRole('button', {name: 'Copy methods text'})).toBeVisible();
  });

  it('draws nothing where no use of AI is stored', async () => {
    const asked = show({});
    await waitFor(() => expect(asked()).toBe(1));
    expect(screen.queryByText(/\bAI\b/)).toBeNull();
  });
});
