/**
 * The question asked before unsaved edits are lost. Mounted once in AppShell;
 * open while an exit waits in the leave guard store.
 */
import React from 'react';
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
import {confirmLeave, keepEditing} from '@/hooks/useLeaveGuard';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {t} from '@/lib/copy';

export const LeaveGuardDialog: React.FC = () => {
  const open = useLeaveGuardStore((state) => state.pending !== null);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && keepEditing()}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // No trigger owns this dialog: give focus back to whoever asked.
          const {asker} = useLeaveGuardStore.getState();
          if (asker?.isConnected) {
            event.preventDefault();
            asker.focus();
          }
          // Not kept: the store must not hold a page element once focus is back.
          useLeaveGuardStore.setState({asker: null});
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('layout', 'leaveTitle')}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogBody>
          <AlertDialogDescription>{t('layout', 'leaveBody')}</AlertDialogDescription>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('layout', 'leaveStay')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={confirmLeave}>
            {t('layout', 'leaveConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
