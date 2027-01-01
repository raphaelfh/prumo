/**
 * Worklist completion % of one article, and the required questions left in it,
 * with the sections its own study-type classification takes out of play removed
 * first.
 *
 * `computeRequiredFieldProgress` is deliberately NOT changed: its numerator
 * maps value keys through the projections it is handed, so dropping an entity
 * type from the array removes it from BOTH sides of the metric. An excluded
 * part is therefore not work owed, and a value left in it by a since-
 * reclassified assessment is not progress either — the row can neither stall
 * below 100% nor climb above what the instrument actually asks for.
 *
 * Extraction surfaces pass no schema and are inert by construction.
 */
import { computeRequiredFieldProgress, computeRowProgress, entriesByType, valuesByCoord } from "@/lib/extraction/progress";
import type { ProgressInstanceRow, ProgressValueRow } from "@/lib/extraction/progress";
import { outOfScopeSectionsOnRow } from "@/lib/qa/studyTypeScope";
import type { ExtractionField } from "@/types/extraction";

interface ScopedEntityType {
  id: string;
  name: string;
  is_required?: boolean;
  fields: ExtractionField[];
}

/** The sections the article's own study type leaves in play. */
function inScope(
  templateSchema: unknown,
  entityTypes: ScopedEntityType[],
  instances: ProgressInstanceRow[],
  values: ProgressValueRow[],
): ScopedEntityType[] {
  const excluded = outOfScopeSectionsOnRow(templateSchema, entityTypes, instances, values);
  return entityTypes.filter((et) => !excluded.has(et.name));
}

export function scopedRowProgress(
  templateSchema: unknown,
  entityTypes: ScopedEntityType[],
  instances: ProgressInstanceRow[],
  values: ProgressValueRow[],
): number {
  return computeRowProgress(instances, values, inScope(templateSchema, entityTypes, instances, values));
}

/** How many required questions of the form in force one person's answers leave open. */
export function scopedRequiredLeft(
  templateSchema: unknown,
  entityTypes: ScopedEntityType[],
  instances: ProgressInstanceRow[],
  values: ProgressValueRow[],
): number {
  const {totalFields, completedFields} = computeRequiredFieldProgress(
    valuesByCoord(values),
    inScope(templateSchema, entityTypes, instances, values),
    entriesByType(instances),
  );
  return totalFields - completedFields;
}
