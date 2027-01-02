/**
 * Extraction field service — field writes on the typed B-7 endpoints,
 * plus the project permission check.
 *
 * Writes (insert/update/delete/move/reorder) go through apiClient onto
 * `/api/v1/projects/{pid}/templates/{tid}/fields...` — manager-gated,
 * BOLA-checked and server-validated. The permission check still reads
 * PostgREST until the read-path consolidation reaches `project_members`.
 *
 * Service-layer contract (zero-bailouts spec): exported functions never
 * throw across the boundary; they return ErrorResult<T>. try/catch and
 * throw are free here — module-level functions are not compiled by the
 * React Compiler.
 *
 * @module services/extractionFieldService
 */

import {apiClient} from '@/integrations/api/client';
import {createOnce} from '@/integrations/api/repeat';
import {supabase} from '@/integrations/supabase/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import {rethrowTemplateRefusal} from '@/services/templateRefusals';
import type {components} from '@/types/api/schema';
import type {
  ExtractionField,
  ExtractionFieldInsert,
  ExtractionFieldUpdate,
  PermissionCheckResult,
  ProjectMemberRole,
} from '@/types/extraction';

type TemplateFieldRead = components['schemas']['TemplateFieldRead'];
type TemplateFieldDeleteResponse =
  components['schemas']['TemplateFieldDeleteResponse'];
type TemplateFieldReorderResponse =
  components['schemas']['TemplateFieldReorderResponse'];

/**
 * The endpoint payload mirrors `ExtractionField` 1:1 at runtime
 * (Pydantic serializes every key, defaulted or not); the generated type
 * only marks server-defaulted keys optional, so one normalizing cast
 * bridges the generated shape to the editor's interface.
 */
function toExtractionField(row: TemplateFieldRead): ExtractionField {
  return row as ExtractionField;
}

// ---------------------------------------------------------------------------
// Permission check
// ---------------------------------------------------------------------------

/**
 * Check what actions the given user is allowed to perform on a project.
 * Returns a full PermissionCheckResult — never throws.
 */
export function checkProjectPermissions(
  userId: string,
  projectId: string,
): Promise<ErrorResult<PermissionCheckResult>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('project_members')
      .select('role')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .single();

    if (error) throw error;

    const role = data?.role as ProjectMemberRole;
    const isManager = role === 'manager';

    return {
      canView: true,
      canEdit: isManager,
      canDelete: isManager,
      canCreate: isManager,
      role,
    } satisfies PermissionCheckResult;
  }, 'checkProjectPermissions');
}

// ---------------------------------------------------------------------------
// Field CRUD (typed endpoints — B-7)
// ---------------------------------------------------------------------------

/**
 * Create a field in a section of the template and return the created
 * row. A name taken in the section is refused (`templateRefusals`).
 */
export function insertField(
  projectId: string,
  templateId: string,
  newField: ExtractionFieldInsert,
): Promise<ErrorResult<ExtractionField>> {
  return toResult(async () => {
    // The name is made from the label and the list, which may show the first try by now.
    const {name: _name, sort_order: _position, ...same} = newField;
    const row = await createOnce<TemplateFieldRead>({templateId, field: same}, (requestId) => [
      `/api/v1/projects/${projectId}/templates/${templateId}/fields`,
      {...newField, request_id: requestId},
    ]).catch(rethrowTemplateRefusal);
    return toExtractionField(row);
  }, 'insertField');
}

/**
 * Partially update a field and return the updated row. Only the given
 * keys are applied server-side; relocation is `moveField`'s job (the
 * endpoint rejects a smuggled entity_type_id).
 */
export function updateField(
  projectId: string,
  templateId: string,
  fieldId: string,
  updates: ExtractionFieldUpdate,
): Promise<ErrorResult<ExtractionField>> {
  return toResult(async () => {
    const row = await apiClient<TemplateFieldRead>(
      `/api/v1/projects/${projectId}/templates/${templateId}/fields/${fieldId}`,
      {method: 'PATCH', body: updates},
    ).catch(rethrowTemplateRefusal);
    return toExtractionField(row);
  }, 'updateField');
}

/**
 * Delete a field by id. Recorded extraction work refuses the delete: no probe
 * runs before it, so that refusal is the real rule.
 */
export function deleteField(
  projectId: string,
  templateId: string,
  fieldId: string,
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    await apiClient<TemplateFieldDeleteResponse>(
      `/api/v1/projects/${projectId}/templates/${templateId}/fields/${fieldId}`,
      {method: 'DELETE'},
    ).catch(rethrowTemplateRefusal);
  }, 'deleteField');
}

// ---------------------------------------------------------------------------
// Move + reorder
// ---------------------------------------------------------------------------

/** One row of a `reorderFields` batch. */
export interface FieldSortOrderUpdate {
  id: string;
  sort_order: number;
}

/**
 * Atomic batch renumber — callers renumber the whole affected
 * section(s), not just the moved row (sort_order is a per-section
 * RENDERING convention, not a DB invariant). Multi-section batches are
 * legal (a cross-section move renumbers two sections in one batch).
 * The endpoint applies the batch fully or not at all — the old
 * N-independent-UPDATEs partial-failure mode is gone.
 */
export function reorderFields(
  projectId: string,
  templateId: string,
  updates: FieldSortOrderUpdate[],
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    await apiClient<TemplateFieldReorderResponse>(
      `/api/v1/projects/${projectId}/templates/${templateId}/fields/reorder`,
      {method: 'POST', body: {updates}},
    ).catch(rethrowTemplateRefusal);
  }, 'reorderFields');
}

/**
 * Move a field to another section: destination + landing position
 * (caller-computed, end of destination for live gestures).
 *
 * Deliberately NOT expressed through ExtractionFieldUpdate — the
 * inspector form schema must not learn entity_type_id, and the update
 * endpoint rejects it anyway. The server refuses a destination outside
 * the template (422 — the cross-template hole B-6 documented, closed
 * here) and a name taken in the destination (`templateRefusals`).
 */
export function moveField(
  projectId: string,
  templateId: string,
  fieldId: string,
  entityTypeId: string,
  sortOrder: number,
): Promise<ErrorResult<ExtractionField>> {
  return toResult(async () => {
    const row = await apiClient<TemplateFieldRead>(
      `/api/v1/projects/${projectId}/templates/${templateId}/fields/${fieldId}/move`,
      {method: 'POST', body: {entity_type_id: entityTypeId, sort_order: sortOrder}},
    ).catch(rethrowTemplateRefusal);
    return toExtractionField(row);
  }, 'moveField');
}
