/**
 * CalibrationReport: the manager's calibration figures. Each figure carries its interval and the
 * count it rests on, never a bare percentage; a missing denominator says "Not enough data"; the
 * report only reads, so it renders no button that writes.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {CalibrationReport} from '@/components/screening/calibration/CalibrationReport';
import type {CalibrationKeyRead, ScreeningCalibrationRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const CALIBRATION_URL = '*/api/v1/projects/:projectId/screening/calibration';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});

const KEY: CalibrationKeyRead = {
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
  no_abstract: 1,
  failed: 2,
  not_run: 3,
  disagreements: [
    {
      assignment_id: 'a1',
      article_id: 'art1',
      title: 'Deep learning for sepsis',
      human_decision: 'exclude',
      human_reasons: ['Wrong population'],
      ai_suggestion: 'include',
      ai_reason: 'Adults with sepsis.',
    },
  ],
  disagreements_withheld: 0,
};

const REPORT: ScreeningCalibrationRead = {prefix_size: 10, keys: [KEY]};

function renderReport(report: ScreeningCalibrationRead = REPORT) {
  server.use(http.get(CALIBRATION_URL, () => ok(report)));
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <CalibrationReport projectId="p1" />
    </QueryClientProvider>,
  );
}

async function loaded() {
  await screen.findByText(/records in the queue/);
  return screen.getByRole('region', {name: 'Calibration'});
}

describe('CalibrationReport', () => {
  it('explains the blind sample', async () => {
    renderReport();
    const region = await loaded();
    expect(within(region).getByText(/first 10 records/)).toBeInTheDocument();
  });

  it('says why the sample ends where a sorted list began', async () => {
    renderReport();
    const region = await loaded();
    expect(
      within(region).getByText(
        'Only records read in random order count, so the sample ends at the first one that a sorted list brought. ' +
          'To let it grow further, each person turns off Likely relevant first in Setup before keeping 5 and excluding 5.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the 2x2 table with headers', async () => {
    renderReport();
    const table = await screen.findByRole('table', {name: 'Reviewers against the AI'});
    expect(within(table).getByRole('columnheader', {name: 'AI include or maybe'})).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', {name: 'AI exclude'})).toBeInTheDocument();
    const positive = within(table).getByRole('row', {name: /Reviewers include or maybe/});
    expect(within(positive).getAllByRole('cell').map((c) => c.textContent)).toEqual(['4', '1']);
    const negative = within(table).getByRole('row', {name: /Reviewers exclude/});
    expect(within(negative).getAllByRole('cell').map((c) => c.textContent)).toEqual(['2', '3']);
  });

  it('shows each figure with its interval and the count it rests on', async () => {
    renderReport();
    const table = await screen.findByRole('table', {name: 'Agreement with the reviewers'});
    const recall = within(table).getByRole('row', {name: /Recall/});
    expect(recall).toHaveTextContent('80.0%');
    expect(recall).toHaveTextContent('95% interval 37.6% to 96.4%');
    expect(recall).toHaveTextContent('5 reviewer includes');
    const spec = within(table).getByRole('row', {name: /Specificity/});
    expect(spec).toHaveTextContent('60.0%');
    expect(spec).toHaveTextContent('95% interval 23.1% to 88.2%');
    expect(spec).toHaveTextContent('5 reviewer excludes');
  });

  it('says "Not enough data" for a figure with no denominator, never a bare number', async () => {
    renderReport({...REPORT, keys: [{...KEY, recall: null, specificity: null, disagreements: []}]});
    const table = await screen.findByRole('table', {name: 'Agreement with the reviewers'});
    expect(within(table).getAllByText('Not enough data')).toHaveLength(2);
    expect(table).not.toHaveTextContent('%');
  });

  it('counts what falls outside the comparison', async () => {
    renderReport();
    const region = await loaded();
    expect(within(region).getByRole('row', {name: 'No abstract 1'})).toBeInTheDocument();
    expect(within(region).getByRole('row', {name: 'Failed 2'})).toBeInTheDocument();
    expect(within(region).getByRole('row', {name: 'Not processed 3'})).toBeInTheDocument();
  });

  it('lists disagreements and says how many are not listed yet', async () => {
    renderReport({...REPORT, keys: [{...KEY, disagreements_withheld: 3}]});
    const region = await loaded();
    expect(within(region).getByText('Deep learning for sepsis')).toBeInTheDocument();
    expect(within(region).getByText('Wrong population')).toBeInTheDocument();
    expect(within(region).getByText('Adults with sepsis.')).toBeInTheDocument();
    expect(within(region).getByText('3 not listed because the record can still be changed')).toBeInTheDocument();
  });

  it('omits the withheld line when nothing is withheld', async () => {
    renderReport();
    await screen.findByText('Deep learning for sepsis');
    expect(screen.queryByText(/not listed because/)).toBeNull();
  });

  it('explains an empty report', async () => {
    renderReport({prefix_size: 0, keys: []});
    expect(await screen.findByText('No blind sample yet')).toBeInTheDocument();
  });

  it('offers no action on records', async () => {
    renderReport();
    const region = await loaded();
    expect(within(region).queryAllByRole('button')).toHaveLength(0);
    expect(within(region).queryAllByRole('switch')).toHaveLength(0);
  });
});
