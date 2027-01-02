import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';

import {triggerDownload} from '@/lib/download';
import {rasterizePng} from '@/lib/reporting/exportFigure';
import {ProjectContext} from '@/contexts/ProjectContext';
import {server} from '@/test/mocks/server';
import type {ProjectSummary} from '@/types/project';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));

vi.mock('@/lib/download', () => ({triggerDownload: vi.fn()}));
vi.mock('sonner', () => ({toast: {error: vi.fn()}}));
const role = vi.hoisted(() => ({isManager: true}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => role}));
vi.mock('@/lib/reporting/exportFigure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reporting/exportFigure')>()),
  rasterizePng: vi.fn(),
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
  selected_outside: 0,
  selected_outside_groups: [],
  screened: 5,
  not_yet_screened: 0,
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

function view(name = 'Sepsis prediction / 2026') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const project = {id: 'p1', name} as ProjectSummary;
  return render(
    <MemoryRouter>
      <ProjectContext.Provider value={{project, setProject: vi.fn(), activeTab: 'prisma'}}>
        <QueryClientProvider client={client}>
          <PrismaDiagramView projectId="p1" />
        </QueryClientProvider>
      </ProjectContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
  role.isManager = true;
});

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

  it('tells two long reasons with the same start apart, in the figure and in the text alternative', async () => {
    const prefix = 'Wrong population studied in this trial ';
    const a = `${prefix}A`;
    const b = `${prefix}B`;
    server.use(
      http.get(PRISMA_URL, () =>
        HttpResponse.json({
          ok: true,
          data: {...COUNTS, excluded: 2, excluded_by_reason: [{reason: a, count: 1}, {reason: b, count: 1}]},
        }),
      ),
    );
    view();
    const figure = await screen.findByRole('img', {name: /PRISMA 2020 flow diagram/i});
    expect(within(figure).getByText(`${a}: 1`)).toBeInTheDocument();
    expect(within(figure).getByText(`${b}: 1`)).toBeInTheDocument();
    const alternative = screen.getByRole('list', {name: 'Text alternative to the flow diagram'});
    expect(within(alternative).getByText(new RegExp(`${a}: 1\\. ${b}: 1`))).toBeInTheDocument();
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

describe('PrismaDiagramView export', () => {
  const ready = () => server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: COUNTS})));

  it('downloads the figure as a self-contained SVG', async () => {
    ready();
    view();
    await userEvent.click(await screen.findByRole('button', {name: 'Download SVG'}));
    expect(triggerDownload).toHaveBeenCalledTimes(1);
    const [blob, filename] = vi.mocked(triggerDownload).mock.calls[0];
    expect(blob.type).toContain('image/svg+xml');
    expect(filename).toBe('sepsis-prediction-2026-prisma-flow.svg');
    expect(await blob.text()).toContain('Records screened');
  });

  it('names the file without a project name when no Latin letter is in it', async () => {
    ready();
    view('系统评价');
    await userEvent.click(await screen.findByRole('button', {name: 'Download SVG'}));
    expect(vi.mocked(triggerDownload).mock.calls[0][1]).toBe('prisma-flow.svg');
  });

  it('downloads the figure as a PNG', async () => {
    ready();
    const png = new Blob(['x'], {type: 'image/png'});
    vi.mocked(rasterizePng).mockResolvedValue(png);
    view();
    await userEvent.click(await screen.findByRole('button', {name: 'Download PNG'}));
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledWith(png, 'sepsis-prediction-2026-prisma-flow.png'));
    expect(rasterizePng).toHaveBeenCalledWith(expect.stringContaining('<svg'), 760, expect.any(Number));
  });

  it('says so when the PNG cannot be produced', async () => {
    ready();
    vi.mocked(rasterizePng).mockRejectedValue(new Error('nope'));
    view();
    await userEvent.click(await screen.findByRole('button', {name: 'Download PNG'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not export the diagram'));
    expect(triggerDownload).not.toHaveBeenCalled();
  });

  it.each([[0], [2]])('with no record and %i reports selected elsewhere', async (external) => {
    const none = {...COUNTS, identified: [], identified_total: 0, screened: 0, screened_decided: 0, excluded: 0,
      excluded_by_reason: [], sought_for_retrieval: 0, ta_included: 0, selected_outside: external,
      selected_outside_groups: external ? [{source: 'Registry', selected_on: null, count: external}] : []};
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: none})));
    view();
    if (external) {
      expect(await screen.findByRole('button', {name: 'Download SVG'})).toBeVisible();
      return;
    }
    expect(await screen.findByText('There is nothing to draw yet')).toBeVisible();
    expect(screen.getByRole('link', {name: 'Open Articles'})).toHaveAttribute('href', '/projects/p1?tab=articles');
    expect(screen.queryByRole('button', {name: /Download/})).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('offers no export while an invariant is broken', async () => {
    server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: {...COUNTS, invariant_violations: ['identified_total']}})));
    view();
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', {name: 'Download SVG'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Download PNG'})).toBeNull();
  });
});

describe('PrismaDiagramView: do two reports describe one study?', () => {
  const QUESTION = 'Do any of the 2 included reports describe the same study?';
  const answer = (data: object) => server.use(http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data})));

  it('asks above the figure, and the answer of a manager puts the studies in the figure', async () => {
    let counts: object = COUNTS;
    let sent: unknown = null;
    const answered = {studies_included: 2, studies_reconciled_at: '2026-12-10T00:00:00Z', studies_reconciled_reports: 2, studies_current_reports: 2};
    server.use(
      http.get(PRISMA_URL, () => HttpResponse.json({ok: true, data: counts})),
      http.put('*/api/v1/projects/:projectId/reporting/reconciliation', async ({request}) => {
        sent = await request.json();
        counts = {...COUNTS, ...answered};
        return HttpResponse.json({ok: true, data: answered});
      }),
    );
    view();
    const question = await screen.findByRole('region', {name: QUESTION});
    const figure = screen.getByRole('img', {name: /PRISMA 2020 flow diagram/i});
    expect(question.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(figure).queryByText(/Not verified|Studies/)).toBeNull();
    expect(within(question).getByRole('link', {name: 'Yes, link them in Articles'})).toHaveAttribute('href', '/projects/p1?tab=articles');
    expect(sent).toBeNull();

    await userEvent.click(within(question).getByRole('button', {name: 'No, or they are already linked'}));
    expect(await within(screen.getByRole('img', {name: /PRISMA 2020/i})).findByText('Studies: 2')).toBeInTheDocument();
    expect(sent).toEqual({reconciled: true});
    expect(screen.queryByRole('region', {name: QUESTION})).toBeNull();
  });

  it('tells who is no manager who can answer, and offers no answer', async () => {
    role.isManager = false;
    answer(COUNTS);
    view();
    const question = await screen.findByRole('region', {name: QUESTION});
    expect(question).toHaveTextContent('Ask a project manager to answer');
    expect(within(question).queryByRole('button')).toBeNull();
    expect(within(question).queryByRole('link')).toBeNull();
  });

  it.each([
    ['nothing is included', {...COUNTS, ta_included: 0}],
    ['full text is still screened', {...COUNTS, reports_assessed: 2, reports_included: 1, full_text_in_progress: true}],
  ])('asks nothing while %s', async (_when, data) => {
    answer(data);
    view();
    await screen.findByRole('img', {name: /PRISMA 2020/i});
    expect(screen.queryByText(/describe the same study/)).toBeNull();
  });
});
