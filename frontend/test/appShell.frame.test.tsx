/**
 * The shell frame: the sidebar beside one column that holds the header and the
 * page. The header is beside `<main>`, not inside it, and the page's panel
 * toggle is drawn by the shell, outside the header, in a pinned box.
 *
 * The real `App` is mounted; the page body is a stub that fills both header
 * slots, as a list + detail screen does.
 */
import {act, render, screen, within} from '@testing-library/react';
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
});
