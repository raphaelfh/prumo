/**
 * Topbar is global — it renders on every page — so a page-specific control
 * (the Articles panel toggle) cannot be wired in as a prop without coupling
 * the global shell to one feature. Instead Topbar exposes a generic
 * header-actions SLOT (`HeaderActionsContext`) that any page can fill via
 * `useSetHeaderActions`; Topbar itself only reads the slot, never a feature
 * name.
 *
 * Two things must hold: a page that fills the slot sees its action appear
 * before the notification icon, and a page that fills nothing leaves the bar
 * with the bell alone on the right.
 */
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {getSectionViews} from '@/components/layout/sectionViews';
import {Topbar} from '@/components/navigation/Topbar';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {HeaderActionsProvider, useSetHeaderActions, useSetHeaderBack} from '@/contexts/HeaderActionsContext';

vi.mock('@/components/navigation/NotificationCenter', () => ({
    NotificationCenter: () => <div data-testid="notification-center" />,
}));

let projects: {id: string; name: string}[] = [];
vi.mock('@/hooks/useProjectsQuery', () => ({
    useProjectsQuery: () => ({data: projects, isLoading: false, isError: false, refetch: vi.fn()}),
}));

vi.mock('@/hooks/useProjectMemberRole', () => ({
    useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false}),
}));

function Harness({children, path = '/'}: {children?: React.ReactNode; path?: string}) {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
    return (
        <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[path]}>
                <SidebarProvider>
                    <HeaderActionsProvider>
                        <Topbar />
                        {children}
                    </HeaderActionsProvider>
                </SidebarProvider>
            </MemoryRouter>
        </QueryClientProvider>
    );
}

function PageFillingSlot() {
    useSetHeaderActions(<button aria-label="Test page action">Test page action</button>);
    return null;
}

describe('Topbar header-actions slot', () => {
    it('renders unchanged when no page fills the slot', () => {
        render(<Harness />);

        expect(screen.getByTestId('notification-center')).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Test page action'})).not.toBeInTheDocument();
    });

    it('renders a page-provided action before the notification icon', () => {
        render(
            <Harness>
                <PageFillingSlot />
            </Harness>,
        );

        const notificationCenter = screen.getByTestId('notification-center');
        const action = screen.getByRole('button', {name: 'Test page action'});
        expect(
            action.compareDocumentPosition(notificationCenter) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
    });
});

describe('Topbar back slot', () => {
    const onBack = vi.fn();
    function PageWithBack() {
        useSetHeaderBack({label: 'All records', onBack});
        return null;
    }

    it('stands in place of the crumbs while the page asks for it', () => {
        projects = [{id: 'p1', name: 'Alpha'}];
        const page = (back: boolean) => <Harness path="/projects/p1?tab=screening">{back && <PageWithBack />}</Harness>;
        const {rerender} = render(page(true));
        const trail = screen.getByRole('navigation', {name: 'Breadcrumb'});
        const back = within(trail).getByRole('button', {name: 'All records'});
        expect(within(trail).queryByText('Screening')).toBeNull();
        // Folded for the eye only, by the room the slot leaves it.
        expect(within(back).getByText('All records').className).toMatch(/^sr-only @\[[\d.]+rem\]\/crumbs:not-sr-only$/);
        fireEvent.click(back);
        expect(onBack).toHaveBeenCalledTimes(1);

        rerender(page(false));
        expect(within(trail).queryByRole('button', {name: 'All records'})).toBeNull();
        expect(within(trail).getByText('Screening')).toBeInTheDocument();
    });
});

describe('Topbar left slot: the views start at a fixed place', () => {
    const leftSlot = () => screen.getByRole('button', {name: 'Open menu'}).parentElement!;
    const slotAt = (path: string, name = 'Alpha') => {
        projects = [{id: 'p1', name}];
        render(<Harness path={path} />);
        const {className} = leftSlot();
        cleanup();
        return className;
    };
    const setCollapsed = (collapsed: boolean) =>
        localStorage.setItem('prumo:sidebar:collapsed', String(collapsed));

    beforeEach(() => {
        localStorage.clear();
        projects = [];
    });

    it.each(['extraction', 'quality', 'prisma', 'screening', 'search'])(
        '%s: same slot with a short name, a long name and every view',
        (section) => {
            for (const collapsed of [false, true]) {
                setCollapsed(collapsed);
                const slot = slotAt(`/projects/p1?tab=${section}`);
                // Search has two header actions: on a phone its slot is only as wide as its name.
                // Screening's holds the menu button alone, its crumb is only read out.
                const narrow = {search: 'w-28', screening: 'w-auto'}[section] ?? 'w-[36%]';
                expect(slot.split(' ')).toContain(narrow);
                expect(slotAt(`/projects/p1?tab=${section}`, 'N'.repeat(62))).toBe(slot);
                for (const {urlParam, value} of getSectionViews(section)) {
                    expect(slotAt(`/projects/p1?tab=${section}&${urlParam}=${value}`)).toBe(slot);
                }
            }
        },
    );

    it('outside Screening it may shrink from 600, to 96px', () => {
        const classes = slotAt('/projects/p1?tab=extraction').split(' ');
        expect(classes).toEqual(expect.arrayContaining([
            'shrink-0',
            '@[37.5rem]/headerbar:shrink',
            '@[37.5rem]/headerbar:min-w-24',
            '@[37.5rem]/headerbar:w-48',
            'min-[50rem]:@[37.5rem]/headerbar:w-72',
            'lg:@[37.5rem]/headerbar:w-48',
        ]));
        setCollapsed(true);
        const collapsed = slotAt('/projects/p1?tab=extraction').split(' ');
        expect(collapsed).toContain('xl:@[37.5rem]/headerbar:w-80');
        expect(collapsed).not.toContain('lg:@[37.5rem]/headerbar:w-48');
    });

    it('in Screening it never shrinks', () => {
        const open = slotAt('/projects/p1?tab=screening').split(' ');
        expect(open).toEqual(expect.arrayContaining([
            'shrink-0', '@[31rem]/headerbar:w-[8.5rem]', '@[50rem]/headerbar:w-36', '@[62.5rem]/headerbar:w-48',
        ]));
        expect(open).not.toContain('@[37.5rem]/headerbar:shrink');
        setCollapsed(true);
        const closed = slotAt('/projects/p1?tab=screening');
        expect(closed.split(' ')).toContain('@[64rem]/headerbar:w-64');
        // A docked panel narrows the bar in any window, so no width of this slot asks the window.
        for (const slot of [open.join(' '), closed]) expect(slot).not.toMatch(/(^| )(max-)?(lg|xl):\S*:w-/);
    });

    it('without views the breadcrumb gets the free width and nothing stands in the centre', () => {
        projects = [{id: 'p1', name: 'Alpha'}];
        render(<Harness path="/projects/p1?tab=articles" />);
        expect(leftSlot()).toHaveClass('min-w-0', 'flex-1');
        const right = screen.getByTestId('notification-center').parentElement!;
        expect(right).toHaveClass('ml-auto', 'shrink-0');
        expect(leftSlot().nextElementSibling).toBe(right);
    });
});
