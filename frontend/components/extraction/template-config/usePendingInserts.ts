import {useMemo, useState} from 'react';

import {useInsertTemplateField} from '@/hooks/extraction/useInsertTemplateField';
import type {TemplateEntityTypeWithFields} from '@/hooks/extraction/useTemplateEntityTypes';
import type {ExtractionFieldUpdate} from '@/types/extraction';

import type {TemplateFieldInput} from './templateTree';

/** Optimistic ghost insert: rendered under `clientKey` until the drain
 * refetch serves the committed row, then pruned (`onDrained`).
 * `overrides` carries inspector/control-cell edits made while the row is
 * still pending, so the optimistic copy tracks the queued writes. */
interface PendingInsert {
  clientKey: string;
  entityTypeId: string;
  name: string;
  label: string;
  sortOrder: number;
  serverId: string | null;
  overrides: ExtractionFieldUpdate;
}

/**
 * New questions between the Enter that made them and the list that serves
 * them. They live HERE and are merged into the rows the grid draws, never into
 * the shared template-entity-types cache, which the worklist and dashboard read.
 */
export function usePendingInserts({
  projectId,
  templateId,
  entityTypes,
  onDrained,
}: {
  projectId: string;
  templateId: string;
  entityTypes: TemplateEntityTypeWithFields[];
  /** Client key → server id of every row that just got its real id. */
  onDrained: (confirmed: ReadonlyMap<string, string>) => void;
}) {
  const [pending, setPending] = useState<PendingInsert[]>([]);
  // Client key → server id for confirmed pending rows: the grid's focus
  // coordinate follows the identity when the drain refetch swaps the row.
  const [rowIdRemaps, setRowIdRemaps] = useState<ReadonlyMap<string, string>>(new Map());

  const queue = useInsertTemplateField({
    projectId,
    templateId,
    onConfirmed: (clientKey, field) => {
      setPending((prev) =>
        prev.map((p) => (p.clientKey === clientKey ? {...p, serverId: field.id} : p)),
      );
      setRowIdRemaps((prev) => new Map(prev).set(clientKey, field.id));
    },
    onFailed: (clientKey) => {
      setPending((prev) => prev.filter((p) => p.clientKey !== clientKey));
    },
    onDrained: (confirmed) => {
      // The drain invalidation awaited its refetch: confirmed rows are
      // served by the cache now — drop the optimistic copies.
      setPending((prev) => prev.filter((p) => p.serverId === null));
      onDrained(confirmed);
    },
  });

  // Rows still client-keyed: the grid disables their row-menu Delete (a
  // queued insert has no cancel API — Task 7) and every move path skips them.
  const pendingRowIds = useMemo(() => new Set(pending.map((p) => p.clientKey)), [pending]);

  /** The rows read, plus the ones still on their way. A confirmed row the
   * list already serves is skipped, so the drain never shows a duplicate. */
  const withPending = (fields: TemplateFieldInput[]): TemplateFieldInput[] => {
    const fetchedIds = new Set(fields.map((f) => f.id));
    return [
      ...fields,
      ...pending
        .filter((p) => !(p.serverId && fetchedIds.has(p.serverId)))
        .map((p) => ({
          field_type: 'text',
          // Queued edits on the still-pending row (rule 5) — the identity
          // keys below always win.
          ...p.overrides,
          id: p.clientKey,
          entity_type_id: p.entityTypeId,
          name: p.name,
          label: p.label,
          sort_order: p.sortOrder,
        })),
    ];
  };

  /** Names of the questions on their way into a section, `except` one of them. */
  const pendingNames = (sectionId: string, except: string): string[] =>
    pending
      .filter((p) => p.entityTypeId === sectionId && p.clientKey !== except)
      .map((p) => p.name);

  /** Edit on a STILL-PENDING row: update the optimistic copy and queue the
   * write behind the row's insert by client key (concurrency rule 5). */
  const updatePending = (clientKey: string, updates: ExtractionFieldUpdate) => {
    setPending((prev) =>
      prev.map((p) =>
        p.clientKey === clientKey
          ? {
              ...p,
              label: updates.label ?? p.label,
              name: updates.name ?? p.name,
              overrides: {...p.overrides, ...updates},
            }
          : p,
      ),
    );
    queue.enqueueUpdate(clientKey, updates);
  };

  /** Ghost-row commit: the queue resolves the collision-suffixed key
   * synchronously so the optimistic row can render at once; sort_order is
   * provisional for display — the DB value is computed at dequeue time.
   * For a question that is added again: `changes` follow it, and it is known by its `firstLabel`. */
  const insertField = (
    sectionId: string,
    label: string,
    {changes = {}, firstLabel}: {changes?: ExtractionFieldUpdate; firstLabel?: string} = {},
  ) => {
    const committed = entityTypes.find((et) => et.id === sectionId)?.fields ?? [];
    const baseSortOrder = committed.reduce((max, f) => Math.max(max, f.sort_order), 0);
    const sortOrder =
      pending
        .filter((p) => p.entityTypeId === sectionId)
        .reduce((max, p) => Math.max(max, p.sortOrder), baseSortOrder) + 1;
    const {clientKey, name} = queue.enqueueInsert({
      entityTypeId: sectionId,
      label,
      firstLabel,
      existingNames: committed.map((f) => f.name),
      baseSortOrder,
    });
    setPending((prev) => [
      ...prev,
      {
        clientKey,
        entityTypeId: sectionId,
        name,
        label,
        sortOrder,
        serverId: null,
        overrides: {},
      },
    ]);
    if (Object.keys(changes).length > 0) updatePending(clientKey, changes);
  };

  return {pendingRowIds, rowIdRemaps, withPending, pendingNames, updatePending, insertField};
}
