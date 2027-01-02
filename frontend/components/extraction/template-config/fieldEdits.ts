import type {ExtractionFieldUpdate} from '@/types/extraction';

import {isChoiceType, type GridField} from './templateTree';

/**
 * The write for a new type: the `field_type` plus a clear for every group the
 * NEW type does not have (options only for a choice, units only for a number).
 */
export function typeChangeUpdates(fieldType: string): ExtractionFieldUpdate {
  return {
    field_type: fieldType as ExtractionFieldUpdate['field_type'],
    ...(isChoiceType(fieldType)
      ? {}
      : {
          allowed_values: null,
          allow_other: false,
          other_label: null,
          other_placeholder: null,
        }),
    ...(fieldType === 'number' ? {} : {unit: null, allowed_units: null}),
  };
}

/** Whether a question of this type has what `updates` writes: options only a choice, units only a number. */
export function fitsType(fieldType: string, updates: ExtractionFieldUpdate): boolean {
  const cleared = new Map<string, unknown>(Object.entries(typeChangeUpdates(updates.field_type ?? fieldType)));
  return Object.entries(updates).every(([column, value]) => !cleared.has(column) || cleared.get(column) === value);
}

/** What each column a question's edits can write holds now. */
function columnsOf(field: GridField) {
  return {
    name: field.key,
    label: field.label,
    field_type: field.fieldType as ExtractionFieldUpdate['field_type'],
    is_required: field.isRequired,
    allowed_values: field.allowedValues,
    allow_other: field.allowOther,
    other_label: field.otherLabel,
    other_placeholder: field.otherPlaceholder,
    unit: field.unit,
    allowed_units: field.allowedUnits,
    allows_not_applicable: field.allowsNotApplicable,
    allows_not_evaluated: field.allowsNotEvaluated,
    llm_description: field.aiInstruction,
    description: field.description,
    is_entity_key: field.isEntityKey,
    analysis_role: field.analysisRole,
    measure: field.measure,
  } satisfies ExtractionFieldUpdate;
}

/** The write that puts back what `updates` is about to change. An earlier type
 * comes back as any new type does: without what it does not have. */
export function undoUpdates(
  field: GridField,
  updates: ExtractionFieldUpdate,
): ExtractionFieldUpdate {
  return {
    ...('field_type' in updates ? typeChangeUpdates(field.fieldType) : {}),
    ...Object.fromEntries(Object.entries(columnsOf(field)).filter(([column]) => column in updates)),
  };
}
