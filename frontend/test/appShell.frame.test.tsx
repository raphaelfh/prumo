/**
 * The shell frame: the sidebar beside one column that holds the header and the
 * page. The header is beside `<main>`, not inside it, and the page's panel
 * toggle is drawn by the shell, outside the header, in a pinned box.
 *
 * The real `App` is mounted; the page body is a stub that fills both header
 * slots, as a list + detail screen does.
 */
import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({
    AuthProvider: ({children}: {children: React.ReactNode}) => <>{children}</>,
    useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
// A profile read that never ends: nothing in the frame may wait for it.
vi.mock('@/services/projectSettingsService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/projectSettingsService')>()),
    loadUserProfile: () => new Promise(() => {}),
}));
vi.mock('@/pages/ProjectView', async () => {
    const {useSetHeaderActions, useSetPanelToggle} = await import('@/contexts/HeaderActionsContext');
    const action = <button type="button">Page action</button>;
    const toggle = <button type="button">Page panel toggle</button>;
    return {
        default: function ProjectViewStub() {
            useSetHeaderActions(action);
            useSetPanelToggle(toggle);
            return <input aria-label="Page input"/>;
        },
    };
});
vi.mock('@/pages/UserSettings', () => ({default: () => <div>settings page</div>}));
vi.mock('@/components/layout/SidebarFooter', () => ({
    SidebarFooter: () => <div data-testid="sidebar-footer"/>,
}));
vi.mock('@/components/navigation/NotificationCenter', () => ({
    NotificationCenter: () => <div data-testid="notification-center"/>,
}));
vi.mock('@/hooks/useProjectsQuery', () => ({
    useProjectsQuery: () => ({
        data: [{id: 'p1', name: 'Alpha', description: null, created_at: '2026-01-01T00:00:00Z', is_active: true, review_title: null}],
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
    }),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
    useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));

import App from '@/App';
import {PIN_ROOM} from '@/components/layout/pinRoom';

const follows = (first: Node, second: Node) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

async function renderProjectPage() {
    window.history.pushState({}, '', '/projects/p1?tab=articles');
    render(<App/>);
    await screen.findByLabelText('Page input');
    return screen.getByTestId('app-shell');
}

describe('AppShell frame', () => {
    beforeEach(() => {
        window.history.pushState({}, '', '/');
        localStorage.clear();
    });

    it('puts the sidebar beside a column that holds the header and the page', async () => {
        const shell = await renderProjectPage();

        const banners = screen.getAllByRole('banner');
        expect(banners).toHaveLength(1);
        const header = banners[0];
        const main = screen.getByRole('main');
        const sidebar = document.getElementById('sidebar')!;

        expect(main.contains(header)).toBe(false);
        expect(sidebar.contains(header)).toBe(false);
        const column = header.parentElement!;
        expect(main.parentElement).toBe(column);
        expect(column.parentElement).toBe(shell);
        expect(sidebar.parentElement).toBe(shell);
    });

    it('goes past the sidebar and the header with the first Tab stop', async () => {
        const user = userEvent.setup();
        await renderProjectPage();
        const address = window.location.href;

        await user.tab();
        expect(screen.getByRole('link', {name: 'Skip to content'})).toHaveFocus();
        await user.keyboard('{Enter}');

        expect(screen.getByRole('main')).toHaveFocus();
        expect(window.location.href).toBe(address);
        await user.tab();
        expect(screen.getByLabelText('Page input')).toHaveFocus();
    });

    it('names the handle that resizes the sidebar', async () => {
        await renderProjectPage();
        expect(screen.getByRole('separator', {name: 'Resize sidebar'})).toBeInTheDocument();
    });

    // jsdom has no layout: `100vh` on a tablet counts the browser bar, which made the page scroll.
    it('is as tall as the window that shows, not the one behind the browser bar', async () => {
        const shell = await renderProjectPage();

        expect(shell).toHaveClass('h-dvh');
        expect(shell).not.toHaveClass('h-screen');
    });

    it('draws the panel toggle outside the header, after it, and drops it with the page', async () => {
        await renderProjectPage();

        const header = screen.getByRole('banner');
        const pin = screen.getByTestId('pinned-toggle-right');
        expect(within(pin).getByRole('button', {name: 'Page panel toggle'})).toBeInTheDocument();
        expect(header.contains(pin)).toBe(false);
        expect(follows(header, pin)).toBe(true);
        // The header leaves room for it.
        const rightSlot = within(header).getByTestId('notification-center').parentElement!;
        expect(rightSlot).toHaveClass('pr-9');

        act(() => {
            window.history.pushState({}, '', '/settings');
            window.dispatchEvent(new PopStateEvent('popstate'));
        });

        expect(await screen.findByText('settings page')).toBeInTheDocument();
        expect(screen.queryByTestId('pinned-toggle-right')).toBeNull();
        expect(within(screen.getByRole('banner')).getByTestId('notification-center').parentElement)
            .not.toHaveClass('pr-9');
    });

    it('draws the whole bar while the profile read is still running', async () => {
        await renderProjectPage();

        const header = screen.getByRole('banner');
        expect(within(header).getByRole('button', {name: 'Open menu'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Toggle sidebar'})).toBeInTheDocument();
        expect(within(header).getByRole('navigation', {name: 'Breadcrumb'})).toBeInTheDocument();
        expect(within(header).getByRole('button', {name: 'Page action'})).toBeInTheDocument();
        expect(within(header).getByTestId('notification-center')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Page panel toggle'})).toBeInTheDocument();
    });

    const sidebarToggle = () => screen.getByRole('button', {name: 'Toggle sidebar'});
    const shown = (shell: HTMLElement) => shell.getAttribute('data-rail') === 'shown';
    // jsdom is not a Mac: `mod` is Ctrl.
    const modB = '{Control>}b{/Control}';

    it('draws one sidebar toggle, outside header and sidebar, and keeps the node through every toggle', async () => {
        const user = userEvent.setup();
        const shell = await renderProjectPage();

        expect(screen.getAllByRole('button', {name: 'Toggle sidebar'})).toHaveLength(1);
        const toggle = sidebarToggle();
        expect(toggle.closest('header')).toBeNull();
        expect(toggle.closest('aside')).toBeNull();
        const pin = screen.getByTestId('pinned-toggle-left');
        expect(pin).toContainElement(toggle);
        // Before all but the skip link, so Tab goes toggle, sidebar, header, page.
        expect(shell.firstElementChild).toBe(screen.getByRole('link', {name: 'Skip to content'}));
        expect(shell.children[1]).toBe(pin);

        await user.click(toggle);
        expect(shown(shell)).toBe(false);
        expect(sidebarToggle()).toBe(toggle);

        await user.keyboard(modB);
        expect(shown(shell)).toBe(true);
        expect(sidebarToggle()).toBe(toggle);
    });

    it('keeps focus on the toggle after Enter', async () => {
        const user = userEvent.setup();
        const shell = await renderProjectPage();

        sidebarToggle().focus();
        await user.keyboard('{Enter}');
        expect(shown(shell)).toBe(false);
        expect(sidebarToggle()).toHaveFocus();
    });

    it('leaves focus in the page through the shortcut and a click on the toggle', async () => {
        const user = userEvent.setup();
        const shell = await renderProjectPage();
        const input = screen.getByLabelText('Page input');
        await user.type(input, 'draft');

        await user.keyboard(modB);
        expect(shown(shell)).toBe(false);
        expect(input).toHaveFocus();

        await user.click(sidebarToggle());
        expect(shown(shell)).toBe(true);
        expect(input).toHaveFocus();
        expect(screen.getByLabelText('Page input')).toBe(input);
        expect(input).toHaveValue('draft');
    });

    it('moves focus from a sidebar entry to the toggle when the sidebar closes', async () => {
        const user = userEvent.setup();
        const shell = await renderProjectPage();
        within(document.getElementById('sidebar')!).getByRole('button', {name: 'Articles'}).focus();

        await user.keyboard(modB);
        expect(shown(shell)).toBe(false);
        expect(sidebarToggle()).toHaveFocus();
    });

    it('leaves room for the toggle in the sidebar\'s first row', async () => {
        const shell = await renderProjectPage();
        const row = shell.querySelector('#sidebar .h-12');
        expect(row).toHaveClass(...PIN_ROOM.sidebarRow.split(' '));
    });

    it('leaves room for the toggle in the header only while the sidebar is collapsed', async () => {
        const user = userEvent.setup();
        await renderProjectPage();
        const leftSlot = () =>
            within(screen.getByRole('banner')).getByRole('button', {name: 'Open menu'}).parentElement!;
        const room = PIN_ROOM.headerLeft.split(' ');

        for (const className of room) expect(leftSlot()).not.toHaveClass(className);
        await user.click(sidebarToggle());
        expect(leftSlot()).toHaveClass(...room, 'transition-[padding]');
        await user.click(sidebarToggle());
        for (const className of room) expect(leftSlot()).not.toHaveClass(className);
    });
});
