/**
 * ArticleForm reports whether it holds unsaved edits, so the articles side
 * panel can guard a row swap (see the side-panel design spec §8).
 *
 * The fingerprint deliberately compares authorsFromRows(), not the rows
 * themselves: AuthorFormRow.id is a uuidv4, so an object compare would report
 * dirty forever and the guard would fire on every single row click.
 */
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn()}}));
vi.mock('@/contexts/AuthContext', () => ({
    useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
    useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));
vi.mock('@/services/articlesService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/articlesService')>()),
    fetchArticle: vi.fn(),
    fetchArticleFiles: vi.fn(),
    insertArticle: vi.fn(),
    updateArticle: vi.fn(),
    downloadFileBlob: vi.fn(),
    deleteArticleFile: vi.fn(),
    fetchMainFileInfo: vi.fn(),
    uploadArticleFile: vi.fn(),
}));

import {ArticleForm} from '@/components/articles/ArticleForm';
import {articleAdded, articleSaved} from '@/test/helpers/articleSaves';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {fetchArticle, fetchArticleFiles, insertArticle, updateArticle} from '@/services/articlesService';
import {toast} from 'sonner';

beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(fetchArticleFiles).mockResolvedValue({ok: true, data: []} as never);
    vi.mocked(fetchArticle).mockResolvedValue({
        ok: true,
        data: {
            id: 'art-1',
            title: 'A stored-markdown study',
            abstract: null,
            authors: ['Doe, Jane'],
        },
    } as never);
});

describe('ArticleForm dirty reporting', () => {
    it('reports clean after the article loads', async () => {
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        await screen.findByText('A stored-markdown study');
        // The uuid trap: rowsFromAuthorsArray mints fresh ids on load, so a
        // row-object compare would already be reporting dirty here.
        await waitFor(() => {
            expect(onDirtyChange).toHaveBeenLastCalledWith(false);
        });
    });

    it('reports dirty after a field edit', async () => {
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const titleValue = await screen.findByText('A stored-markdown study');
        // Precondition: it must have been clean, or "becomes dirty" is vacuous.
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

        // Title is a Zotero-style row rendered with control='multiline':
        // click to enter edit state, type, then commit with Ctrl+Enter
        // (plain Enter inserts a newline in a multiline row).
        await userEvent.click(titleValue);
        const input = screen.getByRole('textbox', {name: 'titleRequired'});
        await userEvent.type(input, ' revised');
        await userEvent.keyboard('{Control>}{Enter}{/Control}');

        await waitFor(() => {
            expect(onDirtyChange).toHaveBeenLastCalledWith(true);
        });
    });

    it('reports clean again after a successful edit-mode save', async () => {
        vi.mocked(updateArticle).mockImplementation(articleSaved);
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onComplete={vi.fn()}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const titleValue = await screen.findByText('A stored-markdown study');
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

        await userEvent.click(titleValue);
        const input = screen.getByRole('textbox', {name: 'titleRequired'});
        await userEvent.type(input, ' revised');
        await userEvent.keyboard('{Control>}{Enter}{/Control}');
        // Precondition: it must actually go dirty, or "clean after save" proves nothing.
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

        await userEvent.click(screen.getByRole('button', {name: 'save'}));

        await waitFor(() => expect(updateArticle).toHaveBeenCalled());
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    });

    it('what is typed while a save is under way keeps the form open, unsaved over what was saved', async () => {
        let end = () => undefined as void;
        vi.mocked(updateArticle).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    end = () => resolve({ok: true, data: {clash: [], now: {}}} as never);
                }),
        );
        vi.mocked(updateArticle).mockImplementation(articleSaved);
        const onDirtyChange = vi.fn();
        const onComplete = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onComplete={onComplete}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );
        const retitle = async (shown: string, more: string) => {
            await userEvent.click(await screen.findByText(shown));
            await userEvent.type(screen.getByRole('textbox', {name: 'titleRequired'}), more);
            await userEvent.keyboard('{Control>}{Enter}{/Control}');
        };
        await retitle('A stored-markdown study', ' one');
        await userEvent.click(screen.getByRole('button', {name: 'save'}));
        // A file added now would not be in this save.
        expect(screen.getByRole('button', {name: 'addFiles'})).toBeDisabled();
        await retitle('A stored-markdown study one', ' two');
        end();

        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('articleUpdatedSuccess'));
        expect(onComplete).not.toHaveBeenCalled();
        expect(onDirtyChange).toHaveBeenLastCalledWith(true);
        expect(screen.getByText('A stored-markdown study one two')).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', {name: 'save'}));
        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
        expect(updateArticle).toHaveBeenLastCalledWith(
            'proj-1',
            'art-1',
            {title: 'A stored-markdown study one two'},
            expect.objectContaining({title: 'A stored-markdown study one'}),
        );
    });

    it('a text still in its box is unsaved, until Escape reverts it', async () => {
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const titleValue = await screen.findByText('A stored-markdown study');
        // Precondition: it must have been clean.
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

        await userEvent.click(titleValue);
        const input = screen.getByRole('textbox', {name: 'titleRequired'});
        await userEvent.type(input, ' revised');
        expect(onDirtyChange).toHaveBeenLastCalledWith(true);

        await userEvent.keyboard('{Escape}');
        await screen.findByText('A stored-markdown study');
        expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    });

    it('reports clean on a fresh add form', async () => {
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="add"
                    projectId="proj-1"
                    onDismiss={vi.fn()}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        await waitFor(() => {
            expect(onDirtyChange).toHaveBeenLastCalledWith(false);
        });
    });
});

describe('ArticleForm create reporting', () => {
    it('reports the new id after an add-mode save', async () => {
        vi.mocked(insertArticle).mockImplementation(articleAdded('new-art-9'));

        const onArticleCreated = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="add"
                    projectId="proj-1"
                    onDismiss={vi.fn()}
                    onComplete={vi.fn()}
                    onArticleCreated={onArticleCreated}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        // Title starts empty: it is a Zotero-style row, so it reads as its
        // (labelled) read-state control until clicked into edit state.
        const titleReadState = await screen.findByLabelText(/titleRequired/);
        await userEvent.click(titleReadState);
        const titleInput = screen.getByRole('textbox', {name: /titleRequired/});
        await userEvent.type(titleInput, 'A new paper{Enter}');
        await userEvent.click(screen.getByRole('button', {name: /createArticle/}));

        await waitFor(() => {
            expect(onArticleCreated).toHaveBeenCalledWith('new-art-9');
        });
        expect(onArticleCreated).toHaveBeenCalledTimes(1);
    });
});

/**
 * Regression tests for the "click Create twice" bug (browser-verified at
 * 1600px, not a jsdom finding): the Title row only commits its value into
 * `formData` on blur/Enter, and mousedown-before-click fires that blur, so a
 * button disabled on `!formData.title.trim()` is briefly still-disabled at
 * mousedown and only re-enables after the commit lands — a REAL browser never
 * activates that click. `userEvent`'s mouse implementation rechecks `disabled`
 * between its synthetic mousedown and click, so it *does* activate it — which
 * is exactly why the old jsdom suite stayed green while the button was
 * unusable in production. Do not "simplify" the Create/Save button back to a
 * disabled-on-invalid-state gate on the strength of a passing test here: the
 * fix is validate-on-click, not a disabled predicate, and only a real browser
 * (or a human) can prove the disabled-gate version is broken.
 */
describe('ArticleForm create-button gating (no disabled-on-empty-title gate)', () => {
    it('does not disable the Create button when the title is empty', async () => {
        render(
            <MemoryRouter>
                <ArticleForm mode="add" projectId="proj-1" onDismiss={vi.fn()}/>
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const createButton = await screen.findByRole('button', {name: /createArticle/});
        expect(createButton).not.toBeDisabled();
    });

    it('does not create the article and surfaces the error when clicked with an empty title', async () => {
        render(
            <MemoryRouter>
                <ArticleForm mode="add" projectId="proj-1" onDismiss={vi.fn()}/>
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const createButton = await screen.findByRole('button', {name: /createArticle/});
        await userEvent.click(createButton);

        expect(insertArticle).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith('titleRequiredToast');
        // The requirement is visible on the Title row itself, not only in a toast.
        expect(await screen.findByText('titleRequiredToast')).toBeInTheDocument();
    });

    it('creates the article when clicked with a valid, committed title', async () => {
        vi.mocked(insertArticle).mockImplementation(articleAdded('new-art-1'));

        render(
            <MemoryRouter>
                <ArticleForm mode="add" projectId="proj-1" onDismiss={vi.fn()}/>
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );

        const titleReadState = await screen.findByLabelText(/titleRequired/);
        await userEvent.click(titleReadState);
        const titleInput = screen.getByRole('textbox', {name: /titleRequired/});
        await userEvent.type(titleInput, 'A committed title');
        await userEvent.keyboard('{Control>}{Enter}{/Control}');

        await userEvent.click(screen.getByRole('button', {name: /createArticle/}));

        await waitFor(() => {
            expect(insertArticle).toHaveBeenCalledTimes(1);
        });
    });
});

describe('ArticleForm and what a colleague saved meanwhile', () => {
    const STORED = {id: 'art-1', title: 'A stored-markdown study', abstract: null, authors: ['Doe, Jane'], pmid: null, license: null};
    const clashOn = (...fields: string[]) =>
        vi.mocked(updateArticle).mockResolvedValueOnce({
            ok: true,
            data: {clash: fields, now: {...STORED, title: 'Their title', pmid: '23456789'}},
        } as never);

    async function editBoth() {
        vi.mocked(fetchArticle).mockResolvedValue({ok: true, data: STORED} as never);
        vi.mocked(updateArticle).mockReset();
        const onComplete = vi.fn();
        const onDirtyChange = vi.fn();
        render(
            <MemoryRouter>
                <ArticleForm
                    mode="edit"
                    projectId="proj-1"
                    articleId="art-1"
                    onDismiss={vi.fn()}
                    onComplete={onComplete}
                    onDirtyChange={onDirtyChange}
                />
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );
        await userEvent.click(await screen.findByText('A stored-markdown study'));
        await userEvent.type(screen.getByRole('textbox', {name: 'titleRequired'}), ' mine');
        await userEvent.keyboard('{Control>}{Enter}{/Control}');
        await userEvent.click(screen.getByLabelText('licenseLabel'));
        await userEvent.type(screen.getByRole('textbox', {name: 'licenseLabel'}), 'CC-BY{Enter}');
        return {onComplete, onDirtyChange};
    }
    const save = () => userEvent.click(screen.getByRole('button', {name: 'save'}));
    const MINE = {title: 'A stored-markdown study mine', license: 'CC-BY'};

    it('sends only the fields that were changed here', async () => {
        const {onComplete} = await editBoth();
        vi.mocked(updateArticle).mockImplementation(articleSaved);
        await save();
        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
        expect(updateArticle).toHaveBeenCalledExactlyOnceWith('proj-1', 'art-1', MINE, expect.objectContaining({title: STORED.title}));
    });

    it('asks about a field that both changed; Keep mine saves it over theirs', async () => {
        const {onComplete} = await editBoth();
        clashOn('title');
        await save();
        expect(await screen.findByTestId('stale-fields-banner')).toHaveTextContent('listColTitle');
        expect(onComplete).not.toHaveBeenCalled();
        vi.mocked(updateArticle).mockImplementation(articleSaved);
        await userEvent.click(screen.getByRole('button', {name: 'staleFieldsKeepMine'}));
        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
        expect(updateArticle).toHaveBeenLastCalledWith('proj-1', 'art-1', MINE, expect.objectContaining({title: 'Their title'}));
    });

    it('Load latest takes theirs, and keeps what else was changed here', async () => {
        const {onComplete, onDirtyChange} = await editBoth();
        clashOn('title');
        await save();
        await userEvent.click(await screen.findByRole('button', {name: 'staleFieldsLoadLatest'}));
        expect(screen.getByText('Their title')).toBeInTheDocument();
        expect(screen.getByText('CC-BY')).toBeInTheDocument();
        expect(screen.getByText('23456789')).toBeInTheDocument();
        expect(screen.queryByTestId('stale-fields-banner')).toBeNull();
        expect(onDirtyChange).toHaveBeenLastCalledWith(true);
        vi.mocked(updateArticle).mockImplementation(articleSaved);
        await save();
        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
        expect(updateArticle).toHaveBeenLastCalledWith('proj-1', 'art-1', {license: 'CC-BY'}, expect.objectContaining({title: 'Their title'}));
    });

    it('a new try names what every one without an answer sent', async () => {
        const lost = Object.assign(new Error('no answer'), {code: 'NETWORK_ERROR'});
        vi.mocked(insertArticle).mockReset().mockResolvedValue({ok: false, error: lost});
        render(
            <MemoryRouter>
                <ArticleForm mode="add" projectId="proj-1" onDismiss={vi.fn()}/>
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );
        const typeTitle = async (typed: string) => {
            await userEvent.click(screen.getByLabelText(/titleRequired/));
            await userEvent.type(screen.getByRole('textbox', {name: /titleRequired/}), typed);
            await userEvent.keyboard('{Control>}{Enter}{/Control}');
        };
        await typeTitle('New');
        await userEvent.click(screen.getByRole('button', {name: 'createArticle'}));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        await typeTitle(' study');
        await userEvent.click(screen.getByRole('button', {name: 'createArticle'}));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
        await typeTitle(' one');
        const [first, second] = vi.mocked(insertArticle).mock.calls.map(([, sent]) => sent);
        vi.mocked(insertArticle).mockResolvedValueOnce({ok: true, data: {id: 'new-1', stored: second}});
        vi.mocked(updateArticle).mockReset().mockImplementation(articleSaved);
        await userEvent.click(screen.getByRole('button', {name: 'createArticle'}));
        await waitFor(() => expect(updateArticle).toHaveBeenCalledExactlyOnceWith('proj-1', 'new-1', {title: 'New study one'}, second));
        expect(insertArticle).toHaveBeenLastCalledWith('proj-1', expect.objectContaining({title: 'New study one'}), [first, second]);
    });

    it('an article that could not be read has no form to save, and is read again', async () => {
        vi.mocked(insertArticle).mockReset();
        vi.mocked(fetchArticle).mockResolvedValueOnce({ok: false, error: new Error('no rows')} as never);
        render(
            <MemoryRouter>
                <ArticleForm mode="edit" projectId="proj-1" articleId="art-1" onDismiss={vi.fn()}/>
            </MemoryRouter>,
            {wrapper: createQueryWrapper().wrapper},
        );
        const again = await screen.findByRole('button', {name: 'errorTryAgain'});
        expect(screen.getByText('errorLoadArticle')).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'save'})).toBeNull();
        expect(screen.queryByLabelText(/titleRequired/)).toBeNull();
        await userEvent.click(again);
        expect(await screen.findByText('A stored-markdown study')).toBeInTheDocument();
        expect(insertArticle).not.toHaveBeenCalled();
    });
});
