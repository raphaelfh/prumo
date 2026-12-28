/**
 * The breadcrumb's FOUR states on a project route.
 *
 * `nav[aria-label="Breadcrumb"]` is a landmark. Whatever the shared list read
 * did, it must never render as markup with no accessible content — and
 * `project?.name` being `undefined` covers three genuinely different outcomes:
 *
 *   - the read is still in flight;
 *   - the read FAILED (and on `/projects/:id` the hub's ErrorState is not
 *     mounted, so nothing else on screen would say so);
 *   - the read succeeded and this id is simply not in the caller's list — a
 *     stale bookmark, a revoked membership, or a project the filtered list
 *     does not carry. That is an ordinary outcome, NOT an error, and must not
 *     be dressed as one.
 *
 * The last state is reachable on demand, not hypothetical: Task 14's E2E
 * navigates to `/projects/00000000-0000-0000-0000-000000000000`.
 */
import {act, cleanup, render, screen, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';
import {MemoryRouter} from 'react-router';

let queryState: {data: unknown; isError: boolean};
vi.mock('@/hooks/useProjectsQuery', () => ({useProjectsQuery: () => queryState}));

import {AppBreadcrumb} from '@/components/navigation/Breadcrumb';
import {TooltipProvider} from '@/components/ui/tooltip';
import {SidebarProvider} from '@/contexts/SidebarContext';

const ALPHA = {
    id: 'p1',
    name: 'Alpha',
    description: null,
    created_at: '2026-01-01T00:00:00.000Z',
    is_active: true,
    review_title: null,
};

const IN_FLIGHT = {data: undefined, isError: false};
const FAILED = {data: undefined, isError: true};
const RESOLVED = {data: [ALPHA], isError: false};
const NOT_IN_LIST = {data: [], isError: false};

function renderAt(path: string, state: {data: unknown; isError: boolean}, {collapsed = false} = {}) {
    queryState = state;
    render(
        <MemoryRouter initialEntries={[path]}>
            <SidebarProvider persist={false} defaultCollapsed={collapsed}>
                <TooltipProvider>
                    <div data-sidebar-control="" data-testid="pin"><button type="button">Toggle sidebar</button></div>
                    <button type="button" data-sidebar-control="" data-testid="hamburger">Open menu</button>
                    <AppBreadcrumb/>
                </TooltipProvider>
            </SidebarProvider>
        </MemoryRouter>,
    );
    return screen.getByRole('navigation', {name: 'Breadcrumb'});
}

describe('AppBreadcrumb', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('resolved — names the project', () => {
        expect(renderAt('/projects/p1', RESOLVED)).toHaveTextContent('Alpha');
    });

    it('in flight — the landmark carries text, not just an aria-hidden shimmer', () => {
        const crumbs = renderAt('/projects/p1', IN_FLIGHT);

        expect(crumbs).toHaveTextContent('Loading projects…');
        expect(crumbs.querySelector('.animate-pulse')).toHaveAttribute('aria-hidden', 'true');
    });

    it('failed — says the breadcrumb itself could not resolve a name, and stops shimmering', () => {
        const crumbs = renderAt('/projects/p1', FAILED);

        expect(crumbs).toHaveTextContent('Project name unavailable');
        expect(crumbs.querySelector('.animate-pulse')).toBeNull();
    });

    it('not in the caller\'s list — an unknown project, not a failure', () => {
        const crumbs = renderAt('/projects/p1', NOT_IN_LIST);

        expect(crumbs).toHaveTextContent('Unknown project');
        expect(crumbs).not.toHaveTextContent('Project name unavailable');
        expect(crumbs.querySelector('.animate-pulse')).toBeNull();
    });

    it('the four states render four different strings', () => {
        // The guard that makes the four assertions above non-vacuous: a
        // refactor folding two branches together would keep every one of them
        // green if both branches happened to render the same text. Same URL
        // throughout, so the section crumb is constant and the root is the
        // only thing that varies.
        const seen = new Set<string>();
        for (const state of [RESOLVED, IN_FLIGHT, FAILED, NOT_IN_LIST]) {
            seen.add(renderAt('/projects/p1', state).textContent ?? '');
            cleanup();
        }
        expect(seen.size).toBe(4);
    });

    it('the section crumb stays on a compact bar', () => {
        const section = within(renderAt('/projects/p1?tab=protocol', RESOLVED)).getByText('Protocol');
        expect(section).not.toHaveClass('sr-only');
    });

    it('names the Search view of the protocol, and the document by the protocol', () => {
        const search = renderAt('/projects/p1?tab=protocol&protocolTab=search', RESOLVED);
        expect(within(search).getByText('Search')).toBeInTheDocument();
        expect(within(search).queryByText('Protocol')).toBeNull();
        cleanup();
        expect(within(renderAt('/projects/p1?tab=articles&articlesTab=sources&protocolTab=search', RESOLVED)).getByText('Articles')).toBeInTheDocument();
    });

    it('names the hub and settings, where there is no project to resolve', () => {
        expect(renderAt('/', RESOLVED)).toHaveTextContent('Projects');
        cleanup();
        expect(renderAt('/settings', RESOLVED)).toHaveTextContent('Settings');
    });
});

/** The root crumb is painted from an 800px bar: with the sidebar closed, and with it open. */
const FROM_800 = '@[50rem]/headerbar:not-sr-only';
const FROM_800_BELOW_LG = 'max-lg:@[50rem]/headerbar:not-sr-only';
const FROM_1024 = '@[64rem]/headerbar:not-sr-only';

describe('AppBreadcrumb: what folds', () => {
    /** The fold is on the crumb's wrapper, not on the text itself. */
    const crumb = (nav: HTMLElement, text: string) => within(nav).getByText(text).parentElement!;
    const chevron = (nav: HTMLElement) => nav.querySelector('.lucide-chevron-right')!;

    it('sidebar closed — the project name and its chevron are painted from 800', () => {
        const nav = renderAt('/projects/p1?tab=articles', RESOLVED, {collapsed: true});
        expect(crumb(nav, 'Alpha')).toHaveClass('sr-only', FROM_800);
        expect(chevron(nav)).toHaveClass('hidden', '@[50rem]/headerbar:block');
    });

    it('sidebar open — the sidebar says the name, so from 1024 it is never painted here', () => {
        const nav = renderAt('/projects/p1?tab=articles', RESOLVED);
        expect(crumb(nav, 'Alpha')).toHaveClass('sr-only', FROM_800_BELOW_LG);
        expect(crumb(nav, 'Alpha')).not.toHaveClass(FROM_800);
        expect(chevron(nav)).toHaveClass('hidden', 'max-lg:@[50rem]/headerbar:block');
        expect(chevron(nav)).not.toHaveClass('@[50rem]/headerbar:block');
    });

    it.each([
        ['failed', FAILED, 'Project name unavailable'],
        ['not in the list', NOT_IN_LIST, 'Unknown project'],
    ])('%s — painted from 800 with the sidebar open too: only this bar says it', (_name, state, text) => {
        const nav = renderAt('/projects/p1?tab=articles', state);
        expect(crumb(nav, text)).toHaveClass('sr-only', FROM_800);
        expect(crumb(nav, text)).not.toHaveClass(FROM_800_BELOW_LG);
    });

    it.each([
        [false, 'max-lg:@[50rem]/headerbar:block'],
        [true, '@[50rem]/headerbar:block'],
    ])('the loading shimmer folds like the name, its words stay (collapsed: %s)', (collapsed, from) => {
        const nav = renderAt('/projects/p1?tab=articles', IN_FLIGHT, {collapsed});
        expect(nav.querySelector('.animate-pulse')).toHaveClass('hidden', from);
        expect(within(nav).getByText('Loading projects…')).toHaveClass('sr-only');
    });

    it('in Screening the name waits for a bar of 1024', () => {
        const closed = renderAt('/projects/p1?tab=screening', RESOLVED, {collapsed: true});
        expect(crumb(closed, 'Alpha')).toHaveClass('sr-only', FROM_1024);
        expect(crumb(closed, 'Alpha')).not.toHaveClass(FROM_800);
        cleanup();
        const open = renderAt('/projects/p1?tab=screening', RESOLVED);
        expect(crumb(open, 'Alpha')).toHaveClass('sr-only');
        expect(crumb(open, 'Alpha').className).not.toContain('not-sr-only');
        cleanup();
        const failed = renderAt('/projects/p1?tab=screening', FAILED);
        expect(crumb(failed, 'Project name unavailable')).toHaveClass('sr-only', FROM_1024);
    });

    it("on a phone Screening's crumbs are only read out, and no other section's", () => {
        expect(renderAt('/projects/p1?tab=screening', RESOLVED)).toHaveClass('@max-[31rem]/headerbar:sr-only');
        cleanup();
        expect(renderAt('/projects/p1?tab=extraction', RESOLVED).className).not.toContain('sr-only');
    });

    it.each([false, true])('the section never folds (collapsed: %s)', (collapsed) => {
        const nav = renderAt('/projects/p1?tab=extraction', RESOLVED, {collapsed});
        const section = within(nav).getByText('Data extraction');
        expect(section.className).not.toContain('sr-only');
        expect(section.parentElement!.className).not.toContain('sr-only');
        expect(section.parentElement!.className).not.toContain('hidden');
    });

    it('beside views the section truncates, after the project name', () => {
        const nav = renderAt('/projects/p1?tab=extraction', RESOLVED, {collapsed: true});
        expect(crumb(nav, 'Data extraction')).toHaveClass('min-w-0');
        expect(crumb(nav, 'Data extraction').className).not.toContain('shrink-0');
        expect(crumb(nav, 'Alpha')).toHaveClass('min-w-0', 'shrink-[99999]');
        cleanup();
        const plain = renderAt('/projects/p1?tab=overview', RESOLVED, {collapsed: true});
        expect(crumb(plain, 'Overview')).toHaveClass('min-w-0', '@[50rem]/headerbar:shrink-0');
    });

    it('a root with no section beside it never folds', () => {
        const nav = renderAt('/', RESOLVED);
        expect(crumb(nav, 'Projects').className).not.toContain('sr-only');
    });

    it('the info button is there from 740', () => {
        const nav = renderAt('/projects/p1?tab=extraction', RESOLVED);
        expect(within(nav).getByRole('button')).toHaveClass('hidden', '@[46.25rem]/headerbar:inline-flex');
    });
});

describe('AppBreadcrumb: focus on a crumb that stops being cut', () => {
    let observers: {callback: (entries: unknown[]) => void; live: boolean}[];
    let width: {client: number; scroll: number};

    beforeEach(() => {
        observers = [];
        width = {client: 80, scroll: 400};
        vi.stubGlobal('ResizeObserver', class {
            entry: {callback: (entries: unknown[]) => void; live: boolean};
            constructor(callback: (entries: unknown[]) => void) {
                this.entry = {callback, live: false};
                observers.push(this.entry);
            }
            observe() { this.entry.live = true; }
            unobserve() {}
            disconnect() { this.entry.live = false; }
        });
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width.client);
        vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => width.scroll);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    /** Every observer hears of the new size in one go, in the order they were made, as in a browser. */
    const resize = (client: number, scroll: number) =>
        act(() => {
            width = {client, scroll};
            for (const observer of [...observers]) if (observer.live) observer.callback([]);
        });
    const hide = (testId: string) => {
        const style = document.createElement('style');
        style.textContent = `[data-testid="${testId}"] { display: none; }`;
        document.head.append(style);
        onTestFinished(() => style.remove());
    };
    const focusCut = (text: string) => {
        const nav = renderAt('/projects/p1?tab=extraction', RESOLVED, {collapsed: true});
        const node = within(nav).getByText(text);
        expect(node).toHaveAttribute('tabindex', '0');
        act(() => node.focus());
        expect(node).toHaveFocus();
        return nav;
    };

    it.each([
        ['Alpha', 'folds', 1, 400],
        ['Alpha', 'fits', 400, 400],
        ['Data extraction', 'fits', 400, 400],
    ])('%s %s: the pinned toggle takes the focus', (text, _how, client, scroll) => {
        focusCut(text);
        resize(client, scroll);
        expect(screen.getByRole('button', {name: 'Toggle sidebar'})).toHaveFocus();
    });

    it('under 1024 the hamburger takes it, the toggle is not drawn', () => {
        hide('pin');
        focusCut('Alpha');
        resize(1, 400);
        expect(screen.getByTestId('hamburger')).toHaveFocus();
    });

    it('a crumb that is still cut keeps the focus', () => {
        const nav = focusCut('Alpha');
        resize(60, 400);
        expect(within(nav).getByText('Alpha')).toHaveFocus();
    });

    it('focus elsewhere is left alone', () => {
        focusCut('Alpha');
        const info = within(screen.getByRole('navigation', {name: 'Breadcrumb'})).getByRole('button');
        act(() => info.focus());
        resize(1, 400);
        expect(info).toHaveFocus();
    });
});
