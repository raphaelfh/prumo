/**
 * The one rule for typed text in a dialog: Escape, the browser's Back and a click outside ask before they
 * close a dialog that holds some. The corner button and Cancel say what they do, and do not ask.
 */
import {useCallback, useEffect, useRef, useState, type FocusEvent} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {t} from '@/lib/copy';
import {noteDialog} from '@/stores/leaveGuard';

type Field = HTMLInputElement | HTMLTextAreaElement;

const TEXT_TYPES = ['text', 'email', 'url', 'tel', 'number', 'password'];

/** What filters a list on screen is no text of its own: a search box, a command palette. */
const isTextField = (target: EventTarget): target is Field =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && TEXT_TYPES.includes(target.type) && target.getAttribute('role') !== 'combobox');

/** `keepsText`: the dialog has the text again when it is opened next, or asks by itself. */
export function useTypedText(keepsText: boolean) {
  // Each field the person was in, with what stood there before.
  const before = useRef(new Map<Field, string>());
  const [asking, setAsking] = useState(false);
  const holdsText = useCallback(
    () => [...before.current].some(([field, was]) => field.isConnected && field.value !== was && field.value.trim() !== ''),
    [],
  );
  // Also where the text is kept: what outlives the dialog need not outlive the session.
  useEffect(() => noteDialog(holdsText), [holdsText]);

  return {
    asking,
    setAsking,
    noteField: ({target}: FocusEvent) => {
      if (isTextField(target) && !before.current.has(target)) before.current.set(target, target.value);
    },
    /** For the events that close a dialog by the way. */
    askFirst: (event: Event) => {
      if (keepsText || event.defaultPrevented || !holdsText()) return;
      event.preventDefault();
      setAsking(true);
    },
  };
}

export function TypedTextQuestion({open, onOpenChange, onClose}: {open: boolean; onOpenChange: (open: boolean) => void; onClose: () => void}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('common', 'typedTitle')}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogBody>
          <AlertDialogDescription>{t('common', 'typedBody')}</AlertDialogDescription>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('layout', 'leaveStay')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onClose}>
            {t('common', 'typedClose')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
