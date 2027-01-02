/**
 * The one rule for typed text in a dialog or a sheet: Escape, the browser's Back and a click outside ask before they
 * close a dialog that holds some. The corner button and Cancel say what they do, and do not ask.
 */
import {useCallback, useEffect, useRef, useState, type ComponentPropsWithoutRef} from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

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

type ContentProps = ComponentPropsWithoutRef<typeof DialogPrimitive.Content>;
type Field = HTMLInputElement | HTMLTextAreaElement;

const TEXT_TYPES = ['text', 'email', 'url', 'tel', 'number', 'password'];

/** What filters a list on screen is no text of its own: a search box, a command palette. */
const isTextField = (target: EventTarget): target is Field =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && TEXT_TYPES.includes(target.type) && target.getAttribute('role') !== 'combobox');

interface Handlers {
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onInteractOutside?: ContentProps['onInteractOutside'];
  onFocusCapture?: ContentProps['onFocusCapture'];
}

/**
 * For the content of a dialog or a sheet: spread `handlers` on it, after its own, and put
 * `<TypedTextQuestion {...question} />` inside. `keepsText`: it has the text again when it is opened next, saves
 * it as the person goes, or asks by itself.
 */
export function useTypedText(keepsText: boolean, {onEscapeKeyDown, onInteractOutside, onFocusCapture}: Handlers) {
  // Each field the person was in, with what stood there before.
  const before = useRef(new Map<Field, string>());
  const [asking, setAsking] = useState(false);
  const holdsText = useCallback(
    () => [...before.current].some(([field, was]) => field.isConnected && field.value !== was && field.value.trim() !== ''),
    [],
  );
  // Also where the text is kept: what outlives the dialog need not outlive the session.
  useEffect(() => noteDialog(holdsText), [holdsText]);

  /** For the events that close a dialog by the way. */
  const askFirst = (event: Event) => {
    if (keepsText || event.defaultPrevented || !holdsText()) return;
    event.preventDefault();
    setAsking(true);
  };

  const handlers: Handlers = {
    onEscapeKeyDown: (event) => {
      onEscapeKeyDown?.(event);
      askFirst(event);
    },
    onInteractOutside: (event) => {
      onInteractOutside?.(event);
      askFirst(event);
    },
    onFocusCapture: (event) => {
      onFocusCapture?.(event);
      const {target} = event;
      if (isTextField(target) && !before.current.has(target)) before.current.set(target, target.value);
    },
  };
  return {handlers, question: {open: asking, onOpenChange: setAsking}};
}

export function TypedTextQuestion({open, onOpenChange}: {open: boolean; onOpenChange: (open: boolean) => void}) {
  const close = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DialogPrimitive.Close ref={close} hidden />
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
            <AlertDialogAction variant="destructive" onClick={() => close.current?.click()}>
              {t('common', 'typedClose')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
