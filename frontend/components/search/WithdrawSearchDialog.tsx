/** Withdrawing cannot be undone: it asks first, with the focus on Cancel. */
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
import {useWithdrawSearch} from '@/hooks/search/useChangeSearch';
import {t} from '@/lib/copy';
import {changeErrorMessage} from '@/lib/search/searchErrors';

interface WithdrawSearchDialogProps {
  projectId: string;
  searchId: string;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

export function WithdrawSearchDialog({projectId, searchId, open, onClose, onCloseAutoFocus}: WithdrawSearchDialogProps) {
  const withdraw = useWithdrawSearch(projectId);
  return (
    // While the request runs the dialog stays, so a refusal is not lost.
    <AlertDialog open={open} onOpenChange={(next) => !next && !withdraw.isPending && onClose()}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('search', 'withdrawTitle')}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogBody className="space-y-2">
          <AlertDialogDescription>{t('search', 'withdrawBody')}</AlertDialogDescription>
          {withdraw.error && (
            <p role="alert" className="break-words text-[13px] text-destructive">
              {changeErrorMessage(withdraw.error)}
            </p>
          )}
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={withdraw.isPending}>{t('common', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={withdraw.isPending}
            onClick={(event) => {
              // Closes once the server has answered.
              event.preventDefault();
              withdraw.mutate(searchId, {onSuccess: onClose});
            }}
          >
            {t('search', 'withdraw')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
