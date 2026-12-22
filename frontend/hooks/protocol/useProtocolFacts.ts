import {useCallback, useSyncExternalStore} from 'react';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {editsOf, type Edits} from '@/lib/protocol/fields';
import type {Ledger} from '@/lib/protocol/ledger';

/**
 * One small fact derived from the edits and the ledger. The caller renders only when the answer
 * changes, not on every keystroke. Not `useWatch({compute})`: that keeps an old closure when only
 * the ledger moves.
 */
export function useProtocolFact<P extends string | number | boolean>(
  doc: ProtocolDocumentApi,
  select: (edits: Edits, ledger: Ledger) => P,
): P {
  const {form, ledger} = doc;
  const subscribe = useCallback(
    (notify: () => void) => form.subscribe({formState: {values: true}, callback: notify}),
    [form],
  );
  return useSyncExternalStore(subscribe, () => select(editsOf(form.getValues(), ledger.read), ledger));
}

export const isDirty = (edits: Edits): boolean => Object.keys(edits).length > 0;

/** The start box is in charge: nothing written yet, nothing typed, and "Fill it in myself" not used. */
export const isStarting = (edits: Edits, ledger: Ledger): boolean =>
  ledger.read.is_empty && !ledger.started && !isDirty(edits);

/** The keys of the clashes still waiting for a choice, joined by ','. A clash whose field is no longer edited is none. */
export const openClashKeys = (edits: Edits, ledger: Ledger): string =>
  ledger.clashes
    .map((clash) => clash.key)
    .filter((key) => key in edits)
    .join(',');
