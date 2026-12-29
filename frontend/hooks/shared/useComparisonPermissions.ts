/**
 * Unified comparison permissions hook
 *
 * Centralizes all permission logic for comparing
 * extractions/assessments across users.
 *
 * Used in ExtractionFullScreen and other comparison-enabled screens.
 *
 * Eliminates code duplication and ensures consistency.
 *
 * @hook
 */

import {useEffect, useRef, useState} from 'react';
import {loadComparisonPermissions} from '@/services/projectSettingsService';
import {type PermissionRules, type ReviewKind, type UserRole} from '@/lib/comparison/permissions';
import {t} from '@/lib/copy';

/**
 * Full permission state
 */
export interface ComparisonPermissions extends PermissionRules {
  /** `reviewer` while `roleKnown` is false: the safe minimum, not a fact. */
  userRole: UserRole;
  /** A read succeeded for these ids. Stays true during `refresh()`; false after an error. */
  roleKnown: boolean;
  isBlindMode: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/** Minimum permissions, before the first read of a set of ids answers. */
const unread = (loading: boolean): Omit<ComparisonPermissions, 'refresh'> => ({
  userRole: 'reviewer',
  roleKnown: false,
  isBlindMode: false,
  canSeeOthers: false,
  canResolveConflicts: false,
  canManageBlindMode: false,
  canExport: false,
  canEditTemplate: false,
  loading,
  error: null,
});

/**
 * Hook to load and manage comparison permissions
 *
 * Runs 2 optimized queries:
 * 1. Fetch member role in project
 * 2. Fetch the per-kind manager-visibility setting
 *    (`projects.settings.managers_see_reviewers[kind]`)
 *
 * @param projectId - Project ID
 * @param userId - User ID
 * @param kind - `extraction` | `quality_assessment` (the policy is per-kind)
 * @returns Full permissions with loading state
 *
 * @example
 * const permissions = useComparisonPermissions(projectId, userId, 'extraction');
 *
 * if (permissions.loading) return <Loader />;
 * if (!permissions.canSeeOthers) return null;
 *
 * return <ComparisonView ... />;
 */
export function useComparisonPermissions(
  projectId: string,
  userId: string,
  kind: ReviewKind
): ComparisonPermissions {
  const [permissions, setPermissions] = useState(() =>
    // Only show the loader when there is actually something to load.
    unread(Boolean(projectId && userId)),
  );

  // New ids: what the old ones allowed says nothing about them (during render,
  // not via effect, so no frame shows the old role).
  const [prevKey, setPrevKey] = useState({ projectId, userId, kind });
  if (prevKey.projectId !== projectId || prevKey.userId !== userId || prevKey.kind !== kind) {
    setPrevKey({ projectId, userId, kind });
    setPermissions(unread(Boolean(projectId && userId)));
  }

  // Monotonic generation token: only the most-recent fetch may commit. Without
  // it a slow stale response overwrites a newer one — e.g. the mount fetch
  // (still blind) resolving after the `refresh()` a manager's Reveal fires
  // (`onReveal` → setManagerReviewVisibility → refresh), reverting the screen
  // to blind mode despite a successful reveal. Mirrors useQAAssessmentSession.
  const generationRef = useRef(0);

  // A `refresh` handed out for earlier ids (a Reveal still in flight while the
  // project changes) must not read, let alone commit, the old project's role.
  const idsKey = `${projectId}|${userId}|${kind}`;
  const currentIdsRef = useRef(idsKey);

  const fetchPermissions = async () => {
    if (currentIdsRef.current !== idsKey) return;
    const myGeneration = ++generationRef.current;
    setPermissions(prev => ({ ...prev, loading: true, error: null }));

    const result = await loadComparisonPermissions(projectId, userId, kind);

    // A newer fetch (param change, unmount, or a concurrent refresh) superseded
    // this one while it was in flight — discard its now-stale result.
    if (myGeneration !== generationRef.current) return;

    if (result.ok) {
      setPermissions({
        userRole: result.data.userRole,
        roleKnown: true,
        isBlindMode: result.data.isBlindMode,
        ...result.data.rules,
        loading: false,
        error: null,
      });
    } else {
      console.error('Error loading comparison permissions:', result.error);
      // Error state: assume minimum permissions (safe)
      setPermissions({
        ...unread(false),
        isBlindMode: true, // Assume blind mode on error (safer)
        error: result.error.message || t('common', 'errors_loadPermissions'),
      });
    }
  };

  useEffect(() => {
    currentIdsRef.current = idsKey;
    if (!projectId || !userId) {
      return;
    }
    // Microtask so the loader's setState calls run in an async callback.
    queueMicrotask(() => void fetchPermissions());
    return () => {
      // Supersede any in-flight fetch when the coordinates change or the
      // component unmounts, so its late resolve is dropped, not committed.
      generationRef.current += 1;
    };
  }, [projectId, userId, idsKey, fetchPermissions]);

  // Return refresh function to reload permissions
  return {
    ...permissions,
    refresh: fetchPermissions,
  };
}
