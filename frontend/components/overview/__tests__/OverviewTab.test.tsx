/**
 * OverviewTab: loading, error, forbidden, new project, viewer and the single next action.
 * One projection request per load; the role-specific figures are the cards' (OverviewCards).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

// A session token: apiClient refuses to send a request without one.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
// PostgREST reads the new-project state's import menu inherits from the Articles empty state.
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({isConfigured: true})}));

import {OverviewTab} from '@/components/overview/OverviewTab';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture, phaseFixture} from '@/test/helpers/overviewFixtures';
import {server} from '@/test/mocks/server';

const ENDPOINT = '*/api/v1/projects/:projectId/overview';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false, next_action: null} as const;
const NEW_PROJECT = {references: {total: 0, removed_duplicates: 0}} as const;

function renderTab() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const onOpenImport = vi.fn();
  const onOpenAddArticle = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
        <OverviewTab projectId="p1" projectName="Sepsis models" onOpenImport={onOpenImport} onOpenAddArticle={onOpenAddArticle}/>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {onOpenImport, onOpenAddArticle};
}

// Every card title is a link too, so the next action is read inside its own panel.
const nextStep = () => screen.getByRole('region', {name: 'Next step'});

const serve = (over: Partial<ProjectOverviewRead> = {}) =>
  server.use(http.get(ENDPOINT, () => ok(overviewFixture(over))));

describe('OverviewTab states', () => {
  it('shows a skeleton while the read is in flight, never an empty page', async () => {
    server.use(http.get(ENDPOINT, async () => {
      await delay('infinite');
      return ok(overviewFixture());
    }));
    renderTab();

    expect(await screen.findByTestId('overview-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Nothing needs your attention right now.')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows the error with Try again, and the data after a retry', async () => {
    let calls = 0;
    server.use(http.get(ENDPOINT, () => (++calls === 1 ? fail(500, 'INTERNAL') : ok(overviewFixture()))));
    renderTab();

    expect(await screen.findByText('Could not load the overview')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('link', {name: 'Screen titles and abstracts'})).toBeInTheDocument();
    expect(screen.queryByText('Could not load the overview')).toBeNull();
  });

  it.each([403, 404])('answers %s with a no-access message and no retry', async (status) => {
    server.use(http.get(ENDPOINT, () => fail(status, 'FORBIDDEN')));
    renderTab();

    expect(await screen.findByText('You do not have access to this project.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('makes exactly one API request per load', async () => {
    serve();
    const seen: string[] = [];
    const onStart = ({request}: {request: Request}) => {
      if (request.url.includes('/api/v1/')) seen.push(new URL(request.url).pathname);
    };
    server.events.on('request:start', onStart);
    renderTab();

    await screen.findByRole('link', {name: 'Screen titles and abstracts'});
    server.events.removeListener('request:start', onStart);

    expect(seen).toEqual(['/api/v1/projects/p1/overview']);
  });
});

describe('OverviewTab next action', () => {
  it('renders the single primary action as a link built from the server href', async () => {
    serve();
    renderTab();

    const link = await screen.findByRole('link', {name: 'Screen titles and abstracts'});

    expect(link).toHaveAttribute('href', expect.stringContaining('tab=screening&screeningTab=title_abstract'));
    expect(within(nextStep()).getAllByRole('link')).toEqual([link]);
    expect(nextStep()).toHaveClass('bg-info/10');
  });

  const LABELS: Record<NonNullable<ProjectOverviewRead['next_action']>['label_key'], string> = {
    import_references: 'Import references',
    plan_eligibility: 'Plan eligibility criteria',
    set_up_screening: 'Start screening',
    screen_title_abstract: 'Screen titles and abstracts',
    screen_full_text: 'Screen full texts',
    resolve_conflicts: 'Open Second look',
    attach_missing_pdfs: 'Attach missing PDFs',
    set_up_extraction: 'Set up data extraction',
    open_included_reports: 'Open included reports',
  };

  it.each(Object.entries(LABELS))('labels %s as "%s"', async (labelKey, label) => {
    serve({next_action: {label_key: labelKey as keyof typeof LABELS, href: '?tab=articles'}});
    renderTab();

    expect(await screen.findByRole('link', {name: label})).toHaveAttribute('href', expect.stringContaining('tab=articles'));
  });

  it('renders the stage cards under the next action', async () => {
    serve();
    renderTab();

    expect(await screen.findByRole('region', {name: 'Data extraction'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Screening'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Protocol'})).toBeInTheDocument();
  });

  it('says nothing needs attention when a reviewer has no action', async () => {
    serve({can_manage: false, can_arbitrate: false, next_action: null});
    renderTab();

    expect(await screen.findByText('Nothing needs your attention right now.')).toBeInTheDocument();
    expect(within(nextStep()).queryByRole('link')).toBeNull();
    expect(nextStep()).not.toHaveClass('bg-info/10');
  });

  it('gives a viewer no action and no button, only a note', async () => {
    serve(VIEWER);
    renderTab();

    expect(await screen.findByText('You have view-only access to this project.')).toBeInTheDocument();
    expect(screen.queryByRole('region', {name: 'Next step'})).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Nothing needs your attention right now.')).toBeNull();
  });
});

describe('OverviewTab heading', () => {
  it('is the project name, and the view does not name itself again', async () => {
    serve();
    renderTab();

    expect(await screen.findByRole('heading', {level: 2, name: 'Sepsis models'})).toHaveClass('text-2xl', 'break-words');
    expect(screen.queryByText('Overview')).toBeNull();
  });
});

describe('OverviewTab next step reason', () => {
  type Key = NonNullable<ProjectOverviewRead['next_action']>['label_key'];
  const phase = (to_screen: number, conflicts_for_you: number) =>
    phaseFixture({personal: {to_screen, conflicts_for_you}});
  /** The figures behind every reason, all equal to n. */
  const figures = (n: number): Partial<ProjectOverviewRead> => ({
    screening: {configured: true, title_abstract: phase(n, n)},
    full_text: {enabled: true, missing_pdfs: n, progress: phase(n, n)},
    extraction: {active_templates: 1, in_scope: n, published: 0},
  });

  const serveReason = async (label_key: Key, over: Partial<ProjectOverviewRead>) => {
    serve({...over, next_action: {label_key, href: '?tab=articles'}});
    renderTab();
    return within(await screen.findByRole('region', {name: 'Next step'}));
  };

  it.each<[Key, number, string, string]>([
    ['resolve_conflicts', 1, '1 record needs a second look', 'Full text'],
    ['resolve_conflicts', 3, '3 records need a second look', 'Full text'],
    ['screen_title_abstract', 1, '1 record to screen', 'Title and abstract'],
    ['screen_title_abstract', 9, '9 records to screen', 'Title and abstract'],
    ['screen_full_text', 1, '1 full text to screen', 'Full text'],
    ['screen_full_text', 3, '3 full texts to screen', 'Full text'],
    ['attach_missing_pdfs', 1, '1 full text has no PDF', 'Full text'],
    ['attach_missing_pdfs', 2, '2 full texts have no PDF', 'Full text'],
    ['plan_eligibility', 2, 'No eligibility criteria yet', 'Next step'],
    ['set_up_screening', 2, 'Screening has not started', 'Next step'],
    ['set_up_extraction', 1, '1 included report', 'Next step'],
    ['open_included_reports', 5, '5 included reports', 'Next step'],
    ['import_references', 2, 'No references yet', 'Next step'],
  ])('says why for %s with %i', async (labelKey, n, reason, context) => {
    const panel = await serveReason(labelKey, figures(n));

    expect(panel.getByRole('heading', {level: 3, name: reason})).toHaveClass('text-base');
    expect(panel.getByText(context)).toHaveClass('text-muted-foreground');
  });

  it.each<[string, Key, Partial<ProjectOverviewRead>]>([
    ['null', 'attach_missing_pdfs', {full_text: {enabled: true, missing_pdfs: null, progress: null}}],
    ['0', 'screen_full_text', figures(0)],
  ])('says only "Next step" when the figure is %s', async (_name, labelKey, over) => {
    const panel = await serveReason(labelKey, over);

    expect(panel.getByRole('heading', {level: 3, name: 'Next step'})).toBeInTheDocument();
    expect(panel.getAllByText('Next step')).toHaveLength(1);
    expect(panel.queryByText(/full text|PDF|\b0\b/i, {selector: 'p, h3'})).toBeNull();
  });

  it('counts the title and abstract conflicts when full text has none', async () => {
    const panel = await serveReason('resolve_conflicts', {
      screening: {configured: true, title_abstract: phase(0, 4)},
      full_text: {enabled: true, missing_pdfs: 0, progress: phase(0, 0)},
    });

    expect(panel.getByText('4 records need a second look')).toBeInTheDocument();
    expect(panel.getByText('Title and abstract')).toBeInTheDocument();
  });

  it('counts the full-text conflicts, not both, when both phases have some', async () => {
    const panel = await serveReason('resolve_conflicts', {
      screening: {configured: true, title_abstract: phase(0, 4)},
      full_text: {enabled: true, missing_pdfs: 0, progress: phase(0, 2)},
    });

    expect(panel.getByText('2 records need a second look')).toBeInTheDocument();
  });
});

describe('OverviewTab new project', () => {
  it('shows the three entry actions instead of a next-step block', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenAddArticle} = renderTab();

    expect(await screen.findByText('No references yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: 'Import references'})).toHaveLength(1);
    expect(screen.queryByRole('link', {name: 'Import references'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));
    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
  });

  it('opens the chosen import method', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenImport} = renderTab();

    await userEvent.click(await screen.findByRole('button', {name: 'Import references'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'RIS file'}));

    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });

  it('shows a viewer of a new project text only', async () => {
    serve({...NEW_PROJECT, ...VIEWER});
    renderTab();

    expect(await screen.findByText('No references yet')).toBeInTheDocument();
    expect(screen.getByText('References appear here once a team member adds them.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Import references'})).toBeNull());
    expect(screen.queryByRole('link')).toBeNull();
  });
});
