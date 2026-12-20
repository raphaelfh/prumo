/** Replaces each `{{name}}` in a copy template with its value. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, String(v)), template);
}
