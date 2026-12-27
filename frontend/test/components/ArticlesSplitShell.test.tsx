/**
 * The Articles tab's split layout: table left, article panel right.
 *
 * The panel toggle is NOT part of the `list` render prop anymore — it is
 * page-specific state that `ArticlesSplitShell` fills into the shell's
 * panel-toggle slot (`HeaderActionsContext`), so every test here renders
 * through a `HeaderActionsProvider` and reads the toggle from there, the same
 * way the real shell does.
 *
 * NOTE ON matchMedia: frontend/test/setup.ts stubs it to `matches: false` for
 * every query, so without an override every test here would silently exercise
 * the below-lg Sheet path. setDesktop()/setNarrow() make the choice explicit.
 */
import {act, fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/components/articles/ArticleSidePanel', () => ({
    ArticleSidePanel: ({articleId, view}: {articleId?: string; view: string}) => (
        <div data-testid="article-side-panel">{`${articleId ?? 'none'}:${view}`}</div>
    ),
}));
vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));

import {ArticlesSplitShell} from '@/components/articles/ArticlesSplitShell';
import {HeaderActionsProvider, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {isMac, modifierLabel} from '@/lib/platform';

function setMatches(matches: boolean, condition = 'min-width') {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
            // Desktop satisfies min-width only; a phone (max-width) query never matches there.
            matches: matches && query.includes(condition),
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

/** (min-width: 1024px) matches ⇒ desktop ⇒ docked split. */
const setDesktop = () => setMatches(true);
const setNarrow = () => setMatches(false);
/** Under 640px: one pane, the panel over the list. */
const setPhone = () => setMatches(true, 'max-width: 639px');

const baseProps = {
    projectId: 'p1',
    view: 'details' as const,
    onViewChange: vi.fn(),
    onSelectArticle: vi.fn(),
    onDismiss: vi.fn(),
    onComplete: vi.fn(),
    onRestore: vi.fn(),
};

/** Renders whatever the current page filled into the panel-toggle slot —
 *  stands in for the shell's pinned box. */
function PanelToggleOutlet() {
    return <>{usePanelToggle()}</>;
}

function defaultList({onArticleClick}: {onArticleClick: (id: string) => void}) {
    return (
        <div>
            <button onClick={() => onArticleClick('a1')}>row a1</button>
            <button onClick={() => onArticleClick('a2')}>row a2</button>
        </div>
    );
}

/** `render()`'s own result already carries `unmount`, so `renderShell`'s
 *  spread of `utils` doubles as the "raw" variant the direction test needs
 *  to render twice in one test — no second JSX copy required. */
function renderShell(overrides: Partial<Parameters<typeof ArticlesSplitShell>[0]> = {}) {
    const onSelectArticle = vi.fn();
    const utils = render(
        <HeaderActionsProvider>
            <ArticlesSplitShell
                {...baseProps}
                mode={null}
                articleId={null}
                onSelectArticle={onSelectArticle}
                list={defaultList}
                {...overrides}
            />
            <PanelToggleOutlet />
        </HeaderActionsProvider>,
    );
    return {onSelectArticle, ...utils};
}

/** The panel slot's toggle: `t()` is mocked to the raw key, so its
 *  accessible name is the `articles.panelToggle` key. */
const getToggle = () => screen.getByRole('button', {name: 'panelToggle'});

beforeEach(() => {
    vi.clearAllMocks();
    setDesktop();
});

describe('ArticlesSplitShell', () => {
    it('ignores maximize and Escape (Articles opts out of both)', () => {
        renderShell({mode: 'edit', articleId: 'a1'});
        fireEvent.keyDown(window, {key: '|', code: 'Backslash', ctrlKey: true, metaKey: true, shiftKey: true});
        expect(document.querySelector('[data-testid="articles-shell-list"]')).not.toBeNull();
        expect(document.querySelector('[data-maximized]')).toBeNull();
        fireEvent.keyDown(window, {key: 'Escape'});
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1:details');
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('starts with the panel closed when the URL carries no selection', () => {
        renderShell();

        expect(getToggle()).toHaveAttribute('aria-pressed', 'false');
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
    });

    it('starts open when the URL already carries a selection', () => {
        renderShell({mode: 'edit', articleId: 'a1'});

        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1:details');
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('opens the panel and reports the selection on a row click', async () => {
        const {onSelectArticle} = renderShell();

        await userEvent.click(screen.getByRole('button', {name: 'row a1'}));

        expect(onSelectArticle).toHaveBeenCalledWith('a1');
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('collapses and re-expands from the panel toggle without losing the selection', async () => {
        renderShell({mode: 'edit', articleId: 'a1'});

        await userEvent.click(getToggle());
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();

        await userEvent.click(getToggle());
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1:details');
    });

    it('shows the placeholder when open with no selection', async () => {
        renderShell();

        await userEvent.click(getToggle());

        expect(screen.getByText('panelPlaceholderTitle')).toBeInTheDocument();
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
    });

    it('docks the panel beside the list above lg', () => {
        renderShell({mode: 'edit', articleId: 'a1'});

        expect(document.querySelector('[data-testid="articles-shell-panel"]')).not.toBeNull();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('stacks the panel under the table below lg instead of overlaying it', () => {
        setNarrow();
        renderShell({mode: 'edit', articleId: 'a1'});

        // Same docked panel, no overlay: the table must remain in the tree.
        expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    // `react-resizable-panels` v4 exposes no `data-panel-group-direction` (or
    // any data-attribute) for orientation — verified by rendering the group
    // and inspecting the DOM: the container gets `data-group="true"` and an
    // inline `style.flexDirection` of `column` (vertical) or `row`
    // (horizontal). That inline style is real DOM state set by the library
    // itself (not a Tailwind class jsdom can't resolve), so it is a valid
    // assertion target.
    it('uses a vertical panel group below lg and a horizontal one above', () => {
        setNarrow();
        const {unmount} = renderShell({mode: 'edit', articleId: 'a1'});
        expect(
            document.querySelector<HTMLElement>('[data-group]')?.style.flexDirection,
        ).toBe('column');
        unmount();

        setDesktop();
        renderShell({mode: 'edit', articleId: 'a1'});
        expect(
            document.querySelector<HTMLElement>('[data-group]')?.style.flexDirection,
        ).toBe('row');
    });

    // Controller ruling: `panelOpen` must react to hasSelection transitioning
    // false -> true even when no row click ever fires (e.g. "Add article"
    // routes straight to mode=add via the URL, bypassing onArticleClick).
    it('opens the panel when a selection appears via props, without a row click', () => {
        const {rerender} = renderShell({mode: null, articleId: null});

        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();

        rerender(
            <HeaderActionsProvider>
                <ArticlesSplitShell
                    {...baseProps}
                    mode="edit"
                    articleId="a1"
                    onSelectArticle={vi.fn()}
                    list={defaultList}
                />
                <PanelToggleOutlet />
            </HeaderActionsProvider>,
        );

        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1:details');
    });

    it('does not re-open a panel the user just collapsed while the selection is unchanged', async () => {
        const {rerender} = renderShell({mode: 'edit', articleId: 'a1'});

        await userEvent.click(getToggle());
        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();

        // Re-render with the SAME selection (no false->true transition): an
        // unconditional "open when hasSelection" effect would re-open here,
        // clobbering the collapse the user just performed.
        rerender(
            <HeaderActionsProvider>
                <ArticlesSplitShell
                    {...baseProps}
                    mode="edit"
                    articleId="a1"
                    onSelectArticle={vi.fn()}
                    list={defaultList}
                />
                <PanelToggleOutlet />
            </HeaderActionsProvider>,
        );

        expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();
    });

    it('draws the panel toggle as a right panel beside the list and a bottom panel when stacked', () => {
        const glyphs = () =>
            Array.from(getToggle().querySelectorAll('svg')).map((svg) => svg.getAttribute('class') ?? '');

        const {unmount} = renderShell({mode: 'edit', articleId: 'a1'});
        expect(glyphs().some((c) => c.includes('lucide-panel-right'))).toBe(true);
        expect(glyphs().some((c) => c.includes('lucide-panel-bottom'))).toBe(false);
        unmount();

        setNarrow();
        renderShell({mode: 'edit', articleId: 'a1'});
        expect(glyphs().some((c) => c.includes('lucide-panel-bottom'))).toBe(true);
        expect(glyphs().some((c) => c.includes('lucide-panel-right'))).toBe(false);
    });

    describe('panel shortcut (⌘⇧B, Ctrl+Shift+B off macOS)', () => {
        /** useKeyboardShortcuts reads metaKey on macOS and ctrlKey elsewhere. */
        const pressModB = ({shift}: {shift: boolean}) =>
            fireEvent.keyDown(window, {
                key: shift ? 'B' : 'b',
                shiftKey: shift,
                [isMac() ? 'metaKey' : 'ctrlKey']: true,
            });

        it('collapses and re-expands the panel without losing the selection', () => {
            renderShell({mode: 'edit', articleId: 'a1'});

            pressModB({shift: true});
            expect(getToggle()).toHaveAttribute('aria-pressed', 'false');
            expect(screen.queryByTestId('article-side-panel')).not.toBeInTheDocument();

            pressModB({shift: true});
            expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a1:details');
        });

        it('leaves the bare mod+B chord to the app sidebar', () => {
            renderShell({mode: 'edit', articleId: 'a1'});

            pressModB({shift: false});

            expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
            expect(screen.getByTestId('article-side-panel')).toBeInTheDocument();
        });

        it('is advertised on the panel toggle — on hover and to assistive tech', async () => {
            renderShell();

            expect(getToggle()).toHaveAttribute('aria-keyshortcuts', `${isMac() ? 'Meta' : 'Control'}+Shift+B`);

            await userEvent.hover(getToggle());

            const tooltip = await screen.findByRole('tooltip');
            expect(tooltip).toHaveTextContent('panelToggle');
            expect(tooltip).toHaveTextContent(`${modifierLabel()}⇧B`);
        });
    });
});

/** The panel covers the list there, so an empty one would hide the list behind nothing. */
describe('ArticlesSplitShell when the selection goes', () => {
    function Page({mode, articleId = null, onDismiss = () => {}}: {mode: 'add' | 'edit' | null; articleId?: string | null; onDismiss?: () => void}) {
        return (
            <HeaderActionsProvider>
                <ArticlesSplitShell {...baseProps} onDismiss={onDismiss} mode={mode} articleId={articleId} list={defaultList}/>
                <PanelToggleOutlet/>
            </HeaderActionsProvider>
        );
    }
    const list = () => screen.getByTestId('articles-shell-list');
    const panel = () => screen.queryByTestId('articles-shell-panel');

    it.each([
        ['a new article is created or cancelled', <Page key="add" mode="add"/>],
        ['an open article is saved or cancelled', <Page key="edit" mode="edit" articleId="a1"/>],
    ])('on a phone the list is back when %s', (_case, open) => {
        setPhone();
        const view = render(<Page key={open.key} mode={null}/>);
        const row = screen.getByRole('button', {name: 'row a2'});
        act(() => row.focus());
        view.rerender(open);
        expect(list()).toHaveClass('invisible');
        expect(panel()).toHaveFocus();

        view.rerender(<Page key={open.key} mode={null}/>);
        expect(panel()).not.toBeInTheDocument();
        expect(list()).not.toHaveClass('invisible');
        expect(list()).not.toHaveAttribute('inert');
        expect(row).toHaveFocus();
        expect(getToggle()).toHaveAttribute('aria-pressed', 'false');
    });

    it('on a phone the panel stays when one article replaces another', () => {
        setPhone();
        const view = render(<Page mode="edit" articleId="a1"/>);
        view.rerender(<Page mode="edit" articleId="a2"/>);
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('a2:details');
    });

    it('on a wide screen the panel stays beside the list, with its hint', () => {
        const view = render(<Page mode="add"/>);
        view.rerender(<Page mode={null}/>);
        expect(panel()).toHaveTextContent('panelPlaceholderTitle');
        expect(getToggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('an empty panel closes when a wide screen becomes narrow', () => {
        const view = render(<Page mode="add"/>);
        view.rerender(<Page mode={null}/>);
        setPhone();
        view.rerender(<Page mode={null} onDismiss={vi.fn()}/>); // a new prop: the width is read again
        expect(panel()).not.toBeInTheDocument();
        // Asked for, it opens.
        fireEvent.click(getToggle());
        expect(panel()).toBeInTheDocument();
    });

    it('on a phone Back to list lets the selection go, so Add article opens the form again', async () => {
        setPhone();
        const onDismiss = vi.fn();
        const view = render(<Page mode="add" onDismiss={onDismiss}/>);
        await userEvent.click(screen.getByRole('button', {name: 'backToList'}));
        expect(panel()).not.toBeInTheDocument();
        expect(onDismiss).toHaveBeenCalledOnce();
        view.rerender(<Page mode={null}/>);
        view.rerender(<Page mode="add"/>);
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('none:details');
    });

    it('on a wide screen collapsing the panel keeps the selection', async () => {
        const onDismiss = vi.fn();
        render(<Page mode="edit" articleId="a1" onDismiss={onDismiss}/>);
        await userEvent.click(getToggle());
        expect(panel()).not.toBeInTheDocument();
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('a collapsed panel opens for another selection, and only for another', async () => {
        const view = render(<Page mode="edit" articleId="a1"/>);
        await userEvent.click(getToggle());
        view.rerender(<Page mode="edit" articleId="a1" onDismiss={vi.fn()}/>);
        expect(panel()).not.toBeInTheDocument();
        view.rerender(<Page mode="add"/>);
        expect(screen.getByTestId('article-side-panel')).toHaveTextContent('none:details');
    });
});
