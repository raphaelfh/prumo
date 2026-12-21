import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
const triggerDownload = vi.fn();
vi.mock('@/lib/download', () => ({triggerDownload: (...a: unknown[]) => triggerDownload(...a)}));

import {QualitySummaryBody} from '@/components/quality/QualitySummaryTab';

const URL_ = '*/api/v1/projects/:projectId/quality/summary';
const READY = {
  template_id: 'tpl', template_name: 'PROBAST', instrument: 'probast', status: 'ready',
  traffic_light: true, scope: 'included', in_scope: 3,
  domains: ['Participants', 'Analysis'], overall_labels: ['Overall'],
  rows: [{article_id: 'a1', label: 'Smith 2024',
    cells: [{label: 'Low', tone: 'low'}, {label: 'High', tone: 'high'}],
    overalls: [{label: 'High', tone: 'high'}]}],
  truncated: false,
};

function view(data: object, isManager = true, onRequest?: (url: URL) => void) {
  server.use(http.get(URL_, ({request}) => {
    onRequest?.(new URL(request.url));
    return HttpResponse.json({ok: true, data});
  }));
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <QualitySummaryBody projectId="p1" scope="included" templateId="tpl" isManager={isManager} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('QualitySummaryBody', () => {
  it('sends the scope and the template to the read', async () => {
    let seen: URL | null = null;
    view(READY, true, (u) => { seen = u; });
    await screen.findByRole('table');
    expect(seen!.searchParams.get('scope')).toBe('included');
    expect(seen!.searchParams.get('template_id')).toBe('tpl');
  });

  it('renders the domain by report matrix with the overall judgment', async () => {
    view(READY);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', {name: 'Participants'})).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', {name: 'Overall'})).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', {name: 'Smith 2024'})).toBeInTheDocument();
    expect(within(table).getAllByText('High')).toHaveLength(2);
  });

  it('says so when the rows are cut, and stays silent otherwise', async () => {
    const {unmount} = view(READY);
    await screen.findByRole('table');
    expect(screen.queryByRole('note')).toBeNull();
    unmount();
    view({...READY, truncated: true});
    expect(await screen.findByRole('note')).toHaveTextContent(/only the first reports/i);
  });

  it('renders one column per derived overall', async () => {
    view({...READY, overall_labels: ['Risk of bias', 'Applicability'],
      rows: [{...READY.rows[0], overalls: [{label: 'High', tone: 'high'}, {label: 'Low', tone: 'low'}]}]});
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', {name: 'Risk of bias'})).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', {name: 'Applicability'})).toBeInTheDocument();
  });

  it('draws the traffic light with letters, not colour alone', async () => {
    view(READY);
    const plot = await screen.findByRole('img', {name: /risk of bias traffic light/i});
    expect(within(plot as unknown as HTMLElement).getAllByText(/^[LUH]$/)).toHaveLength(3);
  });

  it('shows the table but no plot when the instrument has no traffic light', async () => {
    view({...READY, traffic_light: false, instrument: 'custom'});
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('img', {name: /traffic light/i})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Download SVG'})).toBeNull();
  });

  it('downloads the plot as SVG', async () => {
    view(READY);
    await screen.findByRole('img', {name: /traffic light/i});
    await userEvent.setup().click(screen.getByRole('button', {name: 'Download SVG'}));
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledTimes(1));
    expect(triggerDownload.mock.calls[0][1]).toBe('quality-summary-p1.svg');
  });

  it('carries the truncation note in the downloaded SVG only when the rows are cut', async () => {
    const download = async (data: typeof READY) => {
      triggerDownload.mockClear();
      const {unmount} = view(data);
      await screen.findByRole('img', {name: /traffic light/i});
      await userEvent.setup().click(screen.getByRole('button', {name: 'Download SVG'}));
      await waitFor(() => expect(triggerDownload).toHaveBeenCalledTimes(1));
      const text = await (triggerDownload.mock.calls[0][0] as Blob).text();
      unmount();
      return text;
    };
    expect(await download(READY)).not.toContain('data-role="note"');
    const cut = await download({...READY, truncated: true});
    const lines = [...cut.matchAll(/<text[^>]*data-role="note"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(lines.join(' ')).toMatch(/^The table and plot show only the first reports in scope;/);
    expect(lines.join(' ')).toMatch(/Export the assessment to get every report\.$/);
  });

  it('links a manager without a template to Configuration', async () => {
    view({...READY, status: 'no_template', template_id: null, rows: [], domains: [], traffic_light: false});
    const link = await screen.findByRole('link', {name: /open configuration/i});
    expect(link).toHaveAttribute('href', '/projects/p1?tab=quality&qaTab=configuration');
  });

  it('has a plain note for a member when there is no template', async () => {
    view({...READY, status: 'no_template', template_id: null, rows: [], domains: [], traffic_light: false}, false);
    expect(await screen.findByText(/no assessment template/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: /configuration/i})).toBeNull();
  });

  it('shows a no-report notice', async () => {
    view({...READY, status: 'no_reports', rows: [], domains: []});
    expect(await screen.findByText(/no reports with finalized assessments/i)).toBeInTheDocument();
  });

  it('shows an error state with retry', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QualitySummaryBody projectId="p1" scope="all" templateId={null} isManager />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
  });
});
