/** What the final mark adds to the header: the label, Mark as final, Withdraw and their dialogs. */
import {Flag, Undo2} from 'lucide-react';
import {useRef, useState, type ReactNode} from 'react';

import {MarkFinalDialog} from '@/components/protocol/final/MarkFinalDialog';
import {WithdrawDialog} from '@/components/protocol/final/WithdrawDialog';
import {FOLD, LabelledButton, type Fold, type Foldable, type HeaderAction} from '@/components/protocol/headerAction';
import {CLASH_FIRST_BUTTON_ID, focusMarkControl, MARK_BUTTON_ID, MORE_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import type {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isStarting, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import type {ProtocolFieldKey, ProtocolRead} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

const FINAL_LABEL_ID = 'protocol-final-label';

/** "Final · v14 · Dec 24, 2026", or the newest amendment, and how much changed since. */
function labelOf(final: NonNullable<NonNullable<ProtocolRead['marks']>['final']>): string {
  const marked =
    final.amendment === null
      ? fillCopy(t('protocolFinal', 'label'), {n: final.version, date: formatLocalDate(final.date)})
      : fillCopy(t('protocolFinal', 'amended'), {a: final.amendment, n: final.version});
  const count = final.changed.length;
  if (count === 0) return marked;
  const since = count === 1 ? t('protocolFinal', 'changedOne') : fillCopy(t('protocolFinal', 'changedMany'), {n: count});
  return `${marked} · ${since}`;
}

interface Options {
  goTo: ReturnType<typeof useGoToField>;
  /** The page holds unsaved edits. */
  unsaved: boolean;
}

export function useFinalActions(doc: ProtocolDocumentApi, {goTo, unsaved}: Options): {
  foldable: Foldable[];
  menu: HeaderAction[];
  dialogs: ReactNode;
  /** Where Connect, Versions and Save get their words, given what this adds beside them. */
  fold: Fold;
} {
  const {marks, can_edit: canEdit, is_empty: empty} = doc.ledger.read;
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  const [open, setOpen] = useState<'mark' | 'withdraw' | null>(null);
  // The field asked for in the dialog: the focus moves there once the dialog has closed.
  const goingTo = useRef<ProtocolFieldKey | null>(null);
  const off = doc.saving || clashing;
  const markable = Boolean(marks && !marks.final && canEdit && !empty);
  const withdrawable = Boolean(canEdit && marks?.can_withdraw);
  // A newer read can take away what an open dialog asks about: it closes, and cannot come back by itself.
  if ((open === 'mark' && !markable) || (open === 'withdraw' && !withdrawable)) setOpen(null);

  const foldable: Foldable[] = [];
  const menu: HeaderAction[] = [];
  let fold: Fold = FOLD.alone;
  // The previous API sends no marks: nothing is announced. Nothing on the start box either.
  if (marks && !starting) {
    if (marks.final) {
      const label = labelOf(marks.final);
      // Who cannot edit has no Connect, Record or Save: everything fits much sooner.
      fold = canEdit ? FOLD.besideFinal : FOLD.besideMark;
      foldable.push({
        action: {id: 'final', label, icon: Flag, onSelect: () => {}},
        buttonId: FINAL_LABEL_ID,
        inert: true,
        button: (
          // One line, from 940px of bar: under that the longest label does not fit, and it is in the menu.
          <span
            key={FINAL_LABEL_ID}
            id={FINAL_LABEL_ID}
            className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[58.75rem]/headerbar:inline">
            {label}
          </span>
        ),
      });
    } else if (markable) {
      const action: HeaderAction = {
        id: 'mark',
        label: t('protocolFinal', 'markButton'),
        icon: Flag,
        onSelect: () => setOpen('mark'),
        disabled: off,
      };
      fold = FOLD.besideMark;
      foldable.push({
        action,
        buttonId: MARK_BUTTON_ID,
        button: <LabelledButton key={MARK_BUTTON_ID} id={MARK_BUTTON_ID} action={action} fold={FOLD.mark} variant="outline" />,
      });
    }
    if (withdrawable) {
      menu.push({
        id: 'withdraw',
        label: t('protocolFinal', 'withdrawButton'),
        icon: Undo2,
        onSelect: () => setOpen('withdraw'),
        disabled: off,
      });
    }
  }

  const close = () => setOpen(null);
  const dialogs = (
    <>
      <MarkFinalDialog
        doc={doc}
        open={open === 'mark'}
        onClose={close}
        unsaved={unsaved}
        onGoToField={(key) => {
          goingTo.current = key;
          close();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const key = goingTo.current;
          goingTo.current = null;
          // A refusal can leave a clash, which turns Mark off: the choice it asks for takes the focus, as after Save.
          const clash = document.getElementById(CLASH_FIRST_BUTTON_ID);
          if (key) goTo(key);
          else if (clash) clash.focus();
          else focusMarkControl();
        }}
      />
      <WithdrawDialog
        doc={doc}
        open={open === 'withdraw'}
        onClose={close}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Opened from More actions, which stays.
          document.getElementById(MORE_BUTTON_ID)?.focus();
        }}
      />
    </>
  );

  return {foldable, menu, dialogs, fold};
}
