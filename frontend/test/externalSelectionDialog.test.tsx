/**
 * The preview-then-confirm dialog behind "Mark as externally selected": it
 * lists the titles that will enter and those an internal screening exclusion
 * keeps out, asks for a source, and writes through the service.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {articleKeys} from '@/lib/query-keys/articles';
import {screeningKeys} from '@/lib/query-keys/screening';
import {MAX_EXTERNAL_SELECTION_IDS, type ExternalPreviewRead} from '@/services/externalSelectionService';

vi.mock('@/services/externalSelectionService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/externalSelectionService')>()),
  previewExternalSelection: vi.fn(),
  putExternalSelection: vi.fn(),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';

import {ExternalSelectionDialog} from '@/components/articles/ExternalSelectionDialog';
import {previewExternalSelection, putExternalSelection} from '@/services/externalSelectionService';

const IDS = ['a1', 'a2', 'a3'];
const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

type PreviewItem = ExternalPreviewRead['items'][number];
const item = (article_id: string, status: PreviewItem['status'], title: string | null): PreviewItem => ({
  article_id,
  status,
  title,
});
const PREVIEW = {
  items: [
    item('a1', 'will_enter', 'Registry trial'),
    item('a2', 'overlap', 'Excluded trial'),
    item('a3', 'already_selected', 'Already in'),
  ],
  entering: 2,
  overlapping: 1,
  already_selected: 1,
  refused: 0,
};
const WRITE_RESULT = {selected: 2, already_selected: 1, overlapping: 1, skipped: []};

function renderDialog(onSelected = vi.fn(), onOpenChange = vi.fn(), articleIds: string[] = IDS) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <ExternalSelectionDialog
        projectId="p1"
        articleIds={articleIds}
        open
        onOpenChange={onOpenChange}
        onSelected={onSelected}
      />
    </QueryClientProvider>,
  );
  return {onSelected, onOpenChange, invalidate};
}

const confirm = () => screen.getByRole('button', {name: 'Select articles'});

describe('ExternalSelectionDialog', () => {
  beforeEach(() => {
    vi.mocked(previewExternalSelection).mockReset();
    vi.mocked(putExternalSelection).mockReset();
    vi.mocked(toast.success).mockReset();
  });

  it('shows a busy status while the preview loads and keeps confirm disabled', async () => {
    vi.mocked(previewExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    renderDialog();
    expect(await screen.findByRole('status')).toHaveTextContent('Checking the selected articles…');
    expect(confirm()).toBeDisabled();
  });

  it('shows the error with a retry that asks again', async () => {
    vi.mocked(previewExternalSelection)
      .mockResolvedValueOnce(fail(new Error('boom')))
      .mockResolvedValueOnce(ok(PREVIEW));
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByText('Could not check these articles')).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByText('2 articles will be selected')).toBeInTheDocument();
  });

  it('explains an empty outcome and keeps confirm disabled', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(
      ok({items: [], entering: 0, overlapping: 0, already_selected: 3, refused: 0}),
    );
    const user = userEvent.setup();
    renderDialog();
    expect(
      await screen.findByText('Nothing new to select: every article is already selected or cannot be selected.'),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Source'), 'Registry');
    expect(confirm()).toBeDisabled();
  });

  it('lists the titles that enter and the ones screening keeps out', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    renderDialog();
    expect(await screen.findByText('2 articles will be selected')).toBeInTheDocument();
    expect(screen.getByText('1 already selected')).toBeInTheDocument();
    expect(
      screen.getByText(
        '1 were excluded in screening. They stay out of the external scope until you remove their selection.',
      ),
    ).toBeInTheDocument();
    const entering = screen.getByRole('list', {name: 'Articles that will enter the external scope'});
    expect(within(entering).getByText('Registry trial')).toBeInTheDocument();
    expect(within(entering).queryByText('Excluded trial')).not.toBeInTheDocument();
    const skipped = screen.getByRole('list', {name: 'Articles kept out because screening excluded them'});
    expect(within(skipped).getByText('Excluded trial')).toBeInTheDocument();
    expect(screen.queryByText('Already in')).not.toBeInTheDocument();
  });

  it('names an article without a title', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(
      ok({...PREVIEW, items: [item('a1', 'will_enter', null)], entering: 1, overlapping: 0}),
    );
    renderDialog();
    const entering = await screen.findByRole('list', {name: 'Articles that will enter the external scope'});
    expect(within(entering).getByText('Untitled article')).toBeInTheDocument();
    expect(screen.getByText('1 article will be selected')).toBeInTheDocument();
  });

  it('says removed duplicates cannot be selected', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok({...PREVIEW, refused: 2}));
    renderDialog();
    expect(await screen.findByText('2 removed duplicates cannot be selected')).toBeInTheDocument();
  });

  it('names the limit, asks nothing and keeps confirm disabled above the cap', async () => {
    const many = Array.from({length: MAX_EXTERNAL_SELECTION_IDS + 1}, (_, i) => `r${i}`);
    const user = userEvent.setup();
    renderDialog(vi.fn(), vi.fn(), many);
    expect(
      await screen.findByText(
        `Select at most ${MAX_EXTERNAL_SELECTION_IDS} articles at a time. ${many.length} are selected: narrow the selection and try again.`,
      ),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Source'), 'Hand search');
    expect(confirm()).toBeDisabled();
    expect(previewExternalSelection).not.toHaveBeenCalled();
    expect(putExternalSelection).not.toHaveBeenCalled();
  });

  it('allows exactly the cap', async () => {
    const exact = Array.from({length: MAX_EXTERNAL_SELECTION_IDS}, (_, i) => `r${i}`);
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    const user = userEvent.setup();
    renderDialog(vi.fn(), vi.fn(), exact);
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), 'Hand search');
    expect(confirm()).toBeEnabled();
  });

  it('requires a source before it can confirm', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 articles will be selected');
    expect(confirm()).toBeDisabled();
    await user.type(screen.getByLabelText('Source'), '   ');
    expect(confirm()).toBeDisabled();
    await user.type(screen.getByLabelText('Source'), 'Hand search');
    expect(confirm()).toBeEnabled();
  });

  it('writes the provenance, closes, refreshes and reports success', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    vi.mocked(putExternalSelection).mockResolvedValue(ok(WRITE_RESULT));
    const user = userEvent.setup();
    const {onSelected, onOpenChange, invalidate} = renderDialog();
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), ' Hand search ');
    await user.type(screen.getByLabelText('Selection date'), '2026-03-12');
    await user.type(screen.getByLabelText('Note'), 'From list X');
    await user.click(confirm());
    await waitFor(() => expect(putExternalSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putExternalSelection).mock.calls[0]).toEqual([
      'p1',
      {article_ids: IDS, source: 'Hand search', selected_on: '2026-03-12', note: 'From list X'},
    ]);
    await waitFor(() => expect(onSelected).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.success).toHaveBeenCalledWith('2 articles selected as outside prumo');
    // Every screening read of the project (scope, PRISMA, previews) and the project's article lists refresh.
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.library('p1')});
  });

  it('sends no date and no note when they are left empty', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    vi.mocked(putExternalSelection).mockResolvedValue(ok(WRITE_RESULT));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(confirm());
    await waitFor(() => expect(putExternalSelection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putExternalSelection).mock.calls[0][1]).toEqual({
      article_ids: IDS,
      source: 'Registry',
      selected_on: null,
      note: null,
    });
  });

  it('disables confirm and shows progress while the write is in flight', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    vi.mocked(putExternalSelection).mockReturnValue(new Promise<never>(() => {}));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(confirm());
    const busy = await screen.findByRole('button', {name: 'Selecting…'});
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps the dialog open with a message when a report left the project', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    vi.mocked(putExternalSelection).mockResolvedValue(fail(new ApiError('NOT_FOUND', 'Article not found', 404)));
    const user = userEvent.setup();
    const {onSelected, onOpenChange} = renderDialog();
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(confirm());
    expect(
      await screen.findByText('A selected article is no longer in this project. Reload and try again.'),
    ).toBeInTheDocument();
    expect(onSelected).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with a generic message on any other failure', async () => {
    vi.mocked(previewExternalSelection).mockResolvedValue(ok(PREVIEW));
    vi.mocked(putExternalSelection).mockResolvedValue(fail(new ApiError('FORBIDDEN', 'No', 403)));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('2 articles will be selected');
    await user.type(screen.getByLabelText('Source'), 'Registry');
    await user.click(confirm());
    expect(await screen.findByText('Could not select these articles')).toBeInTheDocument();
    expect(confirm()).toBeEnabled();
  });
});
