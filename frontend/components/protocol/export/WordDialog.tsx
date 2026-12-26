/**
 * The one dialog of the Word download: before it, when unsaved edits will not be in the file
 * (Cancel has the focus), and after it, when the file was not made (with Try again). Try again over
 * edits typed meanwhile turns the failure into the question, in the same dialog.
 *
 * The failure can arrive long after the press, while the person types or has another dialog open.
 * So the dialog itself takes the focus, not a button a key meant for the text would press, and on
 * close the focus goes back to where it was. The question goes back to Export.
 */
import {type MouseEvent, useEffect, useRef, useState} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {EXPORT_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import {t} from '@/lib/copy';
import {isShown} from '@/lib/isShown';

/** Back to `before` while it can take the focus; else into the dialog still open, never behind it; else Export. */
function returnFocus(before: HTMLElement | null): void {
  // `focus()` does nothing on a control that is off.
  if (before && before !== document.body && before.isConnected && isShown(before) && !before.matches(':disabled')) {
    before.focus();
    return;
  }
  const beneath = [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')].at(-1);
  (beneath ?? document.getElementById(EXPORT_BUTTON_ID))?.focus();
}

interface WordDialogProps {
  /** The question about unsaved edits is asked. */
  asking: boolean;
  /** Why the file was not made, or null. */
  failure: string | null;
  /** `preventDefault` keeps the dialog open. */
  onDownload: (event: MouseEvent) => void;
  onClose: () => void;
}

export function WordDialog({asking, failure, onDownload, onClose}: WordDialogProps) {
  const open = asking || failure !== null;
  // What it said stays while it fades out.
  const [shown, setShown] = useState(failure);
  if (open && shown !== failure) setShown(failure);
  const failed = shown !== null;
  /** What held the focus when the failure arrived. */
  const before = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // A failure that lands while the last dialog still fades reopens the same content, with no
  // `onOpenAutoFocus`: it takes the focus here, and the place remembered first stays. A dialog that
  // is only now mounting has no content yet. The question asked in a dialog already there (after Try
  // again) has no `onOpenAutoFocus` either: Cancel takes the focus here.
  useEffect(() => {
    if (failure !== null) content.current?.focus();
    else if (asking) cancel.current?.focus();
  }, [failure, asking]);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent
        ref={content}
        onOpenAutoFocus={(event) => {
          before.current = null;
          // The question keeps the focus on Cancel.
          if (failure === null) return;
          event.preventDefault();
          before.current = document.activeElement as HTMLElement | null;
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus(before.current);
        }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('protocolExport', failed ? 'failedTitle' : 'unsavedTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{shown ?? t('protocolExport', 'unsavedBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel}>{t('common', failed ? 'close' : 'cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onDownload}>{t('protocolExport', failed ? 'retry' : 'unsavedGo')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
