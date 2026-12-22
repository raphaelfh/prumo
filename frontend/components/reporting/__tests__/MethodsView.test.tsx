import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

const ai = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  calibration: {} as Record<string, unknown>,
}));
vi.mock('@/hooks/screening/useScreeningAi', () => ({
  useAiState: () => ai.state,
  useCalibration: () => ai.calibration,
}));
const copy = vi.fn();
vi.mock('@/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => ({copied: false, copy}),
}));

import {MethodsView} from '@/components/reporting/MethodsView';

const URL_ = '*/api/v1/projects/:projectId/reporting/methods';
const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [], title_abstract_reviewers: 2, full_text_reviewers: null, arbitrators: 1,
  full_text_in_progress: null, reports_not_retrieved: null, external_groups: [], eligibility_changes_after_screening: null,
  counts: {identified: [{source: 'pubmed', count: 10}], identified_total: 10, duplicates_removed: 0, screened: 10,
    externally_selected: 0, externally_selected_groups: []},
};
const KEY = {
  engine: {provider: 'openai', model: 'gpt-x'}, prompt: {name: 'ta', version: '1', protocol_revision: 2},
  first_run_at: '2026-12-01T00:00:00Z', last_run_at: '2026-12-02T00:00:00Z',
  human_positive: null, recall: null, specificity: null,
};

function settled(data: object) {
  return {isPending: false, isError: false, isSuccess: true, data, refetch: vi.fn()};
}

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MethodsView projectId="p1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  copy.mockReset();
  ai.state = settled({ai_visible: false, ai_visible_since: null, run: null});
  ai.calibration = settled({prefix_size: null, keys: []});
  server.use(http.get(URL_, () => HttpResponse.json({ok: true, data: FACTS})));
});

describe('MethodsView', () => {
  it('renders the draft from stored facts, flags it as a draft and copies it', async () => {
    const user = userEvent.setup();
    view();
    expect(await screen.findByText(/Each title and abstract was screened by 2 reviewers/)).toBeInTheDocument();
    expect(screen.getByText(/Full-text retrieval: not recorded/)).toBeInTheDocument();
    expect(screen.getByText(/No AI pre-screening is recorded/)).toBeInTheDocument();
    expect(screen.getByText(/draft/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Copy methods text'}));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('PubMed')));
  });

  it('prints the same numbers as the PRISMA counts', async () => {
    view();
    expect(await screen.findByText(/Records identified: 10/)).toBeInTheDocument();
    expect(screen.getByText(/Records screened: 10/)).toBeInTheDocument();
  });

  it('never states the AI pre-screen blind sample, whoever reads it', async () => {
    ai.state = settled({ai_visible: true, ai_visible_since: '2026-12-03T00:00:00Z', run: {active: false}});
    ai.calibration = settled({prefix_size: 100, keys: [{
      ...KEY, human_positive: 5,
      recall: {value: 0.9, low: 0.8, high: 0.95, n: 5}, specificity: {value: 0.8, low: 0.7, high: 0.9, n: 95},
    }]});
    view();
    expect(await screen.findByText(/gpt-x/)).toBeInTheDocument();
    expect(screen.queryByText(/recall|sensitivity|blind sample/i)).toBeNull();
  });

  it('gives a non-manager the same provenance sentence, with no figures and no blind-sample claim', async () => {
    ai.state = settled({ai_visible: true, ai_visible_since: '2026-12-03T00:00:00Z', run: {active: false}});
    ai.calibration = settled({prefix_size: null, keys: [KEY]});
    view();
    expect(await screen.findByText(/gpt-x/)).toBeInTheDocument();
    expect(screen.queryByText(/recall|sensitivity|blind sample|no calibration/i)).toBeNull();
  });

  it('claims nothing about AI use while the reads are loading', async () => {
    ai.state = {isPending: true, isError: false, isSuccess: false, data: undefined, refetch: vi.fn()};
    view();
    await screen.findByRole('status');
    expect(screen.queryByText(/No AI pre-screening is recorded/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Copy methods text'})).toBeNull();
  });

  it('shows an error state, and no copy button, when an AI read failed', async () => {
    ai.calibration = {isPending: false, isError: true, isSuccess: false, data: undefined, refetch: vi.fn()};
    view();
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
    expect(screen.queryByText(/No AI pre-screening is recorded/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Copy methods text'})).toBeNull();
  });

  it('shows an error state when the facts fail', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
  });
});
