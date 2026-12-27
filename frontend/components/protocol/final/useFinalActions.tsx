/** What the final mark adds to the header: the label, Mark as final or Record amendment, Withdraw and their dialogs. */
import {FilePenLine, Flag, Undo2} from 'lucide-react';
import {useRef, useState, type ReactNode} from 'react';

import {AmendDialog} from '@/components/protocol/final/AmendDialog';
import {MarkFinalDialog} from '@/components/protocol/final/MarkFinalDialog';
import {WithdrawDialog} from '@/components/protocol/final/WithdrawDialog';
import {DRAWN, FOLD, LabelledButton, type Fold, type Foldable, type HeaderAction} from '@/components/protocol/headerAction';
import {CLASH_FIRST_BUTTON_ID, focusMarkControl, focusMoreControl, MARK_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import type {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {openClashKeys, useProtocolFact, useStarting} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {isShown} from '@/lib/isShown';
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
  /** A new object each time another part of the page asks for *Record amendment*, with what gets the focus back. */
  amendAsked: {opener: HTMLElement} | null;
}

export function useFinalActions(doc: ProtocolDocumentApi, {goTo, unsaved, amendAsked}: Options): {
  foldable: Foldable[];
  menu: HeaderAction[];
  dialogs: ReactNode;
  /** Where Connect and Versions get their words, given what this adds beside them. */
  fold: Fold;
  /** Where Export gets its word. */
  exportFold: Fold;
} {
  const {marks, can_edit: canEdit, is_empty: empty} = doc.ledger.read;
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useStarting(doc);
  const [open, setOpen] = useState<'mark' | 'amend' | 'withdraw' | null>(null);
  // The field asked for in the dialog: the focus moves there once the dialog has closed.
  const goingTo = useRef<ProtocolFieldKey | null>(null);
  // The amendment's reason and the last mark on screen as it was typed. It outlives its dialog only
  // when a field to choose takes that away, or it is closed while being recorded and that fails.
  const [draft, setDraft] = useState<{reason: string; last: number | null} | null>(null);
  const off = doc.saving || clashing;
  const markable = Boolean(marks && !marks.final && canEdit && !empty);
  const amendable = Boolean(canEdit && marks?.final && marks.final.changed.length > 0);
  const withdrawable = Boolean(canEdit && marks?.can_withdraw);
  const [answered, setAnswered] = useState(amendAsked);
  /** What opened the amend dialog outside the bar. */
  const [amendOpener, setAmendOpener] = useState<HTMLElement | null>(null);
  if (answered !== amendAsked) {
    setAnswered(amendAsked);
    if (amendable && !off) {
      setOpen('amend');
      setAmendOpener(amendAsked?.opener ?? null);
    }
  }
  // A newer read can take away what an open dialog asks about: it closes, and cannot come back by itself.
  const gone = (open === 'mark' && !markable) || (open === 'amend' && !amendable) || (open === 'withdraw' && !withdrawable);
  // A field waiting for a choice is answered on the page: nothing is amended until then.
  const toChoose = open === 'amend' && clashing && !doc.saving;
  if (gone || toChoose) setOpen(null);
  // After another mark, or with nothing left to amend, it would be the reason of other changes.
  if (draft && (!amendable || (open !== 'amend' && draft.last !== (marks?.last ?? null)))) setDraft(null);

  const foldable: Foldable[] = [];
  const menu: HeaderAction[] = [];
  let fold: Fold = FOLD.alone;
  let exportFold: Fold = FOLD.besideMark;
  // The previous API sends no marks: nothing is announced. On the start box only a final protocol,
  // one whose text was emptied, has anything to say.
  if (marks && (marks.final || !starting)) {
    if (marks.final) {
      const label = labelOf(marks.final);
      // Who cannot edit has no Connect, Record or Save: everything fits much sooner.
      fold = canEdit ? FOLD.besideFinal : FOLD.besideMark;
      exportFold = fold;
      foldable.push({
        action: {id: 'final', label, icon: Flag, onSelect: () => {}},
        buttonId: FINAL_LABEL_ID,
        inert: true,
        from: 61.75,
        button: (
          // One line, from 988px of bar: under that the longest label does not fit, and it is in the menu.
          <span
            key={FINAL_LABEL_ID}
            id={FINAL_LABEL_ID}
            className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[61.75rem]/headerbar:inline">
            {label}
          </span>
        ),
      });
      if (amendable) {
        const action: HeaderAction = {
          id: 'amend',
          label: t('protocolFinal', 'amendButton'),
          icon: FilePenLine,
          onSelect: () => {
            setAmendOpener(null);
            setOpen('amend');
          },
          disabled: off,
        };
        // It stands where Mark as final stood, under the same id: the focus returns to either alike.
        foldable.push({
          action,
          buttonId: MARK_BUTTON_ID,
          from: 30.75,
          button: <LabelledButton key={MARK_BUTTON_ID} id={MARK_BUTTON_ID} action={action} fold={FOLD.record} drawn={DRAWN.mark} variant="outline" />,
        });
      }
    } else if (markable) {
      const action: HeaderAction = {
        id: 'mark',
        label: t('protocolFinal', 'markButton'),
        icon: Flag,
        onSelect: () => setOpen('mark'),
        disabled: off,
      };
      fold = FOLD.besideMark;
      exportFold = FOLD.mark;
      foldable.push({
        action,
        buttonId: MARK_BUTTON_ID,
        from: 30.75,
        button: <LabelledButton key={MARK_BUTTON_ID} id={MARK_BUTTON_ID} action={action} fold={FOLD.mark} drawn={DRAWN.mark} variant="outline" />,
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
  /** Cancel, Escape, X or recorded. */
  const closeAmend = () => {
    // On its way, the reason waits for the answer: once recorded there is nothing left to amend.
    if (!doc.saving) setDraft(null);
    close();
  };
  /** After the mark or the amend dialog: what opened it, or the button of the bar, may be gone, or off. */
  const focusAfterDialog = (opener: HTMLElement | null = null) => {
    // A refusal can leave a clash, which turns the button off: the choice it asks for takes the focus, as after Save.
    const clash = document.getElementById(CLASH_FIRST_BUTTON_ID);
    if (clash) clash.focus();
    else if (opener?.isConnected && isShown(opener)) opener.focus();
    else focusMarkControl();
  };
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
          if (key) goTo(key);
          else focusAfterDialog();
        }}
      />
      <AmendDialog
        doc={doc}
        open={open === 'amend'}
        onClose={closeAmend}
        unsaved={unsaved}
        reason={draft?.reason ?? ''}
        onReasonChange={(reason) => setDraft({reason, last: marks?.last ?? null})}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusAfterDialog(amendOpener);
        }}
      />
      <WithdrawDialog
        doc={doc}
        open={open === 'withdraw'}
        onClose={close}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Opened from More actions, which a withdrawal can leave with nothing and so not drawn.
          focusMoreControl();
        }}
      />
    </>
  );

  return {foldable, menu, dialogs, fold, exportFold};
}
