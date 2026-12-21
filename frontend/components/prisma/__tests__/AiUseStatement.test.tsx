/**
 * AiUseStatement: the AI-use statement on the PRISMA tab, built from the stored pre-screen rows. A
 * read that failed or has not arrived never claims "no AI used"; only a successful read with no run
 * says none is recorded. A non-manager gets provenance and purpose, never a "no blind sample" line.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {AiUseStatement} from '@/components/prisma/AiUseStatement';
import {server} from '@/test/mocks/server';

const STATE_URL = '*/api/v1/projects/:projectId/screening/ai-run';
const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = () => HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500});

const KEY = {
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  first_run_at: '2026-12-01T10:00:00Z',
  last_run_at: '2026-12-01T10:00:00Z',
  tp: 4,
  fn: 1,
  fp: 2,
  tn: 3,
  human_positive: 5,
  recall: {value: 0.8, low: 0.376, high: 0.964, n: 5},
  specificity: {value: 0.6, low: 0.231, high: 0.882, n: 5},
  no_abstract: 0,
  failed: 0,
  not_run: 0,
  disagreements: null,
  disagreements_withheld: null,
};

const MEMBER_KEY = {
  ...KEY,
  tp: null,
  fn: null,
  fp: null,
  tn: null,
  human_positive: null,
  recall: null,
  specificity: null,
  no_abstract: null,
  failed: null,
  not_run: null,
};

const RUN = {
  id: 'r1',
  created_at: '2026-12-01T10:00:00Z',
  cancelled_at: null,
  active: false,
  engine: KEY.engine,
  prompt: KEY.prompt,
  counts: {total: 10, ok: 10, failed: 0, no_abstract: 0, unprocessed: 0},
};

const NO_RUN = {ai_visible: false, ai_visible_since: null, run: null};
const WITH_RUN = {ai_visible: false, ai_visible_since: null, run: RUN};
const MANAGER_REPORT = {prefix_size: 10, prefix_by_enrollment: [], keys: [KEY]};
const MEMBER_REPORT = {prefix_size: null, prefix_by_enrollment: null, keys: [MEMBER_KEY]};

function renderStatement() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <AiUseStatement projectId="p1" reviewerCount={2} />
    </QueryClientProvider>,
  );
}

describe('AiUseStatement', () => {
  it('says no AI pre-screening is recorded only after a successful read with no run', async () => {
    server.use(
      http.get(STATE_URL, () => ok(NO_RUN)),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 0, prefix_by_enrollment: [], keys: []})),
    );
    renderStatement();
    expect(await screen.findByText('No AI pre-screening is recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Copy statement'})).toBeNull();
  });

  it('claims nothing while the reads are loading', () => {
    server.use(
      http.get(STATE_URL, () => new Promise<never>(() => {})),
      http.get(CALIBRATION_URL, () => new Promise<never>(() => {})),
    );
    renderStatement();
    expect(screen.queryByText('No AI pre-screening is recorded.')).toBeNull();
  });

  it('shows the manager the statement with the figures and copies it', async () => {
    server.use(
      http.get(STATE_URL, () => ok(WITH_RUN)),
      http.get(CALIBRATION_URL, () => ok(MANAGER_REPORT)),
    );
    const user = userEvent.setup();
    renderStatement();
    expect(await screen.findByText(/recall was 80\.0%/)).toBeInTheDocument();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', {name: 'Copy statement'}));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain('gpt-4o-mini, openai');
  });

  it('shows a non-manager provenance and purpose, with no calibration claim', async () => {
    server.use(
      http.get(STATE_URL, () => ok(WITH_RUN)),
      http.get(CALIBRATION_URL, () => ok(MEMBER_REPORT)),
    );
    renderStatement();
    expect(await screen.findByText(/gpt-4o-mini, openai/)).toBeInTheDocument();
    expect(screen.queryByText(/blind sample/i)).toBeNull();
    expect(screen.queryByText(/recall/i)).toBeNull();
  });

  it.each([
    ['the run state', () => [http.get(STATE_URL, fail), http.get(CALIBRATION_URL, () => ok(MANAGER_REPORT))]],
    ['the calibration', () => [http.get(STATE_URL, () => ok(NO_RUN)), http.get(CALIBRATION_URL, fail)]],
  ])('shows an error, never "no AI used", when %s cannot be read', async (_name, handlers) => {
    server.use(...handlers());
    renderStatement();
    expect(await screen.findByText('The AI-use statement could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('No AI pre-screening is recorded.')).toBeNull();
  });
});
