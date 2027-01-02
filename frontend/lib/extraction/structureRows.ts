/**
 * The list of sections and questions with one confirmed write in it. Each
 * returns new rows: the list is a query's data.
 */
import type {TemplateEntityTypeWithFields} from '@/hooks/extraction/useTemplateEntityTypes';
import type {ExtractionField, ExtractionFieldUpdate} from '@/types/extraction';

type Rows = TemplateEntityTypeWithFields[];

const mapFields = (rows: Rows, change: (fields: ExtractionField[]) => ExtractionField[]): Rows =>
  rows.map((section) => ({...section, fields: change(section.fields)}));

export const withFieldChange = (rows: Rows, fieldId: string, updates: ExtractionFieldUpdate): Rows =>
  mapFields(rows, (fields) =>
    fields.map((field) => (field.id === fieldId ? {...field, ...updates} : field)),
  );

/** Whether the form has this question or section. */
export const hasRow = (rows: Rows, rowId: string): boolean =>
  rows.some(({id, fields}) => id === rowId || fields.some((field) => field.id === rowId));

/** A question, or a section with all that goes with it: its questions, and the sections inside. */
export function rowsUnder(rows: Rows, rowId: string): Set<string> {
  const inside = (parentId: string): string[] =>
    rows
      .filter((section) => section.parent_entity_type_id === parentId)
      .flatMap(({id}) => [id, ...inside(id)]);
  const sections = new Set([rowId, ...inside(rowId)]);
  const questions = rows.filter(({id}) => sections.has(id)).flatMap(({fields}) => fields.map(({id}) => id));
  return new Set([...sections, ...questions]);
}

export const withoutRows = (rows: Rows, rowIds: ReadonlySet<string>): Rows =>
  mapFields(
    rows.filter(({id}) => !rowIds.has(id)),
    (fields) => fields.filter(({id}) => !rowIds.has(id)),
  );

/** Puts new questions in their sections; one the list has already is left as it was read. */
export function withNewFields(rows: Rows, added: readonly ExtractionField[]): Rows {
  const listed = new Set(rows.flatMap((section) => section.fields.map((field) => field.id)));
  const missing = added.filter((field) => !listed.has(field.id));
  return rows.map((section) => ({
    ...section,
    fields: [...section.fields, ...missing.filter((field) => field.entity_type_id === section.id)],
  }));
}

export const withSectionChange = (
  rows: Rows,
  sectionId: string,
  change: Partial<Pick<TemplateEntityTypeWithFields, 'label' | 'description' | 'cardinality' | 'entry_label'>>,
): Rows => rows.map((section) => (section.id === sectionId ? {...section, ...change} : section));
