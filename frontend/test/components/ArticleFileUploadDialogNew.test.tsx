/**
 * Attaching a file changes `has_pdf` on the screening rows and the article's
 * files list, so both must refetch after the upload (full or partial).
 */
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {toast} from 'sonner';

vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
  tn: (_ns: string, n: number, one: string, many: string) => (n === 1 ? one : many),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/contexts/AuthContext', () => ({
    useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/services/articlesService', () => ({
    uploadArticleFile: vi.fn(),
    fetchMainFileInfo: vi.fn(),
}));

/** What a file is, by its name: the real reading is in `pdfFirstPage.test.ts`. */
vi.mock('@/lib/pdfFirstPage', () => ({
    readFirstPage: vi.fn(async (file: File) => ({blocks: [], ...(file.name.startsWith('fake') && {problem: 'notPdf'})})),
}));

import {ArticleFileUploadDialogNew} from '@/components/articles/ArticleFileUploadDialogNew';
import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {readFirstPage} from '@/lib/pdfFirstPage';
import {fetchMainFileInfo, uploadArticleFile} from '@/services/articlesService';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';

const PDF = (name: string) => new File(['%PDF'], name, {type: 'application/pdf'});

beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(fetchMainFileInfo).mockResolvedValue({ok: true, data: null} as never);
});

async function pickAndSubmit(files: File[]) {
    const query = createQueryWrapper();
    const invalidate = vi.spyOn(query.queryClient, 'invalidateQueries');
    const onFileUploaded = vi.fn();
    const user = userEvent.setup();
    render(
        <ArticleFileUploadDialogNew
            open
            onOpenChange={vi.fn()}
            articleId="art-1"
            projectId="proj-1"
            onFileUploaded={onFileUploaded}
        />,
        {wrapper: query.wrapper},
    );
    await user.upload(await screen.findByLabelText(/uploadSelectFiles/), files);
    await user.click(screen.getByRole('button', {name: /uploadSendCount/}));
    return {invalidate, onFileUploaded};
}

describe('ArticleFileUploadDialogNew invalidation', () => {
    it('refreshes the project article lists so the Articles PDF badge re-reads', async () => {
        vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}} as never);
        const {invalidate, onFileUploaded} = await pickAndSubmit([PDF('a.pdf')]);

        await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(1));
        expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('proj-1')});
        expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.library('proj-1')});
    });

    it('invalidates the screening family and the article files after an upload', async () => {
        vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}} as never);
        const {invalidate, onFileUploaded} = await pickAndSubmit([PDF('a.pdf')]);

        await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(1));
        expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('proj-1')});
        expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.files('art-1')});
    });

    it('invalidates the screening family and the article files after a partial upload', async () => {
        vi.mocked(uploadArticleFile)
            .mockResolvedValueOnce({ok: true, data: {parseQueued: true}} as never)
            .mockResolvedValueOnce({ok: false, error: {message: 'boom'}} as never);
        const {invalidate, onFileUploaded} = await pickAndSubmit([PDF('a.pdf'), PDF('b.pdf')]);

        await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(1));
        expect(uploadArticleFile).toHaveBeenCalledTimes(2);
        expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('proj-1')});
        expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.files('art-1')});
    });

    it('invalidates nothing when every upload fails', async () => {
        vi.mocked(uploadArticleFile).mockResolvedValue({ok: false, error: {message: 'boom'}} as never);
        const {invalidate, onFileUploaded} = await pickAndSubmit([PDF('a.pdf')]);

        await waitFor(() => expect(uploadArticleFile).toHaveBeenCalledTimes(1));
        await new Promise((r) => setTimeout(r, 250));
        expect(onFileUploaded).not.toHaveBeenCalled();
        expect(invalidate).not.toHaveBeenCalled();
    });

    it('reports a saved file whose parse was not queued as saved, never as plain success', async () => {
        vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: false}} as never);
        const {invalidate, onFileUploaded} = await pickAndSubmit([PDF('a.pdf')]);

        await waitFor(() => expect(onFileUploaded).toHaveBeenCalledTimes(1));
        expect(toast.warning).toHaveBeenCalledWith('uploadSavedParseNotQueuedOne');
        expect(toast.success).not.toHaveBeenCalled();
        expect(await screen.findByText('uploadParseNotQueuedNote')).toBeInTheDocument();
        expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.files('art-1')});
    });
});

describe('ArticleFileUploadDialogNew and a file that is no PDF', () => {
    it('says so beside the buttons and does not add it; the others stay', async () => {
        const user = userEvent.setup({applyAccept: false});
        const onFilesStaged = vi.fn();
        render(
            <ArticleFileUploadDialogNew open onOpenChange={vi.fn()} projectId="proj-1" onFilesStaged={onFilesStaged} />,
            {wrapper: createQueryWrapper().wrapper},
        );
        const input = await screen.findByLabelText(/uploadSelectFiles/);
        await user.upload(input, [PDF('fake.pdf'), PDF('good.pdf'), new File(['x'], 'a.exe')]);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('fake.pdf: notPdf');
        expect(alert).toHaveTextContent('a.exe: fileErrorInvalidType');
        // Out of what scrolls.
        expect(alert.previousElementSibling).toContainElement(screen.getByText('good.pdf'));

        await user.click(screen.getByRole('button', {name: /attachToArticle/}));
        expect(onFilesStaged.mock.calls[0][0].map((one: {file: File}) => one.file.name)).toEqual(['good.pdf']);
    });

    it('a good pick after it takes the sentence away, and a table is not opened as a PDF', async () => {
        const user = userEvent.setup();
        render(<ArticleFileUploadDialogNew open onOpenChange={vi.fn()} articleId="art-1" projectId="proj-1" />, {
            wrapper: createQueryWrapper().wrapper,
        });
        const input = await screen.findByLabelText(/uploadSelectFiles/);
        await user.upload(input, [PDF('fake.pdf')]);
        expect(await screen.findByRole('alert')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: /uploadSendCount/})).toBeDisabled();
        vi.mocked(readFirstPage).mockClear();
        await user.upload(input, [new File(['a,b'], 'table.csv', {type: 'text/csv'})]);
        expect(await screen.findByText('table.csv')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(readFirstPage).not.toHaveBeenCalled();
    });

    it('a dialog closed while it reads the file adds nothing to the next one', async () => {
        let release = () => {};
        vi.mocked(readFirstPage).mockImplementationOnce(
            () => new Promise((resolve) => { release = () => resolve({blocks: []}); }),
        );
        const user = userEvent.setup();
        const dialog = (open: boolean) => (
            <ArticleFileUploadDialogNew open={open} onOpenChange={vi.fn()} articleId="art-1" projectId="proj-1" />
        );
        const {rerender} = render(dialog(true), {wrapper: createQueryWrapper().wrapper});
        await user.upload(await screen.findByLabelText(/uploadSelectFiles/), [PDF('slow.pdf')]);
        rerender(dialog(false));
        await act(async () => release());
        rerender(dialog(true));
        expect(await screen.findByRole('dialog')).not.toHaveTextContent('slow.pdf');
    });
});

describe('ArticleFileUploadDialogNew opened again', () => {
    const refresh = vi.fn();
    function Host() {
        const [open, setOpen] = useState(true);
        return (
            <>
                <button onClick={() => setOpen(true)}>Open again</button>
                <ArticleFileUploadDialogNew
                    open={open}
                    onOpenChange={setOpen}
                    articleId="art-1"
                    projectId="proj-1"
                    onFileUploaded={refresh}
                />
            </>
        );
    }

    it('asks before it closes on an upload under way, and the question goes with the upload', async () => {
        let end = () => undefined as void;
        vi.mocked(uploadArticleFile).mockImplementation(
            () =>
                new Promise((resolve) => {
                    end = () => resolve({ok: true, data: {parseQueued: true}} as never);
                }),
        );
        const user = userEvent.setup();
        render(<Host />, {wrapper: createQueryWrapper().wrapper});
        const send = async () => {
            await user.upload(await screen.findByLabelText(/uploadSelectFiles/), [PDF('a.pdf')]);
            await user.click(screen.getByRole('button', {name: /uploadSendCount/}));
            await waitFor(() => expect(uploadArticleFile).toHaveBeenCalled());
        };
        await send();
        await user.keyboard('{Escape}');
        expect(await screen.findByRole('alertdialog', {name: 'uploadCloseTitle'})).toBeInTheDocument();
        await user.click(screen.getByRole('button', {name: 'keepOpen'}));
        expect(screen.getByRole('dialog')).toHaveTextContent('a.pdf');

        await user.keyboard('{Escape}');
        await screen.findByRole('alertdialog');
        await act(async () => end());
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

        await user.click(screen.getByRole('button', {name: 'Open again'}));
        await send();
        await user.keyboard('{Escape}');
        await user.click(await screen.findByRole('button', {name: 'close'}));
        expect(screen.queryByRole('dialog')).toBeNull();
        await act(async () => end());
    });

    it('an upload left running ends on its own: the next opening keeps its files and its own upload', async () => {
        const ends: Array<() => void> = [];
        vi.mocked(uploadArticleFile).mockImplementation(
            () => new Promise((resolve) => ends.push(() => resolve({ok: true, data: {parseQueued: true}} as never))),
        );
        const user = userEvent.setup();
        render(<Host />, {wrapper: createQueryWrapper().wrapper});
        const choose = async (name: string) => user.upload(await screen.findByLabelText(/uploadSelectFiles/), [PDF(name)]);
        const send = () => user.click(screen.getByRole('button', {name: /uploadSendCount/}));
        const leaveRunning = async () => {
            await user.keyboard('{Escape}');
            await user.click(await screen.findByRole('button', {name: 'close'}));
            expect(screen.queryByRole('dialog')).toBeNull();
            await user.click(screen.getByRole('button', {name: 'Open again'}));
        };
        await choose('a.pdf');
        await send();
        await waitFor(() => expect(ends).toHaveLength(1));
        await leaveRunning();

        expect(await screen.findByRole('dialog')).not.toHaveTextContent('a.pdf');
        await choose('b.pdf');
        await send();
        await waitFor(() => expect(ends).toHaveLength(2));
        await act(async () => ends[0]());
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('dialog')).toHaveTextContent('b.pdf');
        // Its own upload still runs, so closing still asks.
        await leaveRunning();

        await choose('c.pdf');
        await act(async () => ends[1]());
        expect(refresh).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('dialog')).toHaveTextContent('c.pdf');
        expect(screen.getByRole('button', {name: /uploadSendCount/})).toBeEnabled();
    });

    it('closes once its files are stored, and starts empty', async () => {
        vi.mocked(uploadArticleFile).mockResolvedValue({ok: true, data: {parseQueued: true}} as never);
        const user = userEvent.setup();
        render(<Host />, {wrapper: createQueryWrapper().wrapper});
        await user.upload(await screen.findByLabelText(/uploadSelectFiles/), [PDF('a.pdf')]);
        await user.click(screen.getByRole('button', {name: /uploadSendCount/}));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await user.click(screen.getByRole('button', {name: 'Open again'}));
        expect(await screen.findByRole('dialog')).not.toHaveTextContent('a.pdf');
    });
});

describe('ArticleFileUploadDialogNew by keyboard', () => {
    it('Tab reaches Select Files, and Enter opens the file chooser', async () => {
        const user = userEvent.setup();
        render(<ArticleFileUploadDialogNew open onOpenChange={vi.fn()} articleId="art-1" projectId="proj-1" />, {
            wrapper: createQueryWrapper().wrapper,
        });
        const select = await screen.findByRole('button', {name: 'uploadSelectFiles'});
        // Browsers call a file input a button too: only one of the two may be offered.
        expect(document.querySelector('input[type="file"]')).toHaveClass('hidden');
        const chooser = vi.fn((event: Event) => event.preventDefault());
        document.querySelector('input[type="file"]')!.addEventListener('click', chooser);
        for (let presses = 0; presses < 4 && document.activeElement !== select; presses += 1) await user.tab();
        expect(select).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(chooser).toHaveBeenCalledTimes(1);
    });
});
