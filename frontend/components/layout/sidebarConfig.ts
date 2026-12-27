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
    Library,
    ListChecks,
    Settings,
    ShieldCheck,
} from 'lucide-react';
import {t} from '@/lib/copy';
import {PROTOCOL_OUTLINE} from '@/components/protocol/outline';
import type {ProtocolSectionId} from '@/lib/protocol/fields';
import {PARAM_OF_SECTION, sectionOfParam} from '@/lib/protocol/sectionParam';
import {searchViewLink, viewOf} from '@/lib/protocol/view';

export type SidebarTabId =
    | 'overview'
    | 'protocol'
    | 'search'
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
    /** Single uppercase letter triggered after the `G` prefix; absent when the section owns none. */
    shortcut?: string;
}

/**
 * A section of the app shown as a labelled group that closes of its parts: Protocol, as the five
 * sections of its document. The group owns no state: only its children can be active.
 */
export interface SidebarNavNestConfig {
    nest: 'planning';
    label: string;
    section: SidebarNavItem;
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
                section: {id: 'protocol', label: t('layout', 'navProtocol'), icon: BookOpen, shortcut: 'P'},
            },
            {id: 'settings', label: t('layout', 'navSettings'), icon: Settings, shortcut: 'C'},
        ],
    },
    {
        title: t('layout', 'sectionReview'),
        items: [
            {id: 'search', label: t('layout', 'navSources'), icon: Library},
            {id: 'articles', label: t('layout', 'navArticles'), icon: FileText, shortcut: 'A'},
            {id: 'screening', label: t('layout', 'navScreening'), icon: ListChecks, shortcut: 'T'},
            {id: 'extraction', label: t('layout', 'navDataExtraction'), icon: ClipboardCheck, shortcut: 'E'},
            {id: 'quality', label: t('layout', 'navQualityAssessment'), icon: ShieldCheck, shortcut: 'Q'},
            {id: 'prisma', label: t('layout', 'navReporting'), icon: FileBarChart, shortcut: 'R'},
        ],
    },
];

/** Flat list of the sections, for shortcut wiring and routing. */
export const sidebarItems: SidebarNavItem[] = sidebarSections.flatMap((s) =>
    s.items.map((item) => ('nest' in item ? item.section : item)),
);

/** Map tab id -> display label for Topbar and other consumers. */
export const tabIdToLabel: Record<string, string> = {
    overview: t('layout', 'navOverview'),
    protocol: t('layout', 'navProtocol'),
    search: t('layout', 'navSources'),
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
 * `G H` is free — project shortcuts use O/P/F/C/A/T/E/Q/R (switcher uses G S). Settings deliberately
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
    /** Carried to the page: a protocol section is asked for by click, so it scrolls even when the address does not change. */
    state?: {goToSection: true};
    /** Needed fields still open, for a protocol section whose page is open. */
    left?: number;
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
 * pathname. Of the protocol's sections, the one on screen (`outline`, from the
 * open page) has the mark; before the page has said, the one `search` names.
 */
export function deriveSidebarNav({
    projectId,
    activeTab,
    pathname,
    search,
    outline,
}: {
    projectId: string | null;
    activeTab: string;
    pathname: string;
    search: string;
    outline?: {active: ProtocolSectionId | null; left: Record<ProtocolSectionId, number> | null};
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
    const entry = ({id, label, icon, shortcut}: SidebarNavItem): SidebarNavEntry => ({
        id,
        label,
        icon,
        shortcut,
        path: `/projects/${projectId}?tab=${id}`,
        active: activeTab === id,
    });

    // The board is a view of the research question, and the strategy one of the searches.
    const view = viewOf(params);
    const shown =
        view === 'search'
            ? 'searches'
            : view === 'board'
              ? 'question'
              : (outline?.active ?? sectionOfParam(params.get('section')) ?? 'question');
    const parts = (section: SidebarNavItem): SidebarNavEntry[] =>
        PROTOCOL_OUTLINE.map(({id, icon, title}, index) => ({
            id: `${section.id}-${id}`,
            icon,
            // The searches are planned in a view of their own; the others are places of the document.
            ...(id === 'searches'
                ? {label: t('protocol', 'sectionSearch'), shortcut: 'F', path: searchViewLink(projectId)}
                : {
                      label: t('protocol', title),
                      shortcut: index === 0 ? section.shortcut : undefined,
                      path: `/projects/${projectId}?tab=${section.id}&section=${PARAM_OF_SECTION[id]}`,
                      state: {goToSection: true},
                  }),
            active: activeTab === section.id && shown === id,
            left: activeTab === section.id ? outline?.left?.[id] : undefined,
        }));

    return sidebarSections.map((section) => ({
        title: section.title,
        items: section.items.map((item) =>
            'nest' in item ? {id: item.nest, label: item.label, children: parts(item.section)} : entry(item),
        ),
    }));
}
