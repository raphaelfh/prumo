/** Puts values into a copy template's `{{name}}`s. One pass: a value that holds `{{x}}` or `$&` goes in as it is, never read again. */
export function fillCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values[name] ?? ''));
}
