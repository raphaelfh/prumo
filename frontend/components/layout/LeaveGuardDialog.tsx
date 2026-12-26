/**
 * What stands between unsaved work and an exit: the question, and the browser's own one for a
 * closing or reloading tab. Mounted once, above every route, so a question is visible wherever it is
 * asked (the full-screen run pages have no AppShell).
 */
import React, {useEffect, useState} from 'react';
import {useLocation} from 'react-router';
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
import {confirmLeave, forgetExit} from '@/hooks/useLeaveGuard';
import {useShellLocation} from '@/hooks/useShellLocation';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {forgetArrival, leaveCreation, useAnyStartText} from '@/stores/protocolStartText';
import {t} from '@/lib/copy';

/** What the waiting exit would lose, in words; null when it would lose nothing. */
function lossText(edits: boolean, text: boolean): string | null {
  if (edits && text) return t('layout', 'leaveLosesBoth');
  if (edits) return t('layout', 'leaveLosesEdits');
  return text ? t('layout', 'leaveLosesText') : null;
}

export const LeaveGuardDialog: React.FC = () => {
  const location = useLocation();
  const {pathname} = location;
  const {projectId, activeSection} = useShellLocation();
  const holdsEdits = useLeaveGuardStore((state) => state.page !== null);
  const holdsText = useAnyStartText();
  const waiting = useLeaveGuardStore((state) => state.waiting);

  const loss = waiting && lossText(waiting.page !== null, waiting.endsSession && holdsText);
  // The last words stay while the dialog closes.
  const [words, setWords] = useState(loss);
  if (loss !== null && loss !== words) setWords(loss);

  // The page the question was asked on is gone (start-box text has no page of its own to say so).
  useEffect(() => forgetExit, [pathname, activeSection]);
  // A project still being created stops being where the person is headed. Another writing of the
  // same section is not leaving it.
  useEffect(() => leaveCreation(), [pathname, activeSection]);

  // What the Protocol page was asked to do on arrival lasts while its project's protocol is on screen.
  useEffect(() => {
    if (projectId !== null && activeSection === 'protocol') forgetArrival(projectId);
    else forgetArrival();
  }, [location, projectId, activeSection]);
  // Back while a page's code still loads puts the same address back: nothing above sees it.
  useEffect(() => {
    const forget = () => {
      forgetArrival();
      leaveCreation();
    };
    window.addEventListener('popstate', forget);
    return () => window.removeEventListener('popstate', forget);
  }, []);

  // The text went with its account while the question was open: there is nothing left to ask.
  const moot = waiting !== null && loss === null;
  useEffect(() => {
    if (moot) forgetExit();
  }, [moot]);

  const armed = holdsEdits || holdsText;
  useEffect(() => {
    if (!armed) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [armed]);

  return (
    <AlertDialog open={loss !== null} onOpenChange={(next) => !next && forgetExit()}>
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
          <AlertDialogDescription>{words}</AlertDialogDescription>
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
