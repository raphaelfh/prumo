/**
 * Hook to load, update and persist project settings (name and description).
 * Extracts data logic from ProjectSettings to keep the component focused on layout.
 *
 * The save is `PATCH /projects/{id}/details` with an optimistic precondition:
 * only the changed keys travel, each with the value the page loaded as
 * `expected`. When another writer (a teammate, an AI agent) moved one of them,
 * the server answers 409 STALE_VALUE and the hook exposes the contested keys
 * as `staleFields` for the page's banner: `loadLatest` takes the server value
 * for those keys and keeps every other edit; `keepMine` re-sends the edit
 * against the server's current values.
 */

import {useEffect, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {toast} from 'sonner';
import {t} from '@/lib/copy';
import {failureText} from '@/lib/error-utils';
import {useAuth} from '@/contexts/AuthContext';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import type {Project} from '@/types/project';
import {
    loadProjectForSettings,
    saveProjectSettings,
    staleValuesOf,
    type ProjectDetailsExpected,
} from '@/services/projectSettingsService';

/** The columns Configuration edits; the protocol page has its own save (`PATCH /projects/{id}/protocol`). */
const DETAIL_KEYS = ['name', 'description'] as const;
type DetailKey = (typeof DETAIL_KEYS)[number];

/** `stale`: somebody else changed a field meanwhile, and the page's banner asks which value stays. */
type DetailsSaveOutcome = 'saved' | 'stale' | 'failed';

const changedKeys = (edited: Project, loaded: Project): DetailKey[] =>
    DETAIL_KEYS.filter((key) => JSON.stringify(edited[key]) !== JSON.stringify(loaded[key]));

const pick = (row: Project, keys: readonly DetailKey[]): Partial<Pick<Project, DetailKey>> =>
    Object.fromEntries(keys.map((key) => [key, row[key]]));

export function useProjectSettings(projectId: string) {
    const queryClient = useQueryClient();
    const {user} = useAuth();
    const [project, setProject] = useState<Project | null>(null);
    /** The last server snapshot: the `expected` side of the next save. */
    const [loadedProject, setLoadedProject] = useState<Project | null>(null);
    const [loading, setLoading] = useState(true);
    const [staleFields, setStaleFields] = useState<string[]>([]);
    const [staleCurrent, setStaleCurrent] = useState<Partial<Project>>({});

    const hasUnsavedChanges = project !== null && loadedProject !== null && changedKeys(project, loadedProject).length > 0;

    const clearStale = () => {
        setStaleFields([]);
        setStaleCurrent({});
    };

    const fetchProject = async (): Promise<Project | null> => {
        if (!projectId) return null;
        setLoading(true);
        const result = await loadProjectForSettings(projectId);
        setLoading(false);
        if (!result.ok) {
            console.error('Error loading project:', result.error);
            toast.error(t('common', 'errors_loadProject'));
            return null;
        }
        return result.data;
    };

    /** A read answered: it is the new baseline, and `mine` names what of the page stays over it. */
    const land = (fresh: Project, mine: (now: Project) => DetailKey[]) => {
        setProject((now) => (now ? {...fresh, ...pick(now, mine(now))} : fresh));
        setLoadedProject(fresh);
        clearStale();
    };

    const loadProject = async () => {
        const fresh = await fetchProject();
        if (fresh) land(fresh, () => []);
    };

    useEffect(() => {
        // Microtask so the loader's setState calls run in an async callback.
        queueMicrotask(() => void loadProject());
    }, [loadProject]);

    const updateProject = (updates: Partial<Project>) => {
        setProject((prev) => (prev ? {...prev, ...updates} : null));
    };

    const persist = async (edited: Project, snapshot: Project): Promise<DetailsSaveOutcome> => {
        const keys = changedKeys(edited, snapshot);
        if (keys.length === 0) return stored(edited, snapshot);
        const fields = pick(edited, keys);
        const expected = pick(snapshot, keys) as ProjectDetailsExpected;

        setLoading(true);
        const result = await saveProjectSettings(projectId, {fields, expected});
        setLoading(false);
        if (!result.ok) {
            const current = staleValuesOf(result.error);
            if (current) {
                const known = {...snapshot, ...current} as Project;
                // An earlier save arrived though its answer did not: that field is stored.
                if (Object.keys(current).every((key) => !changedKeys(edited, known).includes(key as DetailKey))) {
                    return persist(edited, known);
                }
                setStaleFields(Object.keys(current));
                setStaleCurrent(current as Partial<Project>);
                return 'stale';
            }
            console.error('Error updating project:', result.error);
            toast.error(failureText(t('project', 'settingsSaveError'), result.error));
            return 'failed';
        }
        return stored(edited, {...snapshot, ...fields});
    };

    /** The server holds what `edited` has: say so, and read what it holds now. */
    const stored = async (edited: Project, now: Project): Promise<DetailsSaveOutcome> => {
        setLoadedProject(now);
        toast.success(t('project', 'settingsSaveSuccess'));
        if (user?.id) void queryClient.invalidateQueries({queryKey: projectsListKey(user.id)});
        const fresh = await fetchProject();
        // The fields stay open during a save: what no longer holds what was sent was edited since.
        if (fresh) land(fresh, (now) => changedKeys(now, edited));
        return 'saved';
    };

    const saveProject = async (): Promise<DetailsSaveOutcome> =>
        !project || !loadedProject ? 'failed' : hasUnsavedChanges ? persist(project, loadedProject) : 'saved';

    /** Overwrite the contested fields with this page's values. */
    const keepMine = async () => {
        if (!project || !loadedProject) return;
        const snapshot = {...loadedProject, ...staleCurrent};
        setLoadedProject(snapshot);
        clearStale();
        await persist(project, snapshot);
    };

    /** Take the server's values for the contested fields; keep every other edit. */
    const loadLatest = async () => {
        if (!project || !loadedProject) return;
        const fresh = await fetchProject();
        if (!fresh) return;
        const uncontested = changedKeys(project, loadedProject).filter((key) => !staleFields.includes(key));
        // A field typed in since the click is an edit over the value just read.
        land(fresh, (now) => [...uncontested, ...changedKeys(now, project)]);
    };

    return {
        project,
        loading,
        hasUnsavedChanges,
        updateProject,
        saveProject,
        staleFields,
        loadLatest,
        keepMine,
    };
}
