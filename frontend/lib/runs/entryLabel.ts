/** Where a question stands: its section, and the entry when its name adds something. */
export function entryLabel(
  section: { label?: string | null; name?: string | null },
  entry: { label?: string | null },
): string {
  const sectionName = section.label ?? section.name ?? '';
  return entry.label && entry.label !== sectionName ? `${sectionName} · ${entry.label}` : sectionName;
}
