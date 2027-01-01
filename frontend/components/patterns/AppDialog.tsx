/**
 * AppDialog - Dialog with configurable size and footer.
 * On close the focus returns to what opened it, unless `onCloseAutoFocus` is given.
 *
 * Usage:
 * <AppDialog
 *   open={open}
 *   onOpenChange={setOpen}
 *   title="Confirm deletion"
 *   description="This action cannot be undone"
 *   size="sm"
 *   onConfirm={handleDelete}
 *   confirmLabel="Delete"
 *   confirmVariant="destructive"
 * >
 *   <p>Modal content...</p>
 * </AppDialog>
 */

import React from 'react';
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogError,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {Button, type ButtonProps} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {useFocusReturn} from '@/hooks/useFocusReturn';

interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  onConfirm?: () => void | Promise<void>;
  onCancel?: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: ButtonProps['variant'];
  confirmDisabled?: boolean;
  /** The id of the text that says why the confirm button is disabled. */
  confirmDescribedBy?: string;
  /** Kept in view beside the buttons, such as the text `confirmDescribedBy` names. */
  footerNote?: React.ReactNode;
  /** What went wrong: outside the part that scrolls, beside the buttons, and announced. */
  error?: React.ReactNode;
  isLoading?: boolean;
  showFooter?: boolean;
}

export function AppDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  title,
  description,
  children,
  size = 'md',
  onConfirm,
  onCancel,
                              confirmLabel = t('common', 'confirm'),
                              cancelLabel = t('common', 'cancel'),
  confirmVariant = 'default',
  confirmDisabled = false,
  confirmDescribedBy,
  footerNote,
  error,
  isLoading = false,
  showFooter = true,
}: AppDialogProps) {
  const giveFocusBack = useFocusReturn(open);

  const handleCancel = () => {
    if (onCancel) {
      onCancel();
    } else {
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size={size}
        onCloseAutoFocus={onCloseAutoFocus ?? giveFocusBack}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
        {error && <DialogError>{error}</DialogError>}
        {showFooter && (
          <DialogFooter>
            {footerNote && <div className="min-w-0 sm:mr-auto sm:self-center">{footerNote}</div>}
            <Button variant="outline" size="sm" onClick={handleCancel} disabled={isLoading}>
              {cancelLabel}
            </Button>
            {onConfirm && (
              <Button
                variant={confirmVariant}
                size="sm"
                onClick={onConfirm}
                disabled={isLoading || confirmDisabled}
                aria-describedby={confirmDescribedBy}
              >
                {confirmLabel}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

