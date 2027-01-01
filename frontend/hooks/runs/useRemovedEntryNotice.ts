/**
 * Tells the person, once for an entry, that somebody removed it and that their
 * answers went with it. Two paths find that out, a refused write
 * (ENTRY_REMOVED) and a fresh read of the run, in either order, also a read made
 * on coming back from another article. An entry the
 * person removed themselves, or one without an answer of theirs, is never told.
 */
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

import type { RunViewResponse } from '@/hooks/runs/types';
import { t } from '@/lib/copy';
import { isValueFilled } from '@/lib/extraction/valueSemantics';
import { parseCoordKey } from '@/lib/runs/coord';
import type { RunForm } from '@/lib/runs/runForm';

interface Part { parent: string | null; repeats: boolean; label: string | null }

export function useRemovedEntryNotice(runDetail: RunViewResponse | undefined, {scope, read, values}: Pick<RunForm, 'scope' | 'read' | 'values'>) {
  // Kept after an entry leaves the run view: that is when its place is asked for.
  const partsRef = useRef(new Map<string, Part>());
  /** By form scope: the listed instances that held an answer when the form was last shown. */
  const answeredRef = useRef(new Map<string, ReadonlySet<string>>());
  /** Entries there is nothing (more) to say about: told, or removed by the person. */
  const quietRef = useRef(new Set<string>());
  useEffect(() => {
    const repeating = new Set((runDetail?.entity_types ?? []).filter(type => type.cardinality === 'many').map(type => type.id));
    for (const part of runDetail?.instances ?? []) {
      partsRef.current.set(part.id, {parent: part.parent_instance_id ?? null, repeats: repeating.has(part.entity_type_id), label: part.label ?? null});
    }
  }, [runDetail]);

  // A fresh read took answers along: the entry is the outermost one removed.
  useEffect(() => {
    if (!read.edited) return;
    const listed = new Set(read.entries);
    for (const instanceId of answeredRef.current.get(scope) ?? []) {
      if (listed.has(instanceId)) continue;
      const path = pathOf(partsRef.current, instanceId);
      tell(partsRef.current, quietRef.current, path, path.filter(id => !listed.has(id)).at(-1) ?? instanceId);
    }
    // An entry just added is not listed yet: it is not one that went.
    answeredRef.current.set(scope, new Set(Object.entries(values)
      .filter(([, value]) => isValueFilled(value))
      .map(([key]) => parseCoordKey(key).instanceId)
      .filter(id => listed.has(id))));
  }, [scope, read, values]);

  return {
    /** A write was refused: the entry is the nearest repeating one, since a section inside it goes with it. */
    tellRefused: (instanceId: string) => {
      const path = pathOf(partsRef.current, instanceId);
      tell(partsRef.current, quietRef.current, path, path.find(id => partsRef.current.get(id)?.repeats) ?? instanceId);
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

/** The instance and what it is in, innermost first. */
function pathOf(parts: ReadonlyMap<string, Part>, instanceId: string): string[] {
  const path = [instanceId];
  for (let parent = parts.get(instanceId)?.parent; parent; parent = parts.get(parent)?.parent) path.push(parent);
  return path;
}

function tell(parts: ReadonlyMap<string, Part>, quiet: Set<string>, path: string[], entryId: string): void {
  if (path.some(id => quiet.has(id))) return;
  quiet.add(entryId);
  const label = parts.get(entryId)?.label?.trim();
  // It stays until it is closed: the answers are gone from the page, and nothing else says why.
  toast.error(label ? t('extraction', 'errors_entryRemoved').replace('{{entry}}', () => label) : t('extraction', 'errors_entryRemovedUnnamed'), {duration: Infinity});
}
