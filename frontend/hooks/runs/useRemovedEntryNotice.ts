/**
 * Tells the person, once for an entry, that somebody removed it while an answer
 * of theirs in it was not saved. Two paths find that out, a refused write
 * (ENTRY_REMOVED) and a fresh read of the run, in either order. An entry the
 * person removed themselves is never told.
 */
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

import type { RunViewResponse } from '@/hooks/runs/types';
import { t } from '@/lib/copy';

interface Part { parent: string | null; repeats: boolean }

export function useRemovedEntryNotice(runDetail: RunViewResponse | undefined) {
  // Kept after an entry leaves the run view: that is when its place is asked for.
  const partsRef = useRef(new Map<string, Part>());
  /** Entries there is nothing (more) to say about: told, or removed by the person. */
  const quietRef = useRef(new Set<string>());
  useEffect(() => {
    const repeating = new Set((runDetail?.entity_types ?? []).filter(type => type.cardinality === 'many').map(type => type.id));
    for (const part of runDetail?.instances ?? []) {
      partsRef.current.set(part.id, {parent: part.parent_instance_id ?? null, repeats: repeating.has(part.entity_type_id)});
    }
  }, [runDetail]);

  /** The instance and what it is in, innermost first. */
  const pathOf = (instanceId: string): string[] => {
    const path = [instanceId];
    for (let parent = partsRef.current.get(instanceId)?.parent; parent; parent = partsRef.current.get(parent)?.parent) path.push(parent);
    return path;
  };
  const tell = (path: string[], entryId: string) => {
    if (path.some(id => quietRef.current.has(id))) return;
    quietRef.current.add(entryId);
    toast.error(t('extraction', 'errors_entryRemoved'));
  };

  return {
    /** A write was refused: the entry is the nearest repeating one, since a section inside it goes with it. */
    tellRefused: (instanceId: string) => {
      const path = pathOf(instanceId);
      tell(path, path.find(id => partsRef.current.get(id)?.repeats) ?? instanceId);
    },
    /** A fresh read dropped unsaved answers in these instances: the entry is the outermost one removed. */
    tellDropped: (instanceIds: string[], removed: ReadonlySet<string>) => {
      for (const instanceId of instanceIds.filter(id => removed.has(id))) {
        const path = pathOf(instanceId);
        tell(path, path.filter(id => removed.has(id)).at(-1) ?? instanceId);
      }
    },
    /** The person removes these entries themselves. Call the result when that was refused. */
    leaveEntries: (instanceIds: string[]): (() => void) => {
      const added = instanceIds.filter(id => !quietRef.current.has(id));
      for (const id of added) quietRef.current.add(id);
      return () => {
        for (const id of added) quietRef.current.delete(id);
      };
    },
  };
}
