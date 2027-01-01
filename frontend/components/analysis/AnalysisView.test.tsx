import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it} from 'vitest';
import {vi} from 'vitest';

import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

import {AnalysisView} from '@/components/analysis/AnalysisView';
import type {AnalysisOmitted, AnalysisPreview, AnalysisRow} from '@/services/extractionAnalysisService';

const URL_ = '*/api/v1/projects/p1/extraction-analysis';
const ART_A = '11111111-1111-4111-8111-111111111111';
const ART_B = '22222222-2222-4222-8222-222222222222';

const evidence = (articleId: string, over: Partial<AnalysisRow['values'][number]['evidence']> = {}) => ({
  article_id: articleId,
  article_file_id: null,
  page: 4,
  locator: null,
  quote: 'C-statistic was 0.80 (95% CI 0.74 to 0.86)',
  stale: false,
  ...over,
});

function row(over: Partial<AnalysisRow> = {}): AnalysisRow {
  return {
    unit_key: 'u1',
    article_id: ART_A,
    article_label: 'Smith 2020',
    outcome: 'Mortality',
    timepoint: '30 days',
    model: 'Model A',
    cohort: 'Cohort 1',
    measure: 'c-statistic',
    estimate: '0.80',
    lower: 0.74,
    upper: 0.86,
    se: null,
    n: 1200,
    events: null,
    unit: null,
    flags: ['missing_uncertainty'],
    gaps: [{role: 'se', reason: 'not_extracted'}],
    values: [
      {role: 'estimate', field_name: 'c_stat', status: 'answered', value: '0.80', unit: null, evidence: evidence(ART_A)},
      {role: 'lower', field_name: 'ci_low', status: 'answered', value: 0.74, unit: null, evidence: evidence(ART_A, {quote: null, page: null})},
    ],
    ...over,
  };
}

function preview(over: Partial<AnalysisPreview> = {}): AnalysisPreview {
  return {
    template_id: 't1',
    mapped: true,
    roles_present: ['estimate', 'lower', 'upper', 'outcome'],
    evaluated_articles: 3,
    truncated: false,
    facets: {
      outcomes: ['Mortality', 'Readmission'],
      timepoints: ['30 days'],
      models: ['Model A', 'Model B'],
      cohorts: ['Cohort 1'],
    },
    missing: {rows: 2, rows_with_gaps: 1, by_role: [{role: 'se', rows: 1}]},
    rows: [
      row(),
      row({
        unit_key: 'u2',
        article_id: ART_B,
        article_label: 'Jones 2021',
        outcome: 'Readmission',
        model: 'Model B',
        estimate: 0.71,
        flags: ['unit_mismatch', 'version_differs'],
        gaps: [],
        values: [],
      }),
    ],
    omitted: [
      {article_id: ART_B, article_label: 'Brown 2019', unit_key: null, detail: null, reason: 'not_finalized'},
    ] satisfies AnalysisOmitted[],
    ...over,
  };
}

let calls = 0;
function serve(data: AnalysisPreview) {
  calls = 0;
  server.use(
    http.get(URL_, () => {
      calls += 1;
      return HttpResponse.json({ok: true, data});
    }),
  );
}

function view(isManager = true) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AnalysisView projectId="p1" templateId="t1" scope="included" isManager={isManager} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AnalysisView states', () => {
  it('shows a loading status while the dataset is read', async () => {
    serve(preview());
    view();
    expect(screen.getByRole('status', {name: 'Loading the analysis dataset'})).toBeInTheDocument();
    await screen.findByRole('table');
  });

  it('shows an error with a retry that reads again', async () => {
    let attempts = 0;
    server.use(
      http.get(URL_, () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ok: false, error: {code: 'X', message: 'boom'}}, {status: 500})
          : HttpResponse.json({ok: true, data: preview()});
      }),
    );
    view();
    expect(await screen.findByText('Could not load the analysis dataset')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('says access is missing on a 403', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'no'}}, {status: 403})));
    view();
    expect(await screen.findByText('You do not have access to this project.')).toBeInTheDocument();
  });

  it('says the template is missing on a 404, not that access is missing', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404})));
    view();
    expect(await screen.findByText('This form was not found in this project.')).toBeInTheDocument();
    expect(screen.queryByText('You do not have access to this project.')).not.toBeInTheDocument();
  });

  it('shows the setup state with the way to the form for a manager', async () => {
    serve(preview({mapped: false, rows: [], omitted: [], roles_present: []}));
    view(true);
    expect(await screen.findByRole('heading', {name: 'No numbers are in the analysis yet'})).toBeInTheDocument();
    const link = screen.getByRole('link', {name: 'Choose the numbers'});
    expect(link).toHaveAttribute('href', '/projects/p1?tab=extraction&extractionTab=configuration');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('tells a member to ask a manager and offers no link', async () => {
    serve(preview({mapped: false, rows: [], omitted: [], roles_present: []}));
    view(false);
    expect(await screen.findByText('Ask a project manager to choose the numbers for the analysis.')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Choose the numbers'})).not.toBeInTheDocument();
  });

  it('shows the empty state when nothing is finalized and nothing is omitted', async () => {
    serve(preview({rows: [], omitted: [], missing: {rows: 0, rows_with_gaps: 0, by_role: []}}));
    view();
    expect(await screen.findByText('No numbers yet')).toBeInTheDocument();
    expect(screen.getByText('Rows appear once the answers of an article are published.')).toBeInTheDocument();
  });
});

describe('AnalysisView dataset', () => {
  it('states that prumo calculates nothing', async () => {
    serve(preview());
    view();
    expect(await screen.findByText(/prumo does not calculate anything\./)).toBeInTheDocument();
  });

  it('renders every value as stored, with no formatting', async () => {
    serve(preview());
    view();
    const table = await screen.findByRole('table');
    const smith = within(table).getByRole('row', {name: /Smith 2020/});
    // The string "0.80" keeps its trailing zero; a number is not re-rounded.
    expect(within(smith).getByText('0.80')).toBeInTheDocument();
    expect(within(smith).getByText('0.74')).toBeInTheDocument();
    expect(within(smith).getByText('1200')).toBeInTheDocument();
    expect(within(table).getByText('0.71')).toBeInTheDocument();
  });

  it('keeps the rows in the order the server returned them', async () => {
    serve(preview());
    view();
    const table = await screen.findByRole('table');
    const names = within(table).getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    expect(names[0]).toContain('Smith 2020');
    expect(names[1]).toContain('Jones 2021');
  });

  it('shows a gap in the cell it concerns, as text', async () => {
    serve(preview());
    view();
    const table = await screen.findByRole('table');
    const smith = within(table).getByRole('row', {name: /Smith 2020/});
    expect(within(smith).getByText('Not extracted')).toBeInTheDocument();
  });

  it('shows flags as text badges', async () => {
    serve(preview());
    view();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('No uncertainty reported')).toBeInTheDocument();
    expect(within(table).getByText('Units differ in this comparison')).toBeInTheDocument();
    expect(within(table).getByText('Extracted with an older version of the form')).toBeInTheDocument();
  });

  it('notes visibly when some rows predate the mapping', async () => {
    serve(preview());
    view();
    expect(await screen.findByText(/extracted with an older version of the form\. Their/)).toBeInTheDocument();
  });

  it('summarises what is missing from the server counts', async () => {
    serve(preview());
    view();
    const summary = await screen.findByRole('region', {name: 'What is missing'});
    expect(within(summary).getByText('Rows with a gap: 1 of 2')).toBeInTheDocument();
    expect(within(summary).getByText('Standard error (as reported): 1 row')).toBeInTheDocument();
  });

  it('links each value to its source article', async () => {
    serve(preview());
    view();
    const link = await screen.findByRole('link', {name: 'Source Estimate Smith 2020'});
    expect(link).toHaveAttribute('href', `/projects/p1/extraction/${ART_A}`);
    expect(link).toHaveAttribute('title', expect.stringContaining('Page 4'));
    expect(link).toHaveAttribute('title', expect.stringContaining('C-statistic was 0.80'));
  });

  it('counts rows with singular and plural copy', async () => {
    serve(preview({rows: [row()], omitted: []}));
    view();
    expect(await screen.findByText('1 row')).toBeInTheDocument();
  });

  it('counts two rows and one omitted row', async () => {
    serve(preview());
    view();
    expect(await screen.findByText('2 rows')).toBeInTheDocument();
    expect(screen.getByText('1 omitted row')).toBeInTheDocument();
  });

  it('lists omitted rows with the reason', async () => {
    serve(preview());
    view();
    const omitted = await screen.findByText('1 omitted row');
    await userEvent.click(omitted);
    expect(screen.getByRole('link', {name: 'Brown 2019'})).toHaveAttribute('href', `/projects/p1/extraction/${ART_B}`);
    expect(screen.getByText('Answers not published yet')).toBeInTheDocument();
  });

  it('warns when the preview is truncated', async () => {
    serve(preview({truncated: true}));
    view();
    expect(await screen.findByText('The list is cut to the first rows. Export to get every row.')).toBeInTheDocument();
  });

  it('filters by facet on the client without another request', async () => {
    serve(preview());
    view();
    await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Outcome'}), 'Mortality');
    const table = screen.getByRole('table');
    expect(within(table).getByText('Smith 2020')).toBeInTheDocument();
    expect(within(table).queryByText('Jones 2021')).not.toBeInTheDocument();
    await waitFor(() => expect(calls).toBe(1));
  });
});

describe('AnalysisView gaps and unknown values', () => {
  it('shows an ambiguous-siblings gap with its own copy', async () => {
    serve(preview({rows: [row({gaps: [{role: 'lower', reason: 'ambiguous_siblings'}]})]}));
    view();
    expect(await screen.findByText(/Several questions in this section ask for an estimate/)).toBeInTheDocument();
  });

  it('shows a gap on an identity cell', async () => {
    serve(preview({rows: [row({gaps: [{role: 'outcome', reason: 'nonconforming'}]})]}));
    view();
    const table = await screen.findByRole('table');
    const cell = within(table).getByText('Mortality').closest('td') as HTMLElement;
    expect(within(cell).getByText('Does not fit the question')).toBeInTheDocument();
  });

  it('shows unknown gap, flag and omit values as sent', async () => {
    const unknown = (v: string) => v as never;
    serve(
      preview({
        rows: [row({gaps: [{role: 'se', reason: unknown('future_gap')}], flags: [unknown('future_flag')]})],
        omitted: [{article_id: ART_B, article_label: 'Brown 2019', unit_key: null, detail: null, reason: unknown('future_omit')}],
      }),
    );
    view();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('future_gap')).toBeInTheDocument();
    expect(within(table).getByText('future_flag')).toBeInTheDocument();
    await userEvent.click(screen.getByText('1 omitted row'));
    expect(screen.getByText('future_omit')).toBeInTheDocument();
  });

  it('labels the missing summary as covering all rows once a facet filters', async () => {
    serve(preview());
    view();
    await screen.findByRole('table');
    expect(screen.queryByText(/Counts cover all returned rows/)).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Outcome'}), 'Mortality');
    expect(screen.getByText('Counts cover all returned rows, not only the filtered ones.')).toBeInTheDocument();
  });
});
