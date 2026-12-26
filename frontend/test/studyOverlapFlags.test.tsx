/**
 * The overlap flags of a report: a manager flags and decides, every other member reads.
 * A flag records a suspected shared dataset; it merges and counts nothing.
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
  postOverlapFlag: vi.fn(),
  patchOverlapFlag: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));
vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({
  useLibraryArticlesQuery: () => ({
    data: [
      {id: 'a1', title: 'ACME full paper', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2024},
      {id: 'a2', title: 'ACME abstract', doi: null, pmid: null, authors: null, journal_title: null, publication_year: 2024},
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
import {fetchStudies, patchOverlapFlag, postOverlapFlag, type StudiesRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const FLAG = {
  id: 'f1', article_a: 'a1', article_b: 'a9', title_a: 'ACME full paper', title_b: 'Cohort twin paper',
  reason: 'Same registry cohort', status: 'open' as const, created_by: 'u1', created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z', decided_by: null, decided_by_name: null, decided_at: null,
}; // fmt: skip

const STUDIES: StudiesRead = {overlap_flags: [FLAG], studies: []};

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

async function flagTwin() {
  await userEvent.click(await screen.findByRole('button', {name: 'Flag suspected overlap'}));
  const dialog = await screen.findByRole('dialog', {name: 'Flag suspected overlap'});
  await userEvent.type(within(dialog).getByRole('searchbox', {name: 'Search the project reports'}), 'twin');
  await userEvent.click(await within(dialog).findByRole('button', {name: /Cohort twin paper/}));
  return dialog;
}

describe('overlap flags', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists the flags of this report with the other report, the reason and the status', async () => {
    setup('reviewer');
    const list = await screen.findByRole('list', {name: 'Suspected overlaps'});
    const item = within(list).getByRole('listitem');
    expect(within(item).getByText('Cohort twin paper')).toBeInTheDocument();
    expect(within(item).getByText('Same registry cohort')).toBeInTheDocument();
    expect(within(item).getByText('Open')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', {name: /Status of/})).toBeNull();
  });

  it('names the other report whichever side this one is on, and hides flags of other reports', async () => {
    setup('reviewer', 'a9');
    const item = within(await screen.findByRole('list', {name: 'Suspected overlaps'})).getByRole('listitem');
    expect(within(item).getByText('ACME full paper')).toBeInTheDocument();
  });

  it('says a flag merges and counts nothing', async () => {
    setup('reviewer');
    expect(await screen.findByText(/merges and counts nothing/)).toBeInTheDocument();
  });

  it('says so when this report has no flag', async () => {
    setup('manager', 'a2');
    expect(await screen.findByText('No suspected overlaps.')).toBeInTheDocument();
  });

  it('lets a manager decide a flag', async () => {
    vi.mocked(patchOverlapFlag).mockResolvedValue(ok({...FLAG, status: 'confirmed'}));
    setup();
    await userEvent.click(await screen.findByRole('combobox', {name: 'Status of the overlap with Cohort twin paper'}));
    await userEvent.click(await screen.findByRole('option', {name: 'Confirmed'}));
    await waitFor(() => expect(patchOverlapFlag).toHaveBeenCalledWith('p1', 'f1', {status: 'confirmed'}));
  });

  it('caps the reason at the server maximum of 1000 characters', async () => {
    setup('manager', 'a2');
    const dialog = await flagTwin();
    expect(within(dialog).getByRole('textbox', {name: 'Why do these reports overlap?'})).toHaveAttribute(
      'maxlength',
      '1000',
    );
  });

  it('lets a manager flag another report with a reason', async () => {
    vi.mocked(postOverlapFlag).mockResolvedValue(ok({...FLAG, id: 'f2'}));
    const {invalidate} = setup('manager', 'a2');
    const dialog = await flagTwin();
    const confirm = within(dialog).getByRole('button', {name: 'Flag overlap'});
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole('textbox', {name: 'Why do these reports overlap?'}), 'Same cohort');
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(postOverlapFlag).toHaveBeenCalledWith('p1', {article_a: 'a2', article_b: 'a9', reason: 'Same cohort'}),
    );
    expect(invalidate.mock.calls.map(([f]) => f?.queryKey)).toContainEqual(screeningKeys.studies('p1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not offer a report that is already flagged with this one', async () => {
    setup('manager', 'a1');
    await userEvent.click(await screen.findByRole('button', {name: 'Flag suspected overlap'}));
    const dialog = await screen.findByRole('dialog', {name: 'Flag suspected overlap'});
    await userEvent.type(within(dialog).getByRole('searchbox', {name: 'Search the project reports'}), 'twin');
    expect(await within(dialog).findByText('No report matches this search.')).toBeInTheDocument();
  });

  it('explains a flag that already exists', async () => {
    vi.mocked(postOverlapFlag).mockResolvedValue(fail(new ApiError('STUDY_FLAG_EXISTS', 'x', 409)));
    setup('manager', 'a2');
    const dialog = await flagTwin();
    await userEvent.type(within(dialog).getByRole('textbox', {name: 'Why do these reports overlap?'}), 'Same');
    await userEvent.click(within(dialog).getByRole('button', {name: 'Flag overlap'}));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already flagged');
  });

  it('offers no flag action to a reviewer', async () => {
    setup('reviewer', 'a2');
    await screen.findByText('No suspected overlaps.');
    expect(screen.queryByRole('button', {name: 'Flag suspected overlap'})).toBeNull();
  });
});
