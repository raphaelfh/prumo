/** Replaces each `{{name}}` in a copy template with its value, put in by a function: a `$` in it is no pattern. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{{${k}}}`, () => String(v)), template);
}
