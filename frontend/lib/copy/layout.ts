/**
 * UI copy for layout (sidebar, app shell). English only.
 */
export const layout = {
    defaultProjectName: 'Project',
    backToProjects: 'Back to projects',
    dashboard: 'Dashboard',
    settings: 'Settings',
    signOut: 'Sign out',
    profile: 'Profile',
    inviteMembers: 'Invite members',
    helpAndSupport: 'Help & support',
    projects: 'Projects',
    loadingProjects: 'Loading projects…',
    // The switcher only ever sees the active-filtered list
    // (`useProjectsList`), so it cannot tell a genuinely empty account from
    // one whose projects are all archived — the copy must be true in both
    // (final-review Finding 2; don't revert to "No projects yet").
    switcherNoProjects: 'No active projects',
    createNewProject: 'Create new project',

    // Sidebar sections (used by sidebarConfig or components)
    sectionProject: 'Project',
    sectionReview: 'Review',
    sectionWorkspace: 'Workspace',
    navOverview: 'Overview',
    navProtocol: 'Protocol',
    navArticles: 'Articles',
    navScreening: 'Screening',
    navDataExtraction: 'Data extraction',
    navQualityAssessment: 'Quality assessment',
    navPrismaReport: 'PRISMA report',
    navSettings: 'Configuration',

    // Coming soon placeholder
    comingSoonTitle: 'Coming soon',
    comingSoonBody: 'This area is being built and will be available shortly.',

    // Theme toggle
    themeToggleLight: 'Switch to dark theme',
    themeToggleDark: 'Switch to system theme',
    themeToggleSystem: 'Switch to light theme',
    themeToggleAriaLabel: 'Toggle theme',

    // Resize handle
    resizeHandleTooltip: 'Click to collapse · Drag to resize',

    // Sidebar toggle
    sidebarToggleAriaLabel: 'Toggle sidebar',
} as const;

