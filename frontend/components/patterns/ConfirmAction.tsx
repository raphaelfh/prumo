/**
 * Asks before something that the person cannot take back. A button asks by itself (`trigger`); what
 * is not one button, such as the ways out of a dialog, opens the question with `open`.
 */
import type {ReactElement} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import type {ButtonProps} from '@/components/ui/button';
import {useFocusReturn} from '@/hooks/useFocusReturn';
import {t} from '@/lib/copy';

interface ConfirmActionProps {
  /** One button. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  about: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Left out: what it does takes something away. */
  confirmVariant?: ButtonProps['variant'];
  onConfirm: () => void;
}

export function ConfirmAction({
  trigger,
  open,
  onOpenChange,
  title,
  about,
  confirmLabel,
  cancelLabel = t('common', 'cancel'),
  confirmVariant = 'destructive',
  onConfirm,
}: ConfirmActionProps) {
  const giveFocusBack = useFocusReturn(open === true);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      {/* The primitive gives the focus back to its trigger; without one it would go nowhere. */}
      <AlertDialogContent onCloseAutoFocus={trigger ? undefined : giveFocusBack}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{about}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction variant={confirmVariant} onClick={onConfirm}>
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
