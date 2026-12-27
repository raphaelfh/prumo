/**
 * CalibrationView (run panel and visibility switch): the manager's AI pre-screen surface. The four
 * run statuses are shown separately in BatchDetailsSheet's vocabulary; Start shows the count and
 * asks first; each refusal has its own words; the visibility switch is one-way and says so.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {CalibrationView} from '@/components/screening/calibration/CalibrationView';
import type {ScreeningAiStateRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const STATE_URL = '*/api/v1/projects/:projectId/screening/ai-run';
const START_URL = '*/api/v1/projects/:projectId/screening/ai-prescreen';
const CANCEL_URL = '*/api/v1/projects/:projectId/screening/ai-run/cancel';
const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';
const VISIBILITY_URL = '*/api/v1/projects/:projectId/screening/ai-visibility';

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string, details?: Record<string, unknown>) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

const RUN: NonNullable<ScreeningAiStateRead['run']> = {
  id: 'r1',
  created_at: '2026-12-01T10:00:00Z',
  cancelled_at: null,
  active: false,
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  counts: {total: 10, ok: 6, failed: 2, no_abstract: 1, unprocessed: 1},
};

const state = (over: Partial<ScreeningAiStateRead> = {}): ScreeningAiStateRead => ({
  ai_visible: false,
  ai_visible_since: null,
  run: RUN,
  ...over,
});

function renderView(enrolled = 12) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <CalibrationView projectId="p1" enrolled={enrolled} />
    </QueryClientProvider>,
  );
}

function serve(s: ScreeningAiStateRead) {
  server.use(
    http.get(STATE_URL, () => ok(s)),
    http.get(CALIBRATION_URL, () => ok({prefix_size: 0, keys: []})),
  );
}

async function openStart(user: ReturnType<typeof userEvent.setup>) {
  const start = await screen.findByRole('button', {name: 'Run AI pre-screen'});
  // It is off until the read says that no run is active.
  await waitFor(() => expect(start).toBeEnabled());
  await user.click(start);
  return screen.findByRole('alertdialog');
}

describe('CalibrationView run panel', () => {
  it('shows the four run statuses separately in the batch vocabulary', async () => {
    serve(state());
    renderView();
    const table = await screen.findByRole('table', {name: 'AI pre-screen outcomes'});
    expect(within(table).getByRole('row', {name: 'Done 6'})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Needs attention 2'})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Skipped 1'})).toBeInTheDocument();
    expect(within(table).getByRole('row', {name: 'Not run 1'})).toBeInTheDocument();
    expect(screen.getByText(/gpt-4o-mini \(openai\)/)).toBeInTheDocument();
  });

  it('shows the count before it starts and posts only after the confirm', async () => {
    serve(state({run: null}));
    let started = 0;
    server.use(
      http.post(START_URL, () => {
        started += 1;
        return ok(state({run: {...RUN, active: true}}));
      }),
    );
    const user = userEvent.setup();
    renderView(12);

    const dialog = await openStart(user);
    expect(within(dialog).getByText(/up to 12 records/i)).toBeInTheDocument();
    expect(started).toBe(0);

    await user.click(within(dialog).getByRole('button', {name: 'Start pre-screen'}));
    await waitFor(() => expect(started).toBe(1));
  });

  it('says "1 record" in the singular', async () => {
    serve(state({run: null}));
    const user = userEvent.setup();
    renderView(1);
    const dialog = await openStart(user);
    expect(within(dialog).getByText(/up to 1 record\b/i)).toBeInTheDocument();
  });

  it('does not post when the confirm is cancelled', async () => {
    serve(state({run: null}));
    let started = 0;
    server.use(
      http.post(START_URL, () => {
        started += 1;
        return ok(state());
      }),
    );
    const user = userEvent.setup();
    renderView();
    const dialog = await openStart(user);
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(started).toBe(0);
  });

  it('disables Start and offers Cancel with progress while a pre-screen is active', async () => {
    serve(state({run: {...RUN, active: true}}));
    let cancelled = 0;
    server.use(
      http.post(CANCEL_URL, () => {
        cancelled += 1;
        return ok({...RUN, active: false, cancelled_at: '2026-12-01T11:00:00Z'});
      }),
    );
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByRole('button', {name: 'Run AI pre-screen'})).toBeDisabled();
    const progress = screen.getByRole('progressbar', {name: 'Pre-screen progress'});
    expect(progress).toHaveAttribute('aria-valuenow', '90');
    expect(screen.getByText('9 of 10 records processed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Cancel pre-screen'}));
    await waitFor(() => expect(cancelled).toBe(1));
  });

  it('says "1 of 1 record processed" in the singular', async () => {
    serve(state({run: {...RUN, active: true, counts: {total: 1, ok: 1, failed: 0, no_abstract: 0, unprocessed: 0}}}));
    renderView();
    expect(await screen.findByText('1 of 1 record processed')).toBeInTheDocument();
  });

  it('clears a failed cancel when a later start succeeds', async () => {
    let current = state({run: {...RUN, active: true}});
    server.use(
      http.get(STATE_URL, () => ok(current)),
      http.get(CALIBRATION_URL, () => ok({prefix_size: 0, keys: []})),
      http.post(CANCEL_URL, () => {
        current = state();
        return fail(409, 'SCREENING_AI_NO_ACTIVE_RUN');
      }),
      http.post(START_URL, () => ok(state({run: {...RUN, active: true}}))),
    );
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', {name: 'Cancel pre-screen'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no AI pre-screen to cancel/i);

    const dialog = await openStart(user);
    await user.click(within(dialog).getByRole('button', {name: 'Start pre-screen'}));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says a pre-screen was cancelled', async () => {
    serve(state({run: {...RUN, cancelled_at: '2026-12-01T11:00:00Z'}}));
    renderView();
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
  });

  it.each([
    ['SCREENING_AI_RUN_ACTIVE', 409, /already running/i],
    ['SCREENING_AI_NO_PROTOCOL', 409, /criteria/i],
    ['SCREENING_AI_NOTHING_TO_RUN', 409, /already has a suggestion/i],
    ['MISSING_API_KEY', 409, /API key/i],
    ['SERVICE_UNAVAILABLE', 503, /queue is unavailable/i],
  ])('words a refused start: %s', async (code, status, words) => {
    serve(state({run: null}));
    server.use(http.post(START_URL, () => fail(status, code)));
    const user = userEvent.setup();
    renderView();
    const dialog = await openStart(user);
    await user.click(within(dialog).getByRole('button', {name: 'Start pre-screen'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('states the cap from the refusal details', async () => {
    serve(state({run: null}));
    server.use(http.post(START_URL, () => fail(409, 'SCREENING_AI_RUN_TOO_LARGE', {count: 5200, limit: 5000})));
    const user = userEvent.setup();
    renderView();
    const dialog = await openStart(user);
    await user.click(within(dialog).getByRole('button', {name: 'Start pre-screen'}));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('5,200');
    expect(alert).toHaveTextContent('5,000');
  });

  it('words a cancel with nothing to cancel', async () => {
    serve(state({run: {...RUN, active: true}}));
    server.use(http.post(CANCEL_URL, () => fail(409, 'SCREENING_AI_NO_ACTIVE_RUN')));
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', {name: 'Cancel pre-screen'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no AI pre-screen to cancel/i);
  });

  it('explains an empty state', async () => {
    serve(state({run: null}));
    renderView();
    expect(await screen.findByText('No AI pre-screen has been run yet.')).toBeInTheDocument();
  });

  it('shows a load error with retry', async () => {
    server.use(http.get(STATE_URL, () => fail(500, 'INTERNAL_ERROR')));
    renderView();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Try again'})).toBeInTheDocument();
  });

  it('shows a busy region while loading', async () => {
    server.use(http.get(STATE_URL, () => new Promise<never>(() => {})));
    renderView();
    expect(await screen.findByRole('region', {name: 'Loading screening…'})).toHaveAttribute('aria-busy', 'true');
  });
});

describe('AiVisibilitySwitch', () => {
  it('stays off until a manager confirms, and the confirm says it cannot be undone', async () => {
    serve(state());
    let body: unknown = null;
    server.use(
      http.put(VISIBILITY_URL, async ({request}) => {
        body = await request.json();
        return ok(state({ai_visible: true, ai_visible_since: '2026-12-02T09:00:00Z'}));
      }),
    );
    const user = userEvent.setup();
    renderView();
    const toggle = await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers'});
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/cannot be undone/i)).toBeInTheDocument();
    expect(body).toBeNull();

    await user.click(within(dialog).getByRole('button', {name: 'Show to reviewers'}));
    await waitFor(() => expect(body).toEqual({ai_visible: true}));
  });

  it('does not flip when the confirm is cancelled', async () => {
    serve(state());
    let puts = 0;
    server.use(
      http.put(VISIBILITY_URL, () => {
        puts += 1;
        return ok(state({ai_visible: true}));
      }),
    );
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers'}));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(puts).toBe(0);
    expect(screen.getByRole('switch', {name: 'Show AI suggestions to reviewers'})).toHaveAttribute('aria-checked', 'false');
  });

  it('is disabled once on and shows since when', async () => {
    serve(state({ai_visible: true, ai_visible_since: '2026-12-02T09:00:00Z'}));
    renderView();
    const toggle = await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers'});
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Visible to reviewers since Dec 2, 2026/)).toBeInTheDocument();
  });

  it('invents no date when it is on without one', async () => {
    serve(state({ai_visible: true, ai_visible_since: null}));
    renderView();
    expect(await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers'})).toBeDisabled();
    expect(screen.queryByText(/Visible to reviewers/)).toBeNull();
  });

  it('words a refusal to turn it on', async () => {
    serve(state());
    server.use(http.put(VISIBILITY_URL, () => fail(403, 'FORBIDDEN')));
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('switch', {name: 'Show AI suggestions to reviewers'}));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', {name: 'Show to reviewers'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission/i);
  });
});
