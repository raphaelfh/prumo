/**
 * The external selection entry and its sheet: every member reads each report's
 * source and date; only a manager sees overlaps and the Remove actions.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {articleKeys} from '@/lib/query-keys/articles';
import {screeningKeys} from '@/lib/query-keys/screening';

vi.mock('@/services/externalSelectionService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/externalSelectionService')>()),
  fetchExternalSelection: vi.fn(),
  removeExternalSelections: vi.fn(),
  previewExternalSelection: vi.fn(),
  putExternalSelection: vi.fn(),
}));

import {ExternalSelectionEntry} from '@/components/articles/ExternalSelectionEntry';
import {removeExternalSelections, fetchExternalSelection} from '@/services/externalSelectionService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});
const ITEMS = [
  {
    article_id: 'a1',
    title: 'Registry trial',
    source: 'Hand search',
    selected_on: '2026-03-12',
    note: 'From list X',
    selected_at: '2026-03-13T10:00:00Z',
    overlap: false,
  },
  {
    article_id: 'a2',
    title: 'Excluded trial',
    source: 'Registry',
    selected_on: null,
    note: null,
    selected_at: '2026-03-13T10:00:00Z',
    overlap: true,
  },
];

function renderEntry(isManager: boolean) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <ExternalSelectionEntry projectId="p1" isManager={isManager} />
    </QueryClientProvider>,
  );
  return {invalidate};
}

function listing(items: typeof ITEMS = ITEMS, overlap: number | null = 1) {
  return ok({items, count: items.length, overlap_count: overlap});
}

async function openSheet(user: ReturnType<typeof userEvent.setup>, count = 2) {
  await user.click(await screen.findByRole('button', {name: `External selection (${count})`}));
  return screen.findByRole('dialog');
}

const rowOf = (sheet: HTMLElement, title: string) => within(sheet).getByText(title).closest('li') as HTMLElement;

describe('ExternalSelectionEntry and sheet', () => {
  beforeEach(() => {
    vi.mocked(fetchExternalSelection).mockReset();
    vi.mocked(removeExternalSelections).mockReset();
  });

  it('renders nothing at zero selections', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing([], 0));
    renderEntry(true);
    await waitFor(() => expect(fetchExternalSelection).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(screen.queryByTestId('external-selection-skeleton')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', {name: /External selection/})).not.toBeInTheDocument();
  });

  it('shows a skeleton while loading', () => {
    vi.mocked(fetchExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    renderEntry(true);
    expect(screen.getByTestId('external-selection-skeleton')).toBeInTheDocument();
  });

  it('offers a retry when the read fails', async () => {
    vi.mocked(fetchExternalSelection)
      .mockResolvedValueOnce(fail(new Error('boom')))
      .mockResolvedValueOnce(listing());
    const user = userEvent.setup();
    renderEntry(true);
    await user.click(await screen.findByRole('button', {name: 'Retry external selection'}));
    expect(await screen.findByRole('button', {name: 'External selection (2)'})).toBeInTheDocument();
  });

  it('shows a member the source and date read-only, without overlap or remove', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing(ITEMS.map((i) => ({...i, overlap: null})) as never, null));
    const user = userEvent.setup();
    renderEntry(false);
    const sheet = await openSheet(user);
    expect(within(sheet).getByText('Registry trial')).toBeInTheDocument();
    expect(within(sheet).getByText('Source: Hand search')).toBeInTheDocument();
    expect(within(sheet).getByText('Selected: Mar 12, 2026')).toBeInTheDocument();
    expect(within(sheet).getByText('Selected: date not recorded')).toBeInTheDocument();
    expect(within(sheet).getByText('From list X')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', {name: /Remove/})).not.toBeInTheDocument();
    expect(within(sheet).queryByText('Excluded in screening')).not.toBeInTheDocument();
  });

  it('shows a manager the overlap and the remove actions', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing());
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user);
    const excluded = rowOf(sheet, 'Excluded trial');
    expect(within(excluded).getByText('Excluded in screening')).toBeInTheDocument();
    expect(within(excluded).getByText('Out of the external scope until you remove this selection')).toBeInTheDocument();
    expect(within(rowOf(sheet, 'Registry trial')).queryByText('Excluded in screening')).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', {name: 'Remove Registry trial'})).toBeInTheDocument();
    expect(within(sheet).getByRole('button', {name: 'Remove Excluded trial'})).toBeInTheDocument();
    expect(within(sheet).getByRole('button', {name: 'Remove all'})).toBeInTheDocument();
  });

  it('removes one selection after a confirm and refreshes every read', async () => {
    vi.mocked(fetchExternalSelection)
      .mockResolvedValueOnce(listing())
      .mockResolvedValue(listing([ITEMS[0]], 0));
    vi.mocked(removeExternalSelections).mockResolvedValue(ok({removed: 1}));
    const user = userEvent.setup();
    const {invalidate} = renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove Excluded trial'}));
    expect(removeExternalSelections).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', {name: 'Remove'}));
    expect(removeExternalSelections).toHaveBeenCalledWith('p1', ['a2']);
    await waitFor(() => expect(within(sheet).queryByText('Excluded trial')).not.toBeInTheDocument());
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
  });

  it('leaves the selection alone when the confirm is cancelled', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing());
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove Excluded trial'}));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', {name: 'Cancel'}));
    expect(removeExternalSelections).not.toHaveBeenCalled();
    expect(within(sheet).getByText('Excluded trial')).toBeInTheDocument();
  });

  it('disables the row and says Removing... while the request is in flight', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing());
    vi.mocked(removeExternalSelections).mockReturnValue(new Promise<never>(() => {}));
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove Registry trial'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove'}));
    const busy = await within(rowOf(sheet, 'Registry trial')).findByRole('button', {name: 'Removing...'});
    expect(busy).toBeDisabled();
  });

  it('reports a failed removal on its row and lets the manager retry', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing());
    vi.mocked(removeExternalSelections).mockResolvedValue(fail(new ApiError('FORBIDDEN', 'No', 403)));
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove Registry trial'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove'}));
    const row = rowOf(sheet, 'Registry trial');
    expect(await within(row).findByText('Could not remove this selection')).toBeInTheDocument();
    expect(within(row).getByRole('button', {name: 'Remove Registry trial'})).toBeEnabled();
    expect(within(rowOf(sheet, 'Excluded trial')).queryByText('Could not remove this selection')).not.toBeInTheDocument();
  });

  it('removes every selection in one request after a confirm', async () => {
    vi.mocked(fetchExternalSelection)
      .mockResolvedValueOnce(listing())
      .mockResolvedValue(listing([], 0));
    vi.mocked(removeExternalSelections).mockResolvedValue(ok({removed: 2}));
    const user = userEvent.setup();
    const {invalidate} = renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove all'}));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Remove all 2 selections?')).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', {name: 'Remove all'}));
    await waitFor(() => expect(removeExternalSelections).toHaveBeenCalledTimes(1));
    expect(removeExternalSelections).toHaveBeenCalledWith('p1', ['a1', 'a2']);
    expect(await within(sheet).findByText('No reports are externally selected.')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
  });

  it('removes 100 selections with a single request', async () => {
    const many = Array.from({length: 100}, (_, i) => ({...ITEMS[0], article_id: `m${i}`, title: `Trial ${i}`}));
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing(many, 0));
    vi.mocked(removeExternalSelections).mockResolvedValue(ok({removed: 100}));
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user, 100);
    await user.click(within(sheet).getByRole('button', {name: 'Remove all'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove all'}));
    await waitFor(() => expect(removeExternalSelections).toHaveBeenCalledTimes(1));
    expect(vi.mocked(removeExternalSelections).mock.calls[0][1]).toHaveLength(100);
  });

  it('says so when removing all fails, and removes nothing locally', async () => {
    vi.mocked(fetchExternalSelection).mockResolvedValue(listing());
    vi.mocked(removeExternalSelections).mockResolvedValue(fail(new ApiError('NOT_FOUND', 'Gone', 404)));
    const user = userEvent.setup();
    renderEntry(true);
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('button', {name: 'Remove all'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Remove all'}));
    expect(await within(sheet).findByText('Could not remove every selection')).toBeInTheDocument();
    expect(removeExternalSelections).toHaveBeenCalledTimes(1);
  });
});
