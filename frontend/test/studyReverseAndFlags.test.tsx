/**
 * Reversing a link (confirmed, history kept) and, below, the overlap flags of a report.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  fetchStudies: vi.fn(),
  deleteStudyReport: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({
  useLibraryArticlesQuery: () => ({
    data: [
      {id: 'a1', title: 'ACME full paper', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2024},
      {id: 'a9', title: 'Cohort twin paper', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2023},
    ],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/screening/useDuplicateGroups', () => ({
  useRemovedDuplicateIds: () => ({data: {article_ids: []}, isPending: false, isError: false, refetch: vi.fn()}),
}));

import {RelatedPublicationsPanel} from '@/components/articles/RelatedPublicationsPanel';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {deleteStudyReport, fetchStudies, type StudiesRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const LINK = {
  doi: null, pmid: null, publication_year: 2024, journal_title: null, created_by: 'u1',
  created_by_name: 'Ada', created_at: '2026-03-12T10:00:00Z', removed_at: null, removed_by: null, removed_by_name: null,
}; // fmt: skip

const STUDIES: StudiesRead = {
  overlap_flags: [],
  studies: [
    {
      id: 's1', label: 'ACME trial', created_by: 'u1', created_by_name: 'Ada', created_at: '2026-03-12T10:00:00Z',
      hidden_reports: 0,
      reports: [
        {...LINK, article_id: 'a1', title: 'ACME full paper', role: 'primary', justification: 'Full'},
        {...LINK, article_id: 'a2', title: 'ACME abstract', role: 'secondary', justification: 'Abstract'},
      ],
    },
  ],
}; // fmt: skip

function setup(role: 'manager' | 'reviewer' = 'manager', articleId = 'a1') {
  vi.mocked(useProjectMemberRole).mockReturnValue({role, isManager: role === 'manager', loading: false, reload: vi.fn()});
  vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <RelatedPublicationsPanel projectId="p1" articleId={articleId} />
    </QueryClientProvider>,
  );
  return {invalidate};
}

describe('reversing a link', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks first, naming the report, then reverses and refreshes studies and PRISMA only', async () => {
    vi.mocked(deleteStudyReport).mockResolvedValue(ok(STUDIES.studies[0]));
    const {invalidate} = setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Reverse the link of ACME abstract?')).toBeInTheDocument();
    expect(within(confirm).getByText(/stays in the project and keeps its screening and extraction/)).toBeInTheDocument();
    expect(deleteStudyReport).not.toHaveBeenCalled();
    await userEvent.click(within(confirm).getByRole('button', {name: 'Reverse link'}));
    await waitFor(() => expect(deleteStudyReport).toHaveBeenCalledWith('p1', 's1', 'a2'));
    const keys = invalidate.mock.calls.map(([f]) => f?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.studies('p1'), screeningKeys.prisma('p1')]));
    expect(keys).not.toContainEqual(screeningKeys.scope('p1', 'included'));
  });

  it('lists the reversed link in the history after the refetch', async () => {
    const reversed: StudiesRead = {
      ...STUDIES,
      studies: [
        {
          ...STUDIES.studies[0],
          reports: [
            STUDIES.studies[0].reports[0],
            {...STUDIES.studies[0].reports[1], removed_at: '2026-03-13T10:00:00Z', removed_by: 'u1', removed_by_name: 'Ada'},
          ],
        },
      ],
    };
    vi.mocked(deleteStudyReport).mockResolvedValue(ok(reversed.studies[0]));
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    vi.mocked(fetchStudies).mockResolvedValue(ok(reversed));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Reverse link'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const history = await screen.findByRole('list', {name: 'History'});
    expect(within(history).getByText('ACME abstract')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Reverse link of ACME abstract'})).toBeNull();
  });

  it('cancelling writes nothing', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Cancel'}));
    expect(deleteStudyReport).not.toHaveBeenCalled();
  });

  it('shows the refusal and stays open', async () => {
    vi.mocked(deleteStudyReport).mockResolvedValue(fail(new ApiError('SERVER_ERROR', 'x', 500)));
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Reverse link'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reversed');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('closes when the link is already reversed (404): the list refetches and shows the history', async () => {
    vi.mocked(deleteStudyReport).mockResolvedValue(fail(new ApiError('NOT_FOUND', 'x', 404)));
    setup();
    await userEvent.click(await screen.findByRole('button', {name: 'Reverse link of ACME abstract'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Reverse link'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(fetchStudies).toHaveBeenCalledTimes(2));
  });

  it('is not offered to a member who is not a manager', async () => {
    setup('reviewer');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(screen.queryByRole('button', {name: /Reverse link of/})).toBeNull();
  });
});
