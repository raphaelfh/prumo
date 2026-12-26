/**
 * The one dialog of the Word download: before it, when unsaved edits will not be in the file
 * (Cancel has the focus), and after it, when the file was not made (with Try again).
 */
import {useState} from 'react';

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
import {t} from '@/lib/copy';

interface WordDialogProps {
  /** The question about unsaved edits is asked. */
  asking: boolean;
  /** Why the file was not made, or null. */
  failure: string | null;
  onDownload: () => void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function WordDialog({asking, failure, onDownload, onClose, onCloseAutoFocus}: WordDialogProps) {
  const open = asking || failure !== null;
  // What it said stays while it fades out.
  const [shown, setShown] = useState(failure);
  if (open && shown !== failure) setShown(failure);
  const failed = shown !== null;

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('protocolExport', failed ? 'failedTitle' : 'unsavedTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{shown ?? t('protocolExport', 'unsavedBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common', failed ? 'close' : 'cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onDownload}>{t('protocolExport', failed ? 'retry' : 'unsavedGo')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
