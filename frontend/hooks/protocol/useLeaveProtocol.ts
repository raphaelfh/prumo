import {useLocation} from 'react-router';

import {focusAfterRefusal} from '@/hooks/protocol/headerFocus';
import {useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {staysInSection} from '@/lib/projectSection';
import {removesExclusionInUse} from '@/lib/protocol/changes';
import {leaveDecision} from '@/lib/protocol/leaveDecision';
import {editsIn} from '@/lib/protocol/ledger';
import type {SaveOutcome} from '@/stores/leaveGuard';

interface LeaveProtocol {
  draft: StrategyDraft;
  /** The strategy was opened in this visit. */
  strategyOpened: boolean;
  /** A box of the strategy holds a text that cannot be saved yet. */
  halfTyped: boolean;
  /** The save dialog has to say something first: it is for the person to save there. */
  openSaveDialog: () => void;
}

/**
 * What leaving the protocol page asks. Another view of this page (a section, the board, Search, a version
 * dialog) keeps everything. Text in the start box is not guarded here: it outlives this page, so the guard
 * reads its store.
 */
export function useLeaveProtocol(
  doc: ProtocolDocumentApi,
  {draft, strategyOpened, halfTyped, openSaveDialog}: LeaveProtocol,
): void {
  const {pathname} = useLocation();
  const goToFirstError = useGoToFirstError(doc);
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const unsaved = {
    protocol: useProtocolFact(doc, isDirty),
    strategy: strategyOpened && draft.unsaved,
    strategySentOnLeave: draft.sentOnLeave,
    halfTyped,
  };
  const leavingTo = (to: string | null) =>
    leaveDecision(unsaved, to === null ? 'out' : staysInSection(to, pathname, 'protocol') ? 'inside' : 'elsewhere');

  const save = async (): Promise<SaveOutcome> => {
    draft.flush();
    if (!unsaved.protocol) return 'saved';
    if (removesExclusionInUse(doc.ledger.read, editsIn(doc.form.getValues(), doc.ledger))) return {goTo: openSaveDialog};
    const outcome = (await doc.validate()) ? await doc.save(doc.note) : 'invalid';
    if (outcome === 'saved') return 'saved';
    if (outcome === 'invalid' || outcome === 'clash') return {goTo: () => focusAfterRefusal(outcome, goToFirstError)};
    return 'failed';
  };

  // A half-typed box, a conflict and a strategy that could not be saved wait for the person, not for a button.
  const waitsForPerson = halfTyped || clashing || doc.saving || (unsaved.strategy && !draft.sentOnLeave);
  useLeaveGuard(leavingTo(null).asks, (to) => !leavingTo(to).asks, {
    confirmed: (to) => {
      if (leavingTo(to).dropsStrategy) draft.abandon();
    },
    save: waitsForPerson ? undefined : save,
  });
}
