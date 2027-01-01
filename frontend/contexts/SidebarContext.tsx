import {createContext, ReactNode, useContext, useEffect, useState} from 'react';

/** Why the sidebar stepped aside: a panel that takes its room, and how to close it. */
interface SidebarAside {
    close: () => void;
}

interface SidebarContextType {
    /** What shows: collapsed by the person, or stepped aside. */
    sidebarCollapsed: boolean;
    /** Out of the way for a page's panel. Never saved or synced. */
    sidebarAside: boolean;
    /** Stable: a panel sets it while it needs the room, and `null` after. */
    setSidebarAside: (aside: SidebarAside | null) => void;
    toggleSidebar: () => void;
    setSidebarCollapsed: (collapsed: boolean) => void;
    mobileOpen: boolean;
    toggleMobile: () => void;
    setMobileOpen: (open: boolean) => void;
}

export const SidebarContext = createContext<SidebarContextType | undefined>(undefined);

const STORAGE_KEY = 'prumo:sidebar:collapsed';

function readInitialCollapsed(fallback: boolean): boolean {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw === 'true') return true;
        if (raw === 'false') return false;
        return fallback;
    } catch {
        return fallback;
    }
}

interface SidebarProviderProps {
    children: ReactNode;
    defaultCollapsed?: boolean;
    /**
     * When false, the collapse state is view-scoped: it ignores the persisted
     * baseline on init (starting at `defaultCollapsed`), never writes
     * localStorage, and does not sync across tabs. Used by focus shells
     * (per-article extraction/QA) so they default collapsed without clobbering
     * the user's project-view preference. See
     * docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-06-21-sidebar-sota-polish-design.md §3.
     */
    persist?: boolean;
}

export function SidebarProvider({children, defaultCollapsed = false, persist = true}: SidebarProviderProps) {
    const [savedCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
        persist ? readInitialCollapsed(defaultCollapsed) : defaultCollapsed,
    );
    const [mobileOpen, setMobileOpen] = useState(false);

    useEffect(() => {
        if (!persist) return;
        try {
            localStorage.setItem(STORAGE_KEY, String(savedCollapsed));
        } catch {
            /* ignore */
        }
    }, [savedCollapsed, persist]);

    useEffect(() => {
        if (!persist) return undefined;
        function onStorage(e: StorageEvent) {
            if (e.key !== STORAGE_KEY || e.newValue == null) return;
            if (e.newValue === 'true') setSidebarCollapsed(true);
            else if (e.newValue === 'false') setSidebarCollapsed(false);
        }
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [persist]);

    const [aside, setSidebarAside] = useState<SidebarAside | null>(null);
    const sidebarAside = aside !== null;
    const sidebarCollapsed = savedCollapsed || sidebarAside;

    // Stepped aside, the person wants it back: the panel gives the room up.
    const toggleSidebar = () => {
        if (aside) aside.close();
        else setSidebarCollapsed((p) => !p);
    };
    const toggleMobile = () => setMobileOpen((p) => !p);

    return (
        <SidebarContext.Provider
            value={{sidebarCollapsed, sidebarAside, setSidebarAside, toggleSidebar, setSidebarCollapsed, mobileOpen, toggleMobile, setMobileOpen}}
        >
            {children}
        </SidebarContext.Provider>
    );
}

export function useSidebar() {
    const ctx = useContext(SidebarContext);
    if (ctx === undefined) throw new Error('useSidebar must be used within a SidebarProvider');
    return ctx;
}
