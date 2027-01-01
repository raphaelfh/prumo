/**
 * The unique-studies line of the PRISMA tab: no number until a manager answers whether two
 * reports describe one study, then the number and the date; only a manager answers or takes it back.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  putReconciliation: vi.fn(),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: vi.fn()}));

import {StudiesReconciliation} from '@/components/prisma/StudiesReconciliation';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {putReconciliation} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const INCLUDED = {reports_assessed: null, reports_included: null, full_text_in_progress: null, ta_included: 9};
const ASK = 'No, or they are already linked';

const UNVERIFIED = {
  studies_included: null,
  studies_reconciled_at: null,
  studies_reconciled_reports: null,
  studies_current_reports: null,
  externally_selected: 0,
  ...INCLUDED,
};
const VERIFIED = {
  studies_included: 7,
  studies_reconciled_at: '2026-03-12T10:00:00Z',
  studies_reconciled_reports: 9,
  studies_current_reports: 9,
  externally_selected: 0,
  ...INCLUDED,
};

function setup(counts: typeof VERIFIED | typeof UNVERIFIED, role: 'manager' | 'reviewer' = 'manager') {
  vi.mocked(useProjectMemberRole).mockReturnValue({role, isManager: role === 'manager', loading: false, reload: vi.fn()});
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <StudiesReconciliation projectId="p1" counts={counts} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return {invalidate};
}

describe('StudiesReconciliation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gives no number and asks the question while nobody answered it', () => {
    setup(UNVERIFIED);
    expect(screen.getByRole('row', {name: 'Unique studies Not counted yet'})).toBeInTheDocument();
    expect(screen.getByText('Do any of the 9 included reports describe the same study?')).toBeInTheDocument();
  });

  it('says when it will be asked while nothing is included', () => {
    setup({...UNVERIFIED, ta_included: 0});
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/counted once screening is finished/)).toBeInTheDocument();
  });

  it('shows the number and the date once verified', () => {
    setup(VERIFIED);
    expect(screen.getByRole('row', {name: 'Unique studies 7'})).toBeInTheDocument();
    expect(screen.getByText('Answered on Mar 12, 2026')).toBeInTheDocument();
    expect(screen.queryByText(/since this was answered/)).toBeNull();
  });

  it('shows zero as a number, never as not counted', () => {
    setup({...VERIFIED, studies_included: 0, studies_reconciled_reports: 0, studies_current_reports: 0});
    expect(screen.getByRole('row', {name: 'Unique studies 0'})).toBeInTheDocument();
  });

  it('notes the reports included since the answer, in the plural, and asks again', async () => {
    vi.mocked(putReconciliation).mockResolvedValue(ok({...VERIFIED, studies_current_reports: 12}));
    setup({...VERIFIED, studies_current_reports: 12});
    expect(screen.getByRole('row', {name: 'Unique studies 7'})).toBeInTheDocument();
    expect(screen.getByText('3 more reports are included since this was answered.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: ASK}));
    await waitFor(() => expect(putReconciliation).toHaveBeenCalledWith('p1', {reconciled: true}));
  });

  it('uses the singular form for one report', () => {
    setup({...VERIFIED, studies_current_reports: 10});
    expect(screen.getByText('1 more report is included since this was answered.')).toBeInTheDocument();
  });

  it('notes reports no longer included when the count went down', () => {
    setup({...VERIFIED, studies_current_reports: 8});
    expect(screen.getByText('1 report is no longer included since this was answered.')).toBeInTheDocument();
  });

  it('says the number counts the screening-included reports only when reports were selected outside', () => {
    setup({...VERIFIED, externally_selected: 2});
    expect(screen.getByText(/reports selected outside prumo are not counted/)).toBeInTheDocument();
  });

  it('lets a manager answer, then refreshes the PRISMA counts and the studies read', async () => {
    vi.mocked(putReconciliation).mockResolvedValue(ok(VERIFIED));
    const {invalidate} = setup(UNVERIFIED);
    await userEvent.click(screen.getByRole('button', {name: ASK}));
    await waitFor(() => expect(putReconciliation).toHaveBeenCalledWith('p1', {reconciled: true}));
    const keys = invalidate.mock.calls.map(([f]) => f?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([screeningKeys.prisma('p1'), screeningKeys.studies('p1')]));
  });

  it('asks before a manager takes the answer back, and cancelling writes nothing', async () => {
    vi.mocked(putReconciliation).mockResolvedValue(ok(UNVERIFIED));
    setup(VERIFIED);
    await userEvent.click(screen.getByRole('button', {name: 'Take the answer back'}));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/shows reports only/)).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(putReconciliation).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', {name: 'Take the answer back'}));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Take it back'}));
    await waitFor(() => expect(putReconciliation).toHaveBeenCalledWith('p1', {reconciled: false}));
  });

  it('offers other members no button', () => {
    setup({...UNVERIFIED}, 'reviewer');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('row', {name: 'Unique studies Not counted yet'})).toBeInTheDocument();
  });

  it('shows the refusal and disables the button while saving', async () => {
    let release: (value: ReturnType<typeof fail>) => void = () => {};
    vi.mocked(putReconciliation).mockReturnValue(new Promise((resolve) => (release = resolve)) as never);
    setup(UNVERIFIED);
    await userEvent.click(screen.getByRole('button', {name: ASK}));
    expect(await screen.findByRole('button', {name: 'Saving…'})).toBeDisabled();
    release(fail(new ApiError('FORBIDDEN', 'x', 403)));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved');
  });
});
