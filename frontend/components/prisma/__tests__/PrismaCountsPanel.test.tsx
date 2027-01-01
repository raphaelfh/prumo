/**
 * PrismaCountsPanel — the PRISMA tab's numbers. Blind review: the payload has
 * no pending or in-conflict count, and the panel never shows one.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

// A session token: apiClient refuses to send a request without one.
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {PrismaCountsPanel} from '@/components/prisma/PrismaCountsPanel';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const PRISMA_URL = '*/api/v1/projects/:projectId/prisma';

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: code}}, {status});

const FT_OFF = {
  ta_included: 1,
  ta_maybe: 0,
  reports_assessed: null,
  reports_excluded_by_reason: null,
  reports_included: null,
  reports_not_retrieved: null,
  full_text_in_progress: null,
  studies_included: null,
  studies_reconciled_at: null,
  studies_reconciled_reports: null,
  studies_current_reports: null,
  invariant_violations: [] as string[],
};

const COUNTS = {
  identified: [
    {source: 'pubmed', count: 3},
    {source: 'ris', count: 1},
  ],
  identified_total: 4,
  duplicates_removed: 1,
  records_not_found: 1,
  other_removed: 2,
  externally_selected: 0,
  selected_outside: 0,
  selected_outside_groups: [],
  screened: 3,
  not_yet_screened: 0,
  screened_decided: 3,
  excluded: 2,
  excluded_by_reason: [{reason: 'Not ML', count: 1}],
  excluded_reasons_differ: 1,
  excluded_without_reason: 0,
  sought_for_retrieval: 1,
  ...FT_OFF,
};

const FT_ON = {
  ta_included: 4,
  ta_maybe: 1,
  reports_not_retrieved: 1,
  reports_assessed: 3,
  reports_excluded_by_reason: [{reason: 'Wrong design', count: 1}],
  reports_included: 2,
  full_text_in_progress: false,
};

const CONFIG_URL = '*/api/v1/projects/:projectId/screening/config';

const CONFIG = {
  can_arbitrate: true,
  can_manage: true,
  can_review: true,
  enrolled: 3,
  exclusion_reasons: [],
  reviewer_capable: 3,
  reviewer_count: 2,
  full_text_reviewer_count: 3,
  full_text_enrolled: 3,
};

const EMPTY = {
  identified: [],
  identified_total: 0,
  duplicates_removed: 0,
  records_not_found: 0,
  other_removed: 3,
  externally_selected: 0,
  selected_outside: 0,
  selected_outside_groups: [],
  screened: 0,
  not_yet_screened: 0,
  screened_decided: 0,
  excluded: 0,
  excluded_by_reason: [],
  excluded_reasons_differ: 0,
  excluded_without_reason: 0,
  sought_for_retrieval: 0,
  ...FT_OFF,
};

function renderPanel() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <PrismaCountsPanel projectId="p1" />
    </QueryClientProvider>,
  );
}

describe('PrismaCountsPanel', () => {
  it('shows a busy region while loading', async () => {
    server.use(http.get(PRISMA_URL, () => new Promise<never>(() => {})));
    renderPanel();
    const region = await screen.findByRole('region', {name: 'Loading screening…'});
    expect(region).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the load error and retries', async () => {
    let calls = 0;
    server.use(
      http.get(PRISMA_URL, () => {
        calls += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
    );
    const user = userEvent.setup();
    renderPanel();

    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    expect(screen.getByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(calls).toBe(1);

    await user.click(screen.getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(calls).toBe(2));
  });

  it('says forbidden for a non-member', async () => {
    server.use(http.get(PRISMA_URL, () => fail(403, 'FORBIDDEN')));
    renderPanel();
    expect(await screen.findByText('You do not have permission to do this.')).toBeInTheDocument();
  });

  it('shows the empty state with the removed-for-other-reasons count', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EMPTY)));
    renderPanel();

    expect(await screen.findByText('No records screened yet')).toBeInTheDocument();
    expect(screen.getByText('Counts appear once screening starts.')).toBeInTheDocument();
    expect(screen.getByText('Records removed for other reasons').closest('p')).toHaveTextContent(
      /^Records removed for other reasons\s*3$/,
    );
    expect(screen.queryByText('Records screened')).toBeNull();
  });

  it.each([
    ['the empty state', EMPTY, 3],
    ['the counts', {...COUNTS, other_removed: 7}, 7],
  ])('PRISMA before screening names the articles as not screened in prumo, in %s', async (_, counts, n) => {
    server.use(http.get(PRISMA_URL, () => ok({...counts, screening_began: false})));
    renderPanel();
    const label = await screen.findByText('Not screened in prumo');
    expect(label.closest('tr, p')).toHaveTextContent(new RegExp(`^Not screened in prumo\\s*${n}$`));
    expect(screen.queryByText('Records removed for other reasons')).toBeNull();
  });

  it("tells the AI's exclusions and inclusions apart from people's, and shows neither line at zero", async () => {
    const ai = {...COUNTS, ...FT_ON, full_text_in_progress: true, excluded: 5, excluded_by_automation: 3, kept_by_automation: 2};
    server.use(http.get(PRISMA_URL, () => ok(ai)));
    const {unmount} = renderPanel();
    expect(await screen.findByRole('row', {name: 'By a person 2'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'By automation tools (AI) 3'})).toBeInTheDocument();
    // The reasons are people's: under their line and further in, never a third part of the total.
    const names = screen.getAllByRole('rowheader').map((one) => one.textContent);
    const reasons = names.slice(names.indexOf('By a person') + 1, names.indexOf('Records included at title/abstract'));
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) expect(screen.getByRole('rowheader', {name: reason!})).toHaveClass('pl-8');
    expect(names.indexOf('By automation tools (AI)')).toBe(names.indexOf('By a person') - 1);
    expect(screen.getByRole('row', {name: 'Kept by automation tools (AI) 2'})).toBeInTheDocument();
    unmount();
    server.use(http.get(PRISMA_URL, () => ok({...ai, excluded_by_automation: 0, kept_by_automation: 0})));
    renderPanel();
    expect(await screen.findByText('Records screened')).toBeInTheDocument();
    expect(screen.queryByText(/By a person|automation/)).toBeNull();
  });

  it('shows the counts, not the empty state, when records only wait to be screened', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...EMPTY, not_yet_screened: 4})));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Not yet screened 4'})).toBeInTheDocument();
    expect(screen.queryByText('No records screened yet')).toBeNull();
  });

  it.each([
    ['the counts without the row', COUNTS, 'Records screened'],
    ['the empty state', EMPTY, 'No records screened yet'],
  ])('shows %s when an older server sends no "Not yet screened"', async (_, counts, shown) => {
    server.use(http.get(PRISMA_URL, () => ok({...counts, not_yet_screened: undefined})));
    renderPanel();
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryByText('Not yet screened')).toBeNull();
  });

  const EXTERNAL = {
    ...COUNTS,
    other_removed: 1,
    externally_selected: 1,
    selected_outside: 3,
    selected_outside_groups: [
      {source: 'Hand search', selected_on: '2026-03-12', count: 2},
      {source: 'Registry', selected_on: null, count: 1},
    ],
  };

  it('shows each external group with its source, date and count', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EXTERNAL)));
    renderPanel();
    const section = await screen.findByRole('region', {name: 'Selected outside prumo'});
    const rows = within(section).getAllByRole('row').map((row) => row.textContent);
    expect(rows).toEqual([
      'Selected outside prumo (Hand search, Mar 12, 2026)2',
      'Selected outside prumo (Registry, date not recorded)1',
      'Screened before selectionNot recorded',
    ]);
    // A source name of 200 characters without spaces wraps instead of widening the table.
    for (const header of within(section).getAllByRole('rowheader')) expect(header).toHaveClass('wrap-anywhere');
  });

  it('does not let a UTC calendar date drift with the local time zone', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        ok({...EXTERNAL, selected_outside_groups: [{source: 'Hand search', selected_on: '2026-01-01', count: 3}]})),
    );
    renderPanel();
    expect(await screen.findByText('Selected outside prumo (Hand search, Jan 1, 2026)')).toBeInTheDocument();
  });

  it('says "Not recorded" for the screening done before selection, never zero', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EXTERNAL)));
    renderPanel();
    const row = await screen.findByRole('row', {name: 'Screened before selection Not recorded'});
    expect(within(row).getByRole('cell')).toHaveTextContent(/^Not recorded$/);
    expect(within(row).queryByText('0')).not.toBeInTheDocument();
  });

  it('keeps the external section when nothing was screened inside prumo', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        ok({
          ...EMPTY,
          other_removed: 0,
          selected_outside: 3,
          selected_outside_groups: [{source: 'Registry', selected_on: null, count: 3}],
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByText('No records screened yet')).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Selected outside prumo (Registry, date not recorded) 3'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Screened before selection Not recorded'})).toBeInTheDocument();
  });

  it('renders no external section when nothing was selected outside', async () => {
    server.use(http.get(PRISMA_URL, () => ok(COUNTS)));
    renderPanel();
    await screen.findByText('Records screened');
    expect(screen.queryByText('Selected outside prumo')).not.toBeInTheDocument();
    expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
    expect(screen.queryByText('Screened before selection')).not.toBeInTheDocument();
  });

  it('renders identification and screening numbers', async () => {
    server.use(http.get(PRISMA_URL, () => ok(COUNTS)));
    renderPanel();

    expect(await screen.findByRole('heading', {name: 'PRISMA counts'})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Identification'})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Title and abstract screening'})).toBeInTheDocument();
    for (const name of [
      'PubMed 3',
      'Source not recorded 1',
      'Records identified 4',
      'Duplicates removed 1',
      'Records not retrieved from the source 1',
      'Records removed for other reasons 2',
      'Records screened 3',
      'Not yet screened 0',
      'Records excluded 2',
      'Not ML 1',
      'Reasons differ 1',
    ]) {
      expect(screen.getByRole('row', {name})).toBeInTheDocument();
    }
    // A zero breakdown line adds nothing to the excluded count.
    expect(screen.queryByText('No reason given')).toBeNull();
    expect(screen.queryByText(/conflict/i)).toBeNull();
    expect(screen.queryByText(/awaiting/i)).toBeNull();
  });

  it('says nothing of reasons when nobody gave one', async () => {
    const none = {...COUNTS, excluded_by_reason: [], excluded_reasons_differ: 0, excluded_without_reason: 2};
    server.use(http.get(PRISMA_URL, () => ok(none)));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Records excluded 2'})).toBeInTheDocument();
    expect(screen.queryByText('No reason given')).toBeNull();
  });

  it('shows the unique-studies line in the counts and in the empty state', async () => {
    const verified = {
      studies_included: 4,
      studies_reconciled_at: '2026-03-12T10:00:00Z',
      studies_reconciled_reports: 5,
      studies_current_reports: 5,
    };
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, ...verified})));
    const {unmount} = renderPanel();
    expect(await screen.findByRole('row', {name: 'Unique studies 4'})).toBeInTheDocument();
    expect(screen.getByText('Answered on Mar 12, 2026')).toBeInTheDocument();
    unmount();
    server.use(http.get(PRISMA_URL, () => ok({...EMPTY, ...verified})));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Unique studies 4'})).toBeInTheDocument();
  });

  it('shows that studies are not counted when nothing is screened yet', async () => {
    server.use(http.get(PRISMA_URL, () => ok(EMPTY)));
    renderPanel();
    expect(await screen.findByRole('row', {name: 'Unique studies Not counted yet'})).toBeInTheDocument();
  });

  it('full text off: records included at title/abstract, no maybe line, no reports box', async () => {
    server.use(http.get(PRISMA_URL, () => ok(COUNTS)));
    renderPanel();

    expect(await screen.findByRole('row', {name: 'Records included at title/abstract 1'})).toBeInTheDocument();
    // Without a full-text step a Maybe waits under Second look: it is no outcome, and the server counts none.
    expect(screen.queryByText(/Maybe/)).toBeNull();
    expect(screen.queryByRole('heading', {name: 'Full-text screening'})).toBeNull();
    expect(screen.queryByText('Reports included')).toBeNull();
  });

  it('gives every record screened its place, those marked Maybe and those without an outcome too', async () => {
    const counts = {...COUNTS, ...FT_ON, screened: 13, screened_decided: 12, excluded: 6, sought_for_retrieval: 6, ta_included: 5};
    server.use(http.get(PRISMA_URL, () => ok(counts)));
    renderPanel();

    for (const name of [
      'Records screened 13',
      'Records with an outcome 12',
      'Records excluded 6',
      'Records included at title/abstract 5',
      'Records marked Maybe at title/abstract 1',
    ]) {
      expect(await screen.findByRole('row', {name})).toBeInTheDocument();
    }
  });

  it('full text on: the reports box ends in Reports included', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, ...FT_ON})));
    renderPanel();

    expect(await screen.findByRole('heading', {name: 'Full-text screening'})).toBeInTheDocument();
    for (const name of [
      'Records included at title/abstract 4',
      'Reports sought for retrieval 1',
      'Reports not retrieved 1',
      'Reports assessed for eligibility 3',
      'Wrong design 1',
      'Reports included 2',
    ]) {
      expect(screen.getByRole('row', {name})).toBeInTheDocument();
    }
  });

  it('says that the included reports are those by screening once others came from outside', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...EXTERNAL, ...FT_ON})));
    renderPanel();

    expect(await screen.findByRole('row', {name: 'Reports included by screening 2'})).toBeInTheDocument();
    expect(screen.queryByRole('row', {name: /^Reports included \d/})).toBeNull();
  });

  it('shows "In progress" for the reports box while full text is in progress', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, ...FT_ON, full_text_in_progress: true})));
    renderPanel();

    expect(await screen.findByRole('row', {name: 'Reports assessed for eligibility In progress'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Reports included In progress'})).toBeInTheDocument();
    expect(screen.queryByRole('row', {name: 'Reports included 2'})).toBeNull();
  });

  it('names no method beside the counts: the Methods text says who decided', async () => {
    server.use(http.get(PRISMA_URL, () => ok({...COUNTS, ...FT_ON})), http.get(CONFIG_URL, () => ok(CONFIG)));
    renderPanel();
    await screen.findByRole('heading', {name: 'PRISMA counts'});
    expect(screen.queryByText(/arbitrator|independent reviewer/)).toBeNull();
  });

  it('keeps two "other" sources with different names apart, under their own keys', async () => {
    const errors = vi.spyOn(console, 'error');
    server.use(
      http.get(PRISMA_URL, () =>
        ok({
          ...COUNTS,
          identified: [
            {source: 'other', label: 'PsycINFO', count: 2},
            {source: 'other', label: 'CINAHL', count: 5},
          ],
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByRole('row', {name: 'PsycINFO 2'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'CINAHL 5'})).toBeInTheDocument();
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('names known sources and shows an unknown one as sent', async () => {
    server.use(
      http.get(PRISMA_URL, () =>
        ok({
          ...COUNTS,
          identified: [
            {source: 'zotero', count: 2},
            {source: 'manual', count: 1},
            {source: 'scopus', count: 4},
            {source: 'hand_search', count: 6},
          ],
          excluded_without_reason: 1,
        }),
      ),
    );
    renderPanel();

    expect(await screen.findByRole('row', {name: 'Zotero, source not recorded 2'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Manual 1'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Scopus 4'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'hand_search 6'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'No reason given 1'})).toBeInTheDocument();
  });

  it('lives under the family a PubMed import refreshes', () => {
    const family = screeningKeys.project('p1');
    expect(screeningKeys.prisma('p1').slice(0, family.length)).toEqual(family);
  });
});
