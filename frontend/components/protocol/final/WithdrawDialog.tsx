/** Asks before the final mark is taken back. */
import {toast} from 'sonner';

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
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';

interface WithdrawDialogProps {
  doc: ProtocolDocumentApi;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function WithdrawDialog({doc, open, onClose, onCloseAutoFocus}: WithdrawDialogProps) {
  const {read} = doc.ledger;

  const withdraw = async () => {
    const outcome = await doc.mark({kind: 'withdrawn'}, {base: read.base_version, last: read.marks?.last ?? null});
    if (outcome === 'marked') toast.success(t('protocolFinal', 'withdrawn'));
    if (outcome === 'marked' || outcome === 'refused') onClose();
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('protocolFinal', 'withdrawTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('protocolFinal', 'withdrawBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction
            aria-disabled={doc.saving}
            onClick={(event) => {
              // It closes when the answer says so: a failure keeps it open.
              event.preventDefault();
              void withdraw();
            }}>
            {t('protocolFinal', 'withdrawConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
