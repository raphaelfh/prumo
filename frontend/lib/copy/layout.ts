/**
 * UI copy for layout (sidebar, app shell). English only.
 */
export const layout = {
    /** The last part of every browser title. */
    appName: 'prumo',
    skipToContent: 'Skip to content',
    defaultProjectName: 'Project',
    backToProjects: 'Back to projects',
    // From a settings page somebody was sent to, to the work that needed it
    backToWork: 'Back to your work',
    dashboard: 'Dashboard',
    settings: 'Settings',
    signOut: 'Sign out',
    signOutFailed: 'Could not sign out. Try again.',
    profile: 'Profile',
    reportOrSuggest: 'Report a problem or suggest an idea',
    citeOrContribute: 'Cite or contribute',
    openSourceOnGitHub: 'Open source on GitHub',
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
    navPlanning: 'Planning & Protocol',
    navProtocol: 'Protocol',
    navArticles: 'Articles',
    navScreening: 'Screening',
    navDataExtraction: 'Data extraction',
    navQualityAssessment: 'Quality assessment',
    navReporting: 'Reporting',
    navSettings: 'Configuration',

    // Leaving a page that holds unsaved edits
    leaveTitle: 'Leave without saving?',
    leaveLosesEdits: 'Your unsaved edits on this page will be lost.',
    leaveLosesText: 'The text you typed for a new project or protocol is not saved and will be lost.',
    leaveLosesBoth: 'Your unsaved edits on this page, and the text you typed for a new project or protocol, will be lost.',
    leaveLosesAnswers: 'An answer you gave in Screening is not saved yet and will be lost.',
    leaveLosesNote: 'A note you typed in Screening is saved only with your answer, and will be lost.',
    leaveLosesStrategy: 'The search strategy you changed is not saved and will be lost.',
    leaveLosesForm: 'A change you made to a form or a tool is not saved yet and will be lost.',
    leaveStay: 'Keep editing',
    leaveConfirm: 'Leave without saving',
    leaveSave: 'Save and leave',
    leaveSaving: 'Saving…',

    // Theme toggle
    themeToggleAriaLabel: 'Toggle theme',

    // Resize handle
    sidebarResize: 'Resize sidebar',
    resizePanes: 'Resize the two parts of the page',
    resizeHandleTooltip: 'Click to collapse · Drag to resize',

    // Sidebar toggle
    sidebarToggleAriaLabel: 'Toggle sidebar',

    // The page's right panel
    sidePanel: 'Side panel',
    sidePanelViews: 'Views',
    sidePanelToggle: 'Toggle side panel',
    sidePanelClose: 'Close',
    sidePanelResize: 'Resize side panel',
    sidePanelResizeHint: 'Drag to resize · Double-click to reset',

    // One-pane master-detail on a phone: the way back from an open record to its list
    backToList: 'Back to list',
} as const;

