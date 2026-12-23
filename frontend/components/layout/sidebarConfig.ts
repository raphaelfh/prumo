/**
 * Shared sidebar navigation config: sections, labels, icons, and shortcuts.
 * Used by ProjectSidebar, MobileSidebar, useNavigationShortcuts, and Topbar.
 */
import type {LucideIcon} from 'lucide-react';
import {
    BookOpen,
    ClipboardCheck,
    FileBarChart,
    FileText,
    Folder,
    LayoutDashboard,
    ListChecks,
    Settings,
    ShieldCheck,
    SquareKanban,
} from 'lucide-react';
import {t} from '@/lib/copy';
import {getSectionViews, viewFromUrl} from './sectionViews';

export type SidebarTabId =
    | 'overview'
    | 'protocol'
    | 'articles'
    | 'screening'
    | 'extraction'
    | 'quality'
    | 'prisma'
    | 'settings';

export interface SidebarNavItem {
    id: SidebarTabId;
    label: string;
    icon: LucideIcon;
    /** Single uppercase letter triggered after the `G` prefix. */
    shortcut: string;
}

/** A nested child that opens one view of a section. It is no section: not routable, no shortcut. */
interface SidebarNavViewItem {
    id: 'protocol-board';
    label: string;
    icon: LucideIcon;
    viewOf: SidebarTabId;
    view: string;
}

/**
 * A labelled, always-open group of items inside a section. It owns no route,
 * no shortcut and no state: only its children can be active.
 */
export interface SidebarNavNestConfig {
    nest: 'planning';
    label: string;
    items: Array<SidebarNavItem | SidebarNavViewItem>;
}

export interface SidebarSection {
    title: string;
    items: Array<SidebarNavItem | SidebarNavNestConfig>;
}

export const sidebarSections: SidebarSection[] = [
    {
        title: t('layout', 'sectionProject'),
        items: [
            {id: 'overview', label: t('layout', 'navOverview'), icon: LayoutDashboard, shortcut: 'O'},
            {
                nest: 'planning',
                label: t('layout', 'navPlanning'),
                items: [
                    {id: 'protocol', label: t('layout', 'navProtocol'), icon: BookOpen, shortcut: 'P'},
                    {id: 'protocol-board', label: t('layout', 'navCriteriaBoard'), icon: SquareKanban, viewOf: 'protocol', view: 'board'},
                ],
            },
            {id: 'settings', label: t('layout', 'navSettings'), icon: Settings, shortcut: 'C'},
        ],
    },
    {
        title: t('layout', 'sectionReview'),
        items: [
            {id: 'articles', label: t('layout', 'navArticles'), icon: FileText, shortcut: 'A'},
            {id: 'screening', label: t('layout', 'navScreening'), icon: ListChecks, shortcut: 'T'},
            {id: 'extraction', label: t('layout', 'navDataExtraction'), icon: ClipboardCheck, shortcut: 'E'},
            {id: 'quality', label: t('layout', 'navQualityAssessment'), icon: ShieldCheck, shortcut: 'Q'},
            {id: 'prisma', label: t('layout', 'navReporting'), icon: FileBarChart, shortcut: 'R'},
        ],
    },
];

const railItems = sidebarSections.flatMap((s) =>
    s.items.flatMap((item) => ('nest' in item ? item.items : [item])),
);

const viewItems = railItems.filter((item): item is SidebarNavViewItem => 'viewOf' in item);

/** Flat list of the sections, for shortcut wiring and routing. */
export const sidebarItems: SidebarNavItem[] = railItems.filter((item): item is SidebarNavItem => !('viewOf' in item));

/** Map tab id -> display label for Topbar and other consumers. */
export const tabIdToLabel: Record<string, string> = {
    overview: t('layout', 'navOverview'),
    protocol: t('layout', 'navProtocol'),
    articles: t('layout', 'navArticles'),
    screening: t('layout', 'navScreening'),
    extraction: t('layout', 'navDataExtraction'),
    quality: t('layout', 'navQualityAssessment'),
    prisma: t('layout', 'navReporting'),
    settings: t('layout', 'navSettings'),
};

/** Workspace-level destinations, shown when no project is open. */
interface WorkspaceNavItem {
    id: 'hub' | 'settings';
    label: string;
    icon: LucideIcon;
    path: string;
    /** Letter pressed after `G`. Absent when the item owns no sequence. */
    shortcut?: string;
}

export const workspaceSectionTitle = t('layout', 'sectionWorkspace');

/**
 * `G H` is free — project shortcuts use O/P/C/A/T/E/Q/R (switcher uses G S). Settings deliberately
 * has none: `⌘,` is bound app-wide by `useGlobalShortcuts`, and this rail
 * neither registers nor owns it.
 */
const workspaceNavItems: WorkspaceNavItem[] = [
    {id: 'hub', label: t('layout', 'projects'), icon: Folder, path: '/', shortcut: 'H'},
    {id: 'settings', label: t('layout', 'settings'), icon: Settings, path: '/settings'},
];

/** One rendered nav item, already resolved to a destination and a state. */
export interface SidebarNavEntry {
    id: string;
    label: string;
    icon: LucideIcon;
    /** Letter pressed after `G`; absent when the item owns no sequence. */
    shortcut?: string;
    /** Where a click navigates. Navigation is a URL write, never a callback. */
    path: string;
    active: boolean;
}

/** A nested group, already resolved: no path and no state of its own, only children. */
interface SidebarNavNestEntry {
    id: string;
    label: string;
    children: SidebarNavEntry[];
}

export interface SidebarNavGroup {
    title: string;
    items: Array<SidebarNavEntry | SidebarNavNestEntry>;
}

export function isNestEntry(item: SidebarNavEntry | SidebarNavNestEntry): item is SidebarNavNestEntry {
    return 'children' in item;
}

/**
 * The sidebar's two states, derived ONCE.
 *
 * The desktop rail and the mobile drawer render the same groups and differ
 * only in chrome (badge vs none, `h-7` vs the drawer's touch target, and the
 * drawer closing itself after navigating). Writing the ternary out in both
 * files is how the two drifted before; this is the single source.
 *
 * `active` is derived differently in each state on purpose: project sections
 * are selected by `?tab=` (which the full-screen run routes do not carry, so
 * the caller passes `activeTab` explicitly), workspace destinations by the
 * pathname. An entry for one view of a section is told apart by `search`, and
 * takes the mark from the section's own entry.
 */
export function deriveSidebarNav({
    projectId,
    activeTab,
    pathname,
    search,
}: {
    projectId: string | null;
    activeTab: string;
    pathname: string;
    search: string;
}): SidebarNavGroup[] {
    if (projectId === null) {
        return [
            {
                title: workspaceSectionTitle,
                items: workspaceNavItems.map((item) => ({
                    id: item.id,
                    label: item.label,
                    icon: item.icon,
                    shortcut: item.shortcut,
                    path: item.path,
                    active: pathname === item.path,
                })),
            },
        ];
    }

    const params = new URLSearchParams(search);
    const viewShown = (item: SidebarNavViewItem) =>
        activeTab === item.viewOf && viewFromUrl(getSectionViews(item.viewOf), params).value === item.view;

    const entry = (item: SidebarNavItem | SidebarNavViewItem): SidebarNavEntry => {
        const {id, label, icon} = item;
        if ('viewOf' in item) {
            const {urlParam} = getSectionViews(item.viewOf)[0];
            const path = `/projects/${projectId}?tab=${item.viewOf}&${urlParam}=${item.view}`;
            return {id, label, icon, path, active: viewShown(item)};
        }
        const viewHasTheMark = viewItems.some((view) => view.viewOf === item.id && viewShown(view));
        const path = `/projects/${projectId}?tab=${item.id}`;
        return {id, label, icon, shortcut: item.shortcut, path, active: activeTab === item.id && !viewHasTheMark};
    };

    return sidebarSections.map((section) => ({
        title: section.title,
        items: section.items.map((item) =>
            'nest' in item
                ? {id: item.nest, label: item.label, children: item.items.map(entry)}
                : entry(item),
        ),
    }));
}
