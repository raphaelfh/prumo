/**
 * Snake_case key generation for template structure (fields + sections).
 *
 * Extracted from the late add-field dialog (B-5 Task 4) so the
 * ghost-row insert queue and AddSectionDialog share ONE implementation.
 *
 * @module lib/extraction/slug
 */

/** Generate a snake_case name from a human label. */
export function generateSnakeCaseName(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD') // Normalize to decompose accents
    .replace(/[\u0300-\u036f]/g, '') // Remove accents
    .replace(/[^a-z0-9]+/g, '_') // Replace non-alphanumeric with _
    .replace(/^_+|_+$/g, '') // Remove leading/trailing _
    .replace(/_+/g, '_'); // Collapse consecutive _
}

/** Room for a collision suffix (`_99`) inside the 50-char schema cap. */
const FIELD_KEY_BASE_MAX = 46;

/**
 * Technical name of a new question or section: slug + validity guard +
 * collision suffix. Nobody types one; a person only ever writes the label.
 *
 * The guard keeps the key inside `ExtractionFieldSchema`'s
 * `/^[a-z][a-z0-9_]*$/` + length rules so a chain never dead-ends on a
 * digit-leading or too-short label. The suffix walks `_2`, `_3`, … past
 * every name in `taken` — the caller must include IN-QUEUE names, not
 * just committed ones: the unique index `uq_extraction_fields_entity_type_name`
 * on `(entity_type_id, name)` (alembic 0050) refuses a duplicate, so a stale
 * set makes the insert fail with a 409 instead of saving the field.
 */
export function uniqueKey(
  label: string,
  taken: ReadonlySet<string>,
  kind: 'field' | 'section',
): string {
  let base = generateSnakeCaseName(label);
  if (!/^[a-z]/.test(base)) base = base ? `${kind}_${base}` : kind;
  if (base.length < 2) base = `${base}_${kind}`;
  base = base.slice(0, FIELD_KEY_BASE_MAX).replace(/_+$/, '');
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
