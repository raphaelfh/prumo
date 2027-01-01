// frontend/services/projectSettingsService.ts
/**
 * Project settings service — IO for the Settings page and the
 * comparison-permission checks.
 *
 * Writes to `projects` go through the API (`apiClient`): the details save
 * (PATCH /projects/{id}/details, optimistic precondition) and the delete
 * (DELETE /projects/{id}); the browser role holds no INSERT/UPDATE/DELETE
 * grant on that table. The remaining Supabase calls are the Settings load,
 * the role and comparison-permission reads and the profile read. The team is
 * `projectTeamService`.
 *
 * Service-layer contract (zero-bailouts spec): exported functions never
 * throw across the boundary; they return ErrorResult<T>. try/catch and
 * throw are free here — module-level functions are not compiled by the
 * React Compiler.
 */
import {apiClient, ApiError} from '@/integrations/api/client';
import {supabase} from '@/integrations/supabase/client';
import type {components} from '@/types/api/schema';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {Project} from '@/types/project';
import type {ProjectMemberRole} from '@/types/extraction';
import {getRolePermissions, isValidUserRole, type ManagerVisibilitySettings, type PermissionRules, type ReviewKind, type UserRole} from '@/lib/comparison/permissions';

// ---------------------------------------------------------------------------
// AdvancedSettingsSection: delete project
// ---------------------------------------------------------------------------

type ProjectDeleteRead = components['schemas']['ProjectDeleteRead'];

/**
 * Delete a project by id (`DELETE /api/v1/projects/{id}`, manager-gated).
 * A non-manager's attempt comes back as an ApiError 403, never as an empty
 * success; a non-member or missing project as a 404.
 *
 * NOTE: toast messages are handled by the caller (AdvancedSettingsSection).
 */
export function deleteProject(projectId: string): Promise<ErrorResult<ProjectDeleteRead>> {
  return toResult(
    () => apiClient<ProjectDeleteRead>(`/api/v1/projects/${projectId}`, {method: 'DELETE'}),
    'projectSettingsService.deleteProject',
  );
}

// ---------------------------------------------------------------------------
// useComparisonPermissions: load role + blind mode in one call
// ---------------------------------------------------------------------------

export interface ComparisonPermissionsData {
  userRole: UserRole;
  isBlindMode: boolean;
  rules: PermissionRules;
}

// ---------------------------------------------------------------------------
// useProjectSettings: load and save project
// ---------------------------------------------------------------------------

/**
 * Load a single project row for the settings hook.
 *
 * NOTE: toast messages are handled by the caller.
 */
export function loadProjectForSettings(
  projectId: string,
): Promise<ErrorResult<Project>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('projects')
      .select('*')
      .eq('id', projectId)
      .single();
    if (error) throw error;
    return data as Project;
  }, 'projectSettingsService.loadProjectForSettings');
}

export type ProjectDetailsExpected = components['schemas']['ProjectDetailsExpected'];
type ProjectDetailsUpdate = components['schemas']['ProjectDetailsUpdate'];
type ProjectDetailsRead = components['schemas']['ProjectDetailsRead'];

/**
 * Persist the changed descriptive fields; `expected` holds the values the
 * page loaded (409 STALE_VALUE when any moved server-side).
 *
 * NOTE: toast messages are handled by the caller.
 */
export function saveProjectSettings(
  projectId: string,
  body: ProjectDetailsUpdate,
): Promise<ErrorResult<ProjectDetailsRead>> {
  return toResult(
    () => apiClient<ProjectDetailsRead>(`/api/v1/projects/${projectId}/details`, {method: 'PATCH', body}),
    'projectSettingsService.saveProjectSettings',
  );
}

/** The server's current values of the contested fields for a 409 STALE_VALUE; null for any other error. */
export function staleValuesOf(error: Error): Record<string, unknown> | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'STALE_VALUE') return null;
  const current = error.details?.current;
  return isRecord(current) ? current : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------------------
// useProjectMemberRole: member role lookup
// ---------------------------------------------------------------------------

/**
 * Fetch the current user's role in a project.
 * Returns null when the user is not a member.
 *
 * NOTE: errors are silently cleared (role → null) by the caller.
 */
export function getProjectMemberRole(
  projectId: string,
  userId: string,
): Promise<ErrorResult<ProjectMemberRole | null>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .single();
    if (error) return null;
    return (data?.role as ProjectMemberRole | null) ?? null;
  }, 'projectSettingsService.getProjectMemberRole');
}

// ---------------------------------------------------------------------------
// useNavigation: user profile
// ---------------------------------------------------------------------------

export interface ProfileRow {
  full_name: string | null;
  avatar_url: string | null;
}

/**
 * Load the profiles row for the given user.
 * Returns null when not found (caller falls back to auth metadata).
 *
 * NOTE: errors are silently handled by the caller.
 */
export function loadUserProfile(
  userId: string,
): Promise<ErrorResult<ProfileRow | null>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('profiles')
      .select('full_name, avatar_url')
      .eq('id', userId)
      .single();
    if (error) return null;
    return data as ProfileRow | null;
  }, 'projectSettingsService.loadUserProfile');
}

/**
 * Load the member role and project blind-mode setting for comparison
 * permission computation. Throws when the member row is not found or the
 * role is invalid, so useComparisonPermissions can apply a safe fallback.
 *
 * NOTE: error messages are stored in hook state, not shown as toasts.
 */
export function loadComparisonPermissions(
  projectId: string,
  userId: string,
  kind: ReviewKind,
): Promise<ErrorResult<ComparisonPermissionsData>> {
  return toResult(async () => {
    const {data: member, error: memberError} = await supabase
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .single();
    if (memberError) throw memberError;
    if (!member) throw new Error('User is not a project member');

    const {data: project, error: projectError} = await supabase
      .from('projects')
      .select('settings')
      .eq('id', projectId)
      .single();
    if (projectError) throw projectError;

    const role = member.role;
    if (!isValidUserRole(role)) throw new Error(`Invalid role: ${role}`);

    const settings = (project?.settings as ManagerVisibilitySettings | null) ?? undefined;
    const rules = getRolePermissions(role, settings, kind);
    // "Blind" = the current user cannot see peers for this kind. Drives the
    // EyeOff badge; per-user truth now, not the old project-wide flag.
    const isBlindMode = !rules.canSeeOthers;
    return {userRole: role, isBlindMode, rules};
  }, 'projectSettingsService.loadComparisonPermissions');
}
