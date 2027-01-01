/**
 * The units a number question offers, and the server accepts: the configured ones (the first is the
 * default), else its own one. With a single one nobody chooses, and the answer is stored without it.
 */
export function offeredUnits(field: { unit?: string | null; allowed_units?: unknown }): string[] {
  if (Array.isArray(field.allowed_units) && field.allowed_units.length > 0) return field.allowed_units;
  return field.unit ? [field.unit] : [];
}
