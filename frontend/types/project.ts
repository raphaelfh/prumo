/**
 * Types for Projects and settings
 *
 * Centralizes project-related interfaces to avoid 'any'
 * and ensure type safety.
 *
 * Based on Supabase generated types for consistency.
 */

import type {Database, Json} from '@/integrations/supabase/types';
import type {reviewTypes} from '@/lib/copy/reviewTypes';

/** Review type (Supabase enum). */
export type ReviewType = Database['public']['Enums']['review_type'];

/** Project member role (Supabase enum). */
export type MemberRole = Database['public']['Enums']['project_member_role'];

/** Each review type's name, and the copy key of the line that says what it is for. */
export const REVIEW_TYPES: Record<ReviewType, {label: string; line: keyof typeof reviewTypes}> = {
    interventional: {label: 'Interventions', line: 'lineInterventional'},
    predictive_model: {label: 'Predictive models', line: 'linePredictive'},
    diagnostic: {label: 'Diagnostic tests', line: 'lineDiagnostic'},
    prognostic: {label: 'Prognostic factors', line: 'linePrognostic'},
    qualitative: {label: 'Qualitative studies', line: 'lineQualitative'},
    scoping: {label: 'Scoping review', line: 'lineScoping'},
    other: {label: 'Other', line: 'lineOther'},
};

/** Metadata per member role for labels and Badge variant. */
export const MEMBER_ROLES: Record<
    MemberRole,
    { label: string; description: string; variant: 'default' | 'secondary' | 'outline' }
> = {
    manager: {
        label: 'Manager',
        description: 'Changes the settings and the team, and does the work of every other role',
        variant: 'default',
    },
    reviewer: {
        label: 'Reviewer',
        description: 'Screens articles, extracts data and assesses quality',
        variant: 'secondary',
    },
    viewer: {
        label: 'Viewer',
        description: 'Sees the project and changes nothing',
        variant: 'outline',
    },
    consensus: {
        label: 'Consensus',
        description: 'Does the work of a reviewer, and settles the answers that differ',
        variant: 'secondary',
    },
};

/**
 * Base Project type from database
 * Uses Supabase-generated type for type safety
 */
export type Project = Database['public']['Tables']['projects']['Row'] & {
    protocol_metadata?: Json;
};

/**
 * Lean type for project lists.
 *
 * `project_members` carries membership rows for this project.
 * `listProjectsForDashboard` narrows the embed to the caller with
 * `.eq('project_members.user_id', …)`, but `isProjectManager` re-checks
 * `user_id` anyway: the RLS policy `project_members_select` lets any member
 * read every member row, so a predicate that trusted the transport would say
 * "manager" for any project that has one.
 *
 * None of this is the security boundary. The archive write is
 * `PATCH /api/v1/projects/{id}/archive`, gated by `require_project_manager`
 * against the same `public.is_project_manager` the `project_update` RLS policy
 * calls. This only decides whether the menu item is offered.
 */
export type ProjectListItem = Pick<
    Project,
    'id' | 'name' | 'description' | 'created_at' | 'updated_at' | 'is_active' | 'review_title'
> & {
    project_members: { user_id: string; role: MemberRole }[];
};

/**
 * The ONE client-side answer to "does this role mean manager?".
 *
 * `useProjectMemberRole` derived the same `role === 'manager'` inline; both
 * now call this, so the hub and a project route cannot disagree within one
 * session. (`extractionFieldService.checkProjectPermissions` is a separate
 * *read* of `project_members`, not a second role predicate — consolidating
 * that read belongs to the ADR-0011 data-path work, not here.)
 */
export function isManagerRole(role: MemberRole | null | undefined): boolean {
    return role === 'manager';
}

/**
 * The ONE client-side answer to "may this role add or edit an article, or add,
 * overwrite or delete its files?" (manager / reviewer / consensus). Mirrors the
 * RLS write policies (`public.is_project_reviewer`) and `ensure_project_reviewer`. A role not yet known (`null`, still loading) and a
 * viewer both answer false, so the controls never flash for a viewer.
 */
export function canEditArticles(role: MemberRole | null | undefined): boolean {
    return role != null && role !== 'viewer';
}

/** True when `userId`'s OWN membership row on this project is a manager row. */
export function isProjectManager(project: ProjectListItem, userId: string): boolean {
    return project.project_members.some(
        (member) => member.user_id === userId && isManagerRole(member.role),
    );
}

/**
 * Lean type for project context.
 */
export type ProjectSummary = Pick<
    Project,
    'id' | 'name' | 'description' | 'review_title' | 'condition_studied'
>;


