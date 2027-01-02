/**
 * Every question of every entry, in the order of the tree the form renders:
 * what is missing under another entry's tab is missing too.
 */
import { resolveEntryGroup } from '@/lib/extraction/entrySlots';
import { isValueEmpty } from '@/lib/extraction/valueSemantics';
import { coordKey } from '@/lib/runs/coord';
import type { FormQuestion } from '@/lib/runs/nextGap';
import type { ExtractionEntityTypeWithFields, ExtractionInstance } from '@/types/extraction';

interface ExtractionQuestion extends FormQuestion {
  allowsNoInformation: boolean;
  /** Its entry is the one on screen. */
  shown: boolean;
}

export function formQuestions({ articleId, entityTypes, instances, values, activeEntries }: {
  articleId: string;
  entityTypes: readonly ExtractionEntityTypeWithFields[];
  instances: ExtractionInstance[];
  values: Readonly<Record<string, unknown>>;
  activeEntries: Record<string, string>;
}): ExtractionQuestion[] {
  const questions: ExtractionQuestion[] = [];
  const visited = new Set<string>();
  const walk = (entity: ExtractionEntityTypeWithFields, parent: string | null, path: string[], shown: boolean) => {
    const slot = `${entity.id}/${parent ?? ''}`;
    if (visited.has(slot)) return;
    visited.add(slot);
    const { entries, activeEntryId } = resolveEntryGroup(articleId, entity.id, parent, instances, activeEntries);
    const children = entityTypes.filter((item) => item.parent_entity_type_id === entity.id);
    for (const entry of entries) {
      const entryPath = entity.cardinality === 'many' ? [...path, entry.label ?? ''] : path;
      const place = entryPath.filter(Boolean).join(' · ') || entity.label;
      // A section with children shows one entry; without, all its cards.
      const entryShown = shown && (children.length === 0 || entry.id === activeEntryId);
      for (const field of entity.fields) {
        questions.push({
          instanceId: entry.id,
          fieldId: field.id,
          sectionId: entity.id,
          label: field.label,
          place,
          shown: entryShown,
          allowsNoInformation: field.allows_no_information !== false,
          gap: !isValueEmpty(values[coordKey(entry.id, field.id)]) ? null : field.is_required ? 'required' : 'optional',
        });
      }
      for (const child of children) walk(child, entry.id, entryPath, entryShown);
    }
  };
  for (const root of entityTypes) if (!root.parent_entity_type_id) walk(root, null, [], true);
  return questions;
}
