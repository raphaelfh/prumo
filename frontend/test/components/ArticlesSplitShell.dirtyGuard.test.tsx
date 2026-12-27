/**
 * Swapping the article under a dirty panel must ask first (design spec §8).
 *
 * The stub panel exposes a button that fires onDirtyChange(true), so each test
 * can assert the PRECONDITION — the shell was actually told the form is dirty —
 * before asserting the dialog. Without that, a shell that never wires
 * onDirtyChange would pass "no dialog when clean" and fail nothing.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/components/articles/ArticleSidePanel', () => ({
    ArticleSidePanel: ({
        articleId,
        onDirtyChange,
    }: {
        articleId?: string;
        onDirtyChange?: (d: boolean) => void;
    }) => (
        <div data-testid="article-side-panel">
            {articleId ?? 'none'}
            <button onClick={() => onDirtyChange?.(true)}>make dirty</button>
        </div>
    ),
}));
vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));

import {fireEvent} from '@testing-library/react';

import {ArticlesSplitShell} from '@/components/articles/ArticlesSplitShell';
import {HeaderActionsProvider, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {isMac} from '@/lib/platform';

/** Renders whatever the current page filled into the panel-toggle slot —
 *  stands in for the shell's pinned box. */
function PanelToggleOutlet() {
    return <>{usePanelToggle()}</>;
}

/** The panel slot's toggle: `t()` is mocked to the raw key, so its
 *  accessible name is the `articles.panelToggle` key. `hidden: true` because
 *  several assertions read it while Radix's alert dialog has marked the rest
 *  of the tree `aria-hidden` — that hides it from the a11y tree, not from the
 *  DOM state this test is actually checking. */
const getToggle = () => screen.getByRole('button', {name: 'panelToggle', hidden: true});

function setWidth(condition: string) {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
            matches: query.includes(condition),
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => {},
        }),
    });
}

const setDesktop = () => setWidth('min-width');
/** Under 640px: the panel covers the list, under a "Back to list" bar. */
const setPhone = () => setWidth('max-width: 639px');

function renderShell(overrides: Partial<Parameters<typeof ArticlesSplitShell>[0]> = {}) {
    const onSelectArticle = vi.fn();
    const props: Parameters<typeof ArticlesSplitShell>[0] = {
        projectId: 'p1',
        mode: 'edit',
        articleId: 'a1',
        view: 'details',
        onViewChange: vi.fn(),
        onSelectArticle,
        onDismiss: vi.fn(),
        onComplete: vi.fn(),
        onRestore: vi.fn(),
        list: ({onArticleClick}) => (
            <>
                <button onClick={() => onArticleClick('a1')}>row a1</button>
                <button onClick={() => onArticleClick('a2')}>row a2</button>
            </>
        ),
        ...overrides,
    };
    const {rerender} = render(
        <HeaderActionsProvider>
            <ArticlesSplitShell {...props} />
            <PanelToggleOutlet />
        </HeaderActionsProvider>,
    );
    const rerenderShell = (nextOverrides: Partial<Parameters<typeof ArticlesSplitShell>[0]> = {}) => {
        rerender(
            <HeaderActionsProvider>
                <ArticlesSplitShell {...props} {...nextOverrides} />
                <PanelToggleOutlet />
            </HeaderActionsProvider>,
        );
    };
    return {onSelectArticle, rerenderShell};
}

beforeEach(() => {
    vi.clearAllMocks();
    setDesktop();
});

describe('ArticlesSplitShell dirty guard', () => {
    it('swaps without asking while the panel is clean', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'row a2'}));

        expect(onSelectArticle).toHaveBeenCalledWith('a2');
        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
    });

    it('asks before swapping when the panel reported dirty', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(screen.getByRole('button', {name: 'row a2'}));

        expect(await screen.findByText('panelDiscardTitle')).toBeInTheDocument();
        expect(onSelectArticle).not.toHaveBeenCalled();
    });

    it('keeps the current article when the swap is declined', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(screen.getByRole('button', {name: 'row a2'}));
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardCancel'}));

        expect(onSelectArticle).not.toHaveBeenCalled();
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1');
    });

    it('swaps when the changes are discarded', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(screen.getByRole('button', {name: 'row a2'}));
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardConfirm'}));

        expect(onSelectArticle).toHaveBeenCalledWith('a2');
    });

    it('does not ask when the same article is clicked again', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        // Re-clicking the SAME (currently open) row is not a swap and must not nag.
        await userEvent.click(screen.getByRole('button', {name: 'row a1'}));

        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
        // The click still flows through (proving it wasn't just swallowed).
        expect(onSelectArticle).toHaveBeenCalledWith('a1');
    });

    it('asks before collapsing from the panel toggle when the panel reported dirty', async () => {
        renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        // Precondition: the shell was actually told the form is dirty, or a
        // shell that never wires onDirtyChange would pass this test vacuously.
        expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();

        await userEvent.click(getToggle());

        expect(await screen.findByText('panelDiscardTitle')).toBeInTheDocument();
        expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('routes the panel shortcut through the same guard', async () => {
        renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        fireEvent.keyDown(window, {key: 'B', shiftKey: true, [isMac() ? 'metaKey' : 'ctrlKey']: true});

        expect(await screen.findByText('panelDiscardTitle')).toBeInTheDocument();
        expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();
    });

    // The discard dialog is a Radix AlertDialog (role="alertdialog"), which
    // useKeyboardShortcuts' dialog guard does not match — so without its own
    // gate the chord could rewrite a pending swap into a collapse, and
    // "Discard" would hide the panel instead of opening the clicked article.
    it('ignores the panel shortcut while the discard dialog is asking', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(screen.getByRole('button', {name: 'row a2'}));
        expect(await screen.findByText('panelDiscardTitle')).toBeInTheDocument();

        fireEvent.keyDown(window, {key: 'B', shiftKey: true, [isMac() ? 'metaKey' : 'ctrlKey']: true});
        await userEvent.click(screen.getByRole('button', {name: 'panelDiscardConfirm'}));

        expect(onSelectArticle).toHaveBeenCalledWith('a2');
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('collapses when the collapse is confirmed', async () => {
        renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(getToggle());
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardConfirm'}));

        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'false');
    });

    it('keeps the panel open when the collapse is declined', async () => {
        renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        await userEvent.click(getToggle());
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardCancel'}));

        expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('collapses immediately with no dialog while the panel is clean', async () => {
        renderShell();

        await userEvent.click(getToggle());

        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'false');
    });

    it('never guards toggling the panel open', async () => {
        renderShell({mode: null, articleId: null});

        // No selection: the panel starts closed, so there is nothing dirty to lose.
        expect(getToggle()).toHaveAttribute('aria-pressed', 'false');

        await userEvent.click(getToggle());

        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('the URL letting go of a dirty article puts it back and asks, once', async () => {
        const onRestore = vi.fn();
        const onDismiss = vi.fn();
        const {rerenderShell} = renderShell({onRestore, onDismiss});
        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));

        rerenderShell({mode: null, articleId: null});
        expect(await screen.findByText('panelDiscardTitle')).toBeInTheDocument();
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1');
        expect(onRestore).toHaveBeenCalledExactlyOnceWith({mode: 'edit', articleId: 'a1', view: 'details'});

        // Back in the URL. Discard then goes where the person asked, without another question.
        rerenderShell({});
        await userEvent.click(screen.getByRole('button', {name: 'panelDiscardConfirm'}));
        expect(onDismiss).toHaveBeenCalledOnce();
        rerenderShell({mode: null, articleId: null});
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
        await userEvent.click(getToggle());
        expect(screen.queryByText('panelDiscardTitle')).not.toBeInTheDocument();
    });

    it('another dirty article asked for by the URL: Discard opens that one', async () => {
        const onRestore = vi.fn();
        const {rerenderShell} = renderShell({onRestore});
        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));
        rerenderShell({mode: 'add', articleId: null});
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1');
        rerenderShell({});
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardConfirm'}));
        expect(onRestore).toHaveBeenLastCalledWith({mode: 'add', articleId: null, view: 'details'});
        rerenderShell({mode: 'add', articleId: null});
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('none');
    });

    it('on a phone Back to list asks before it drops the edits', async () => {
        setPhone();
        const onDismiss = vi.fn();
        renderShell({onDismiss});
        await userEvent.click(screen.getByRole('button', {name: 'make dirty'}));

        await userEvent.click(screen.getByRole('button', {name: 'backToList'}));
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardCancel'}));
        expect(onDismiss).not.toHaveBeenCalled();
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1');

        await userEvent.click(screen.getByRole('button', {name: 'backToList'}));
        await userEvent.click(await screen.findByRole('button', {name: 'panelDiscardConfirm'}));
        expect(onDismiss).toHaveBeenCalledOnce();
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
    });
});
