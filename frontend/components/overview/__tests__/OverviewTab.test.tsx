/**
 * OverviewTab: loading, error, forbidden, new project, viewer and the single next action.
 * One projection request per load; the role-specific figures are the cards' (OverviewCards).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

// A session token: apiClient refuses to send a request without one.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
// PostgREST reads the new-project state's import menu inherits from the Articles empty state.
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));
vi.mock('@/hooks/useZoteroIntegration', () => ({useZoteroIntegration: () => ({data: {id: 'z1'}})}));

import {OverviewTab} from '@/components/overview/OverviewTab';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture, phaseFixture} from '@/test/helpers/overviewFixtures';
import {server} from '@/test/mocks/server';

const ENDPOINT = '*/api/v1/projects/:projectId/overview';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false, next_action: null} as const;
const NEW_PROJECT = {references: {total: 0, identified: 0, removed_duplicates: 0, unique: 0, duplicate_groups: 0}} as const;

function Where() {
  const {search, state} = useLocation();
  return <output data-testid="where">{`${search} ${JSON.stringify(state)}`}</output>;
}

function renderTab() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const onOpenImport = vi.fn();
  const onOpenAddArticle = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
        <OverviewTab projectId="p1" projectName="Sepsis models" onOpenImport={onOpenImport} onOpenAddArticle={onOpenAddArticle}/>
        <Where/>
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
    import_references: 'Import articles',
    plan_eligibility: 'Plan eligibility criteria',
    compare_duplicates: 'Compare duplicates',
    set_up_screening: 'Start screening',
    screen_title_abstract: 'Screen titles and abstracts',
    screen_full_text: 'Screen full texts',
    resolve_conflicts: 'Resolve articles',
    attach_missing_pdfs: 'Attach missing PDFs',
    set_up_extraction: 'Set up data extraction',
    publish_form: 'Publish the form',
    extract_reports: 'Open data extraction',
    publish_extraction: 'Open data extraction',
    choose_quality_tool: 'Choose a quality tool',
    assess_reports: 'Open quality assessment',
    publish_quality: 'Open quality assessment',
    open_reporting: 'Open Reporting',
  };

  it.each(Object.entries(LABELS))('labels %s as "%s"', async (labelKey, label) => {
    serve({next_action: {label_key: labelKey as keyof typeof LABELS, href: '?tab=articles', count: 2}});
    renderTab();

    await screen.findByRole('region', {name: 'Next step'});
    expect(within(nextStep()).getByRole('link', {name: label})).toBeInTheDocument();
  });

  it('opens the eligibility criteria themselves, not the start of an empty protocol', async () => {
    serve({next_action: {label_key: 'plan_eligibility', href: '?tab=protocol&section=eligibility', count: null}});
    renderTab();

    await userEvent.click(await screen.findByRole('link', {name: 'Plan eligibility criteria'}));

    expect(screen.getByTestId('where')).toHaveTextContent('?tab=protocol&section=eligibility {"goToSection":true}');
  });

  it('renders the stage cards under the next action', async () => {
    serve();
    renderTab();

    expect(await screen.findByRole('region', {name: 'Data extraction'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Screening'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Protocol'})).toBeInTheDocument();
  });

  const DONE_QUALITY = {active_templates: 1, in_scope: 12, published: 12, incomplete: 2};
  const REPORTING = {label_key: 'open_reporting', href: '?tab=prisma', count: 12} as const;

  it('says how many published assessments lack an answer before it opens Reporting', async () => {
    serve({quality: DONE_QUALITY, next_action: REPORTING});
    renderTab();

    expect(
      await screen.findByText('2 published assessments have required questions without an answer'),
    ).toBeInTheDocument();
    expect(screen.queryByText('The answers of every article in the review are published')).toBeNull();
    expect(within(nextStep()).getByRole('link', {name: 'Open Reporting'})).toBeInTheDocument();
    expect(within(nextStep()).getByRole('link', {name: 'Open quality assessment'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=quality&scope=included'),
    );
  });

  it('opens the list that also holds the reports selected outside prumo when their assessments are counted', async () => {
    serve({quality: {...DONE_QUALITY, external_in_scope: 1, external_published: 1}, next_action: REPORTING});
    renderTab();

    expect(await screen.findByRole('link', {name: 'Open quality assessment'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=quality&scope=all'),
    );
  });

  it('goes on to Reporting, and still shows the tools, where no tool fits the type of review', async () => {
    serve({quality_tool_fits: false, next_action: REPORTING});
    renderTab();

    expect(await screen.findByText('The data of every article in the review are published')).toBeInTheDocument();
    expect(within(nextStep()).getByText(/^prumo has no quality tool for your type of review/)).toBeInTheDocument();
    expect(within(nextStep()).getByRole('link', {name: 'Open Reporting'})).toBeInTheDocument();
    expect(within(nextStep()).getByRole('link', {name: 'See the quality tools'})).toBeInTheDocument();
  });

  it('says that duplicates are looked for, and shows the next step by itself when that ends', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    let checking = true;
    const references = {total: 44, identified: 44, removed_duplicates: 4, unique: 40, duplicate_groups: 0};
    server.use(
      http.get(ENDPOINT, () =>
        ok(
          overviewFixture(
            checking ? {references: {...references, checking_duplicates: true}, next_action: null} : {references},
          ),
        ),
      ),
    );
    renderTab();

    const said = await screen.findByText('This page updates by itself. The next step is shown when the check ends.');
    expect(said.closest('[role=status]')).toHaveTextContent('Looking for duplicates among your articles');
    // Nobody is sent to screening from a card either.
    expect(within(screen.getByRole('region', {name: 'Screening'})).queryByText('Waiting on you')).toBeNull();
    checking = false;
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByRole('link', {name: 'Screen titles and abstracts'})).toBeInTheDocument();
    expect(screen.queryByText('Looking for duplicates among your articles')).toBeNull();
    vi.useRealTimers();
  });

  it('says that records wait for other people when the reviewer has no action and some are undecided', async () => {
    serve({can_manage: false, can_arbitrate: false, next_action: null});
    renderTab();

    expect(
      await screen.findByText('Nothing for you to do now. Some articles still wait for other people.'),
    ).toBeInTheDocument();
  });

  it('says it too while a colleague still has an included article', async () => {
    const done = phaseFixture({team: {enrolled: 5, decided: 5}, personal: {to_screen: 0, conflicts_for_you: 0}});
    serve({
      screening: {configured: true, title_abstract: done},
      full_text: {enabled: true, missing_pdfs: 0, progress: done},
      extraction: {active_templates: 1, in_scope: 5, published: 4},
      next_action: null,
    });
    renderTab();

    expect(await screen.findByText(/^Nothing for you to do now\./)).toBeInTheDocument();
  });

  it('says it too while a colleague still has one that was selected outside prumo', async () => {
    const done = phaseFixture({team: {enrolled: 5, decided: 5}, personal: {to_screen: 0, conflicts_for_you: 0}});
    serve({
      screening: {configured: true, title_abstract: done},
      full_text: {enabled: true, missing_pdfs: 0, progress: done},
      extraction: {active_templates: 1, in_scope: 5, published: 5, external_in_scope: 2, external_published: 1},
      next_action: null,
    });
    renderTab();

    expect(await screen.findByText(/^Nothing for you to do now\./)).toBeInTheDocument();
  });

  it('says nothing needs attention when a reviewer has no action and everything is decided and published', async () => {
    const done = phaseFixture({team: {enrolled: 5, decided: 5}, personal: {to_screen: 0, conflicts_for_you: 0}});
    serve({
      can_manage: false,
      can_arbitrate: false,
      next_action: null,
      screening: {configured: true, title_abstract: done},
      full_text: {enabled: true, missing_pdfs: 0, progress: done},
      extraction: {active_templates: 1, in_scope: 5, published: 5},
      quality: {active_templates: 0, in_scope: 5, published: 0},
    });
    renderTab();

    expect(await screen.findByText('Nothing needs your attention right now.')).toBeInTheDocument();
    expect(within(nextStep()).queryByRole('link')).toBeNull();
    expect(nextStep()).not.toHaveClass('bg-info/10');
  });

  it('gives a viewer no action and no button, only a note', async () => {
    serve(VIEWER);
    renderTab();

    expect(await screen.findByText('You can view this project, not change it. The cards show how far it is.')).toBeInTheDocument();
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
  type Action = NonNullable<ProjectOverviewRead['next_action']>;

  const serveReason = async (label_key: Action['label_key'], count: number | null | undefined, outside?: boolean) => {
    serve({next_action: {label_key, href: '?tab=articles', count, outside} as Action});
    renderTab();
    return within(await screen.findByRole('region', {name: 'Next step'}));
  };

  it('still opens a step that only another version of the server knows', async () => {
    const step = await serveReason('open_included_reports' as Action['label_key'], 3);
    expect(step.getByRole('link', {name: 'Open'})).toHaveAttribute('href', expect.stringContaining('tab=articles'));
  });

  it.each<[Action['label_key'], number | null, string, string]>([
    ['compare_duplicates', 1, '1 group of possible duplicates to compare', 'Compare them first, so that nobody screens the same article twice.'],
    ['compare_duplicates', 6, '6 groups of possible duplicates to compare', 'Compare them first, so that nobody screens the same article twice.'],
    ['resolve_conflicts', 1, '1 article to resolve', 'Screening'],
    ['resolve_conflicts', 3, '3 articles to resolve', 'Screening'],
    ['screen_title_abstract', 1, '1 article to screen', 'Title and abstract'],
    ['screen_title_abstract', 9, '9 articles to screen', 'Title and abstract'],
    ['screen_full_text', 1, '1 full text to screen', 'Full text'],
    ['screen_full_text', 3, '3 full texts to screen', 'Full text'],
    ['attach_missing_pdfs', 1, '1 full text still needs a PDF', 'Add the files, or answer Not retrieved for an article nobody can get.'],
    ['attach_missing_pdfs', 2, '2 full texts still need a PDF', 'Add the files, or answer Not retrieved for an article nobody can get.'],
    ['plan_eligibility', null, 'No eligibility criteria yet', 'Next step'],
    ['set_up_screening', null, 'Screening has not started', 'Next step'],
    ['import_references', null, 'No articles yet', 'Next step'],
    ['set_up_extraction', 1, '1 included article', 'Choose what data to extract from them.'],
    ['publish_form', null, 'The extraction form is not published yet', 'Publish it, so that people can answer its questions.'],
    ['extract_reports', 1, '1 article to extract', 'Answer the questions of each article, then finish it.'],
    ['extract_reports', 4, '4 articles to extract', 'Answer the questions of each article, then finish it.'],
    ['publish_extraction', 1, 'Data of 1 article to publish', 'Open each article, compare the answers if two people gave them, and publish.'],
    ['publish_extraction', 5, 'Data of 5 articles to publish', 'Open each article, compare the answers if two people gave them, and publish.'],
    ['choose_quality_tool', null, 'No quality tool chosen yet', 'The data of every article in the review is published. This step is optional: without it, go to Reporting.'],
    ['assess_reports', 2, '2 articles to assess', 'Answer the questions of each article, then finish it.'],
    ['publish_quality', 1, 'Assessment of 1 article to publish', 'Open each article, compare the answers if two people gave them, and publish.'],
    ['open_reporting', null, 'The answers of every article in the review are published', 'The flow diagram and the methods are in Reporting.'],
  ])('says why for %s with %s', async (labelKey, n, reason, context) => {
    const panel = await serveReason(labelKey, n);

    expect(panel.getByRole('heading', {level: 3, name: reason})).toHaveClass('text-base');
    expect(panel.getByText(context)).toHaveClass('text-muted-foreground');
  });

  it.each<[Action['label_key'], string, string]>([
    ['set_up_extraction', '2 articles to extract', 'Choose what data to extract from them.'],
    ['extract_reports', '2 articles to extract', 'Answer the questions of each article, then finish it.'],
    ['publish_extraction', 'Data of 2 articles to publish', 'Open each article, compare the answers if two people gave them, and publish.'],
    ['assess_reports', '2 articles to assess', 'Answer the questions of each article, then finish it.'],
    ['publish_quality', 'Assessments of 2 articles to publish', 'Open each article, compare the answers if two people gave them, and publish.'],
  ])('says for %s that the articles were selected outside prumo', async (labelKey, reason, line) => {
    const panel = await serveReason(labelKey, 2, true);

    expect(panel.getByRole('heading', {level: 3, name: reason})).toBeInTheDocument();
    expect(panel.getByText(`Selected outside prumo. ${line}`)).toBeInTheDocument();
  });

  it.each([null, undefined, 0])('says only "Next step" when the server sends %s for a figure', async (n) => {
    const panel = await serveReason('screen_full_text', n);

    expect(panel.getByRole('heading', {level: 3, name: 'Next step'})).toBeInTheDocument();
    expect(panel.getAllByText('Next step')).toHaveLength(1);
    expect(panel.queryByText('Full text')).toBeNull();
  });
});

describe('OverviewTab new project', () => {
  it('shows the entry actions and the state of the protocol instead of a next-step block', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenAddArticle} = renderTab();

    expect(await screen.findByText('No articles yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: 'Import articles'})).toHaveLength(1);
    expect(screen.queryByRole('link', {name: 'Import articles'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Search PubMed'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=protocol&protocolTab=search',
    );
    expect(screen.getByText(/The protocol has 3 needed fields left\./)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Open the protocol'})).toHaveAttribute('href', expect.stringMatching(/tab=protocol$/));
    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));
    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
  });

  it('says when the protocol needs nothing more', async () => {
    serve({...NEW_PROJECT, protocol: {inclusion_criteria: 2, exclusion_reasons: 1, needed_missing: 0, needed_total: 16, to_register: 0}});
    renderTab();

    expect(await screen.findByText(/All needed fields of the protocol are filled\./)).toBeInTheDocument();
  });

  it('opens the chosen import method', async () => {
    serve({...NEW_PROJECT, next_action: {label_key: 'import_references', href: '?tab=articles'}});
    const {onOpenImport} = renderTab();

    await userEvent.click(await screen.findByRole('button', {name: 'Import articles'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'File from a reference manager'}));

    expect(onOpenImport).toHaveBeenCalledWith('ris');
  });

  it('offers a viewer of a new project nothing to add, and says who can', async () => {
    serve({...NEW_PROJECT, ...VIEWER});
    renderTab();

    expect(await screen.findByText('No articles yet')).toBeInTheDocument();
    expect(screen.getByText('A manager or a reviewer adds the articles. They will show here.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Import articles'})).toBeNull());
    expect(screen.queryByRole('link', {name: 'Search PubMed'})).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
