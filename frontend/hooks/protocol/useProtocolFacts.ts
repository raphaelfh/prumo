import {useCallback, useSyncExternalStore} from 'react';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {openNeeds, type Edits, type ProtocolSectionId} from '@/lib/protocol/fields';
import {editsIn, editsOutsideSearches, isUnstarted, type Ledger} from '@/lib/protocol/ledger';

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
  return useSyncExternalStore(subscribe, () => select(editsIn(form.getValues(), ledger), ledger));
}

const SECTION_IDS = ['question', 'eligibility', 'searches', 'methods', 'registration'] as const satisfies readonly ProtocolSectionId[];

/** Per section, how many needed fields are still open, counting what is typed and not yet saved. */
export function useSectionsLeft(doc: ProtocolDocumentApi): Record<ProtocolSectionId, number> {
  // One string, so that a keystroke that changes no count renders nothing.
  const counts = useProtocolFact(doc, (edits, ledger) => {
    const open = openNeeds(edits, ledger.read);
    return SECTION_IDS.map((id) => open.filter((need) => need.section === id).length).join(',');
  }).split(',');
  const at = (id: ProtocolSectionId) => Number(counts[SECTION_IDS.indexOf(id)]);
  return {
    question: at('question'),
    eligibility: at('eligibility'),
    searches: at('searches'),
    methods: at('methods'),
    registration: at('registration'),
  };
}

export const isDirty = (edits: Edits): boolean => Object.keys(edits).length > 0;

/** The start box is in charge: outside the section Searches nothing is written or typed, and "Fill it in myself" is not used. */
export const isStarting = (edits: Edits, ledger: Ledger): boolean =>
  isUnstarted(ledger.read) && !ledger.started && !editsOutsideSearches(edits);

/** The keys of the clashes still waiting for a choice, joined by ','. */
export const openClashKeys = (edits: Edits, ledger: Ledger): string =>
  ledger.clashes
    .map((clash) => clash.key)
    .filter((key) => key in edits)
    .join(',');
