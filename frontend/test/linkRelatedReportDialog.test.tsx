/**
 * Linking a report: search the library, compare identifiers side by side, choose a role,
 * give the justification, and write. A manager-only flow; the server's 409s are explained
 * one by one and never retried silently.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {articleKeys} from '@/lib/query-keys/articles';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  postStudy: vi.fn(),
  postStudyReport: vi.fn(),
}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({useLibraryArticlesQuery: vi.fn()}));
vi.mock('@/hooks/screening/useDuplicateGroups', () => ({
  useRemovedDuplicateIds: () => ({data: {article_ids: []}, isPending: false, isError: false, refetch: vi.fn()}),
}));

import {LinkRelatedReportDialog} from '@/components/articles/LinkRelatedReportDialog';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';
import {postStudy, postStudyReport, type StudyRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const ARTICLES = [
  {id: 'a1', title: 'ACME full paper', doi: '10.1/acme', pmid: '111', authors: ['Smith J'], publication_year: 2024},
  {id: 'a2', title: 'ACME conference abstract', doi: null, pmid: '222', authors: ['Smith J'], publication_year: 2023},
  {id: 'a3', title: 'Unrelated cohort', doi: null, pmid: null, authors: null, publication_year: 2020},
  {id: 'a4', title: 'ACME already linked', doi: null, pmid: null, authors: null, publication_year: 2022},
];
const CURRENT = {id: 'a1', title: 'ACME full paper', authors: ['Smith J'], year: 2024, doi: '10.1/acme', pmid: '111'};

const LINK = {
  doi: null,
  pmid: null,
  publication_year: 2024,
  journal_title: 'Lancet',
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  removed_at: null,
  removed_by: null,
  removed_by_name: null,
};

const STUDY: StudyRead = {
  id: 's1',
  label: 'ACME trial',
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  hidden_reports: 0,
  reports: [{...LINK, article_id: 'a1', title: 'ACME full paper', role: 'primary', justification: 'Full results'}],
};

function setup(props: Partial<React.ComponentProps<typeof LinkRelatedReportDialog>> = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <LinkRelatedReportDialog
        projectId="p1"
        current={CURRENT}
        study={null}
        linkedLabels={new Map([['a4', 'Other study']])}
        open
        onOpenChange={onOpenChange}
        {...props}
      />
    </QueryClientProvider>,
  );
  return {invalidate, onOpenChange};
}

async function pick(query: string, title: RegExp | string) {
  await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), query);
  await userEvent.click(await screen.findByRole('button', {name: title}));
}

const justify = (text: string) =>
  userEvent.type(screen.getByRole('textbox', {name: 'Why are these one study?'}), text);
const confirm = () => userEvent.click(screen.getByRole('button', {name: 'Link reports'}));

describe('LinkRelatedReportDialog (write)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue({
      data: ARTICLES,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
  });

  it('opens on the search with no comparison yet', () => {
    setup();
    expect(screen.getByRole('dialog', {name: 'Link a related report'})).toBeInTheDocument();
    expect(screen.queryByRole('table', {name: 'Compare the two reports'})).toBeNull();
  });

  it('compares the two reports once one is chosen', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    expect(screen.getByRole('table', {name: 'Compare the two reports'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'PMID 111 222'})).toBeInTheDocument();
  });

  it('closes on cancel', async () => {
    const {onOpenChange} = setup();
    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows no form and keeps Link disabled until a report is chosen', () => {
    setup();
    expect(screen.getByRole('button', {name: 'Link reports'})).toBeDisabled();
    expect(screen.queryByRole('textbox', {name: 'Why are these one study?'})).toBeNull();
  });

  it('keeps Link disabled until the justification is written, blank text not counting', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    const link = screen.getByRole('button', {name: 'Link reports'});
    expect(link).toBeDisabled();
    await justify('   ');
    expect(link).toBeDisabled();
    await justify('Same cohort');
    expect(link).toBeEnabled();
  });

  it('creates a study with both reports, this report primary, then closes', async () => {
    vi.mocked(postStudy).mockResolvedValue(ok(STUDY));
    const {onOpenChange} = setup();
    await pick('conference', /ACME conference abstract/);
    await userEvent.clear(screen.getByRole('textbox', {name: 'Study label'}));
    await userEvent.type(screen.getByRole('textbox', {name: 'Study label'}), 'ACME trial');
    await justify('Same cohort');
    await confirm();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(postStudy).toHaveBeenCalledTimes(1);
    expect(postStudy).toHaveBeenCalledWith('p1', {
      label: 'ACME trial',
      reports: [
        {article_id: 'a1', role: 'primary', justification: 'Same cohort'},
        {article_id: 'a2', role: 'secondary', justification: 'Same cohort'},
      ],
    });
    expect(postStudyReport).not.toHaveBeenCalled();
  });

  it('refreshes the studies and PRISMA reads, and nothing the write did not change', async () => {
    vi.mocked(postStudy).mockResolvedValue(ok(STUDY));
    const {invalidate, onOpenChange} = setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same cohort');
    await confirm();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.studies('p1'), screeningKeys.prisma('p1')]));
    expect(keys).not.toContainEqual(screeningKeys.records('p1'));
    expect(keys).not.toContainEqual(screeningKeys.project('p1'));
    expect(keys).not.toContainEqual(articleKeys.library('p1'));
  });

  it('defaults the label to this report title', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    expect(screen.getByRole('textbox', {name: 'Study label'})).toHaveValue('ACME full paper');
  });

  it('swaps the primary when the chosen report is made primary', async () => {
    vi.mocked(postStudy).mockResolvedValue(ok(STUDY));
    setup();
    await pick('conference', /ACME conference abstract/);
    await userEvent.click(screen.getByRole('combobox', {name: 'Role of the selected report'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Primary'}));
    await justify('Abstract is first');
    await confirm();
    await waitFor(() => expect(postStudy).toHaveBeenCalled());
    expect(vi.mocked(postStudy).mock.calls[0][1].reports).toEqual([
      {article_id: 'a1', role: 'secondary', justification: 'Abstract is first'},
      {article_id: 'a2', role: 'primary', justification: 'Abstract is first'},
    ]);
  });

  it('keeps Link disabled while the study label is blank', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same cohort');
    await userEvent.clear(screen.getByRole('textbox', {name: 'Study label'}));
    expect(screen.getByRole('button', {name: 'Link reports'})).toBeDisabled();
  });

  it('adds one report to an existing study with no label field and no second primary', async () => {
    vi.mocked(postStudyReport).mockResolvedValue(ok(STUDY));
    const {onOpenChange} = setup({study: STUDY});
    await pick('conference', /ACME conference abstract/);
    expect(screen.queryByRole('textbox', {name: 'Study label'})).toBeNull();
    await userEvent.click(screen.getByRole('combobox', {name: 'Role of the selected report'}));
    expect(screen.queryByRole('option', {name: 'Primary'})).toBeNull();
    await userEvent.keyboard('{Escape}');
    await justify('Abstract');
    await confirm();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(postStudyReport).toHaveBeenCalledWith('p1', 's1', {
      article_id: 'a2',
      role: 'secondary',
      justification: 'Abstract',
    });
    expect(postStudy).not.toHaveBeenCalled();
  });

  it('offers primary when the study has no live primary left', async () => {
    const noPrimary: StudyRead = {...STUDY, reports: [{...STUDY.reports[0], role: 'secondary'}]};
    setup({study: noPrimary});
    await pick('conference', /ACME conference abstract/);
    await userEvent.click(screen.getByRole('combobox', {name: 'Role of the selected report'}));
    expect(await screen.findByRole('option', {name: 'Primary'})).toBeInTheDocument();
  });

  it('explains an already-linked 409, stays open, and does not retry', async () => {
    vi.mocked(postStudy).mockResolvedValue(fail(new ApiError('STUDY_ARTICLE_ALREADY_LINKED', 'x', 409)));
    const {onOpenChange} = setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One of these reports is already linked to a study. Reverse that link first.',
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(postStudy).toHaveBeenCalledTimes(1);
  });

  it('explains a primary-exists 409 differently, on the add flow', async () => {
    vi.mocked(postStudyReport).mockResolvedValue(fail(new ApiError('STUDY_PRIMARY_EXISTS', 'x', 409)));
    setup({study: STUDY});
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This study already has a primary report. Reverse it first, or link this one as secondary.',
    );
    expect(postStudyReport).toHaveBeenCalledTimes(1);
  });

  it('explains a primary that was removed as a duplicate, not the generic primary-exists message', async () => {
    const removed = new ApiError('STUDY_PRIMARY_EXISTS', 'x', 409, undefined, {
      reason: 'primary_is_removed_duplicate',
      article_id: 'a1',
    });
    vi.mocked(postStudyReport).mockResolvedValue(fail(removed));
    setup({study: STUDY});
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('removed as a duplicate');
    expect(alert).not.toHaveTextContent('already has a primary report');
  });

  it('says in the create flow that this report gets the other role', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    expect(screen.getByText('This report gets the other role.')).toBeInTheDocument();
  });

  it('does not show the role hint when adding to an existing study', async () => {
    setup({study: STUDY});
    await pick('conference', /ACME conference abstract/);
    expect(screen.queryByText('This report gets the other role.')).toBeNull();
  });

  it('caps the study label and the justification at the server maxima', async () => {
    setup();
    await pick('conference', /ACME conference abstract/);
    expect(screen.getByRole('textbox', {name: 'Study label'})).toHaveAttribute('maxlength', '200');
    expect(screen.getByRole('textbox', {name: 'Why are these one study?'})).toHaveAttribute('maxlength', '2000');
  });

  it('explains a 404 as a report that is no longer available', async () => {
    vi.mocked(postStudy).mockResolvedValue(fail(new ApiError('NOT_FOUND', 'x', 404)));
    setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
  });

  it('shows a generic message for any other failure', async () => {
    vi.mocked(postStudy).mockResolvedValue(fail(new Error('boom')));
    setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('The reports could not be linked. Try again.');
  });

  it('clears the message when another report is chosen', async () => {
    vi.mocked(postStudy).mockResolvedValue(fail(new ApiError('STUDY_ARTICLE_ALREADY_LINKED', 'x', 409)));
    setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    await screen.findByRole('alert');
    await userEvent.clear(screen.getByRole('searchbox', {name: 'Search the project reports'}));
    await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), 'unrelated');
    await userEvent.click(await screen.findByRole('button', {name: /Unrelated cohort/}));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('disables the form and shows progress while the write is in flight', async () => {
    let release: (value: ReturnType<typeof ok>) => void = () => {};
    vi.mocked(postStudy).mockReturnValue(new Promise((resolve) => (release = resolve)) as never);
    setup();
    await pick('conference', /ACME conference abstract/);
    await justify('Same');
    await confirm();
    const busy = await screen.findByRole('button', {name: 'Linking…'});
    expect(busy).toBeDisabled();
    expect(screen.getByRole('textbox', {name: 'Why are these one study?'})).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', {name: 'Cancel'})).toBeDisabled();
    release(ok(STUDY));
  });
});
