/**
 * What stands between unsaved work and an exit: the question, and the browser's own one for a
 * closing or reloading tab. Mounted once, above every route, so a question is visible wherever it is
 * asked (the full-screen run pages have no AppShell).
 */
import React, {useEffect, useState, useSyncExternalStore} from 'react';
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
import {Button} from '@/components/ui/button';
import {confirmLeave, forgetExit, noteRefusal, saveAndLeave, useGuardedHistory} from '@/hooks/useLeaveGuard';
import {useShellLocation} from '@/hooks/useShellLocation';
import {anyUnsavedAnswer, anyUnsavedNote, watchRefusals, watchUnsavedAnswers} from '@/lib/screening/answerQueues';
import {noticeText} from '@/lib/screening/notices';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {forgetArrival, leaveCreation, useAnyStartText} from '@/stores/protocolStartText';
import {useAnyUnsavedStrategy} from '@/stores/strategyDrafts';
import {useAnyUnsavedTemplate} from '@/stores/templateSaves';
import {t} from '@/lib/copy';

/** What was refused meanwhile and what the waiting exit would lose, in words; null when there is neither. */
function lossText(edits: boolean, text: boolean, answers: boolean, note: boolean, strategy: boolean, form: boolean, refused: string[]): string | null {
  const losses = [...refused];
  if (edits && text) losses.push(t('layout', 'leaveLosesBoth'));
  else if (edits) losses.push(t('layout', 'leaveLosesEdits'));
  else if (text) losses.push(t('layout', 'leaveLosesText'));
  if (answers) losses.push(t('layout', 'leaveLosesAnswers'));
  if (note) losses.push(t('layout', 'leaveLosesNote'));
  if (strategy) losses.push(t('layout', 'leaveLosesStrategy'));
  // On the page of the form itself, its edits are said already.
  if (form && !edits) losses.push(t('layout', 'leaveLosesForm'));
  return losses.length > 0 ? losses.join(' ') : null;
}

export const LeaveGuardDialog: React.FC = () => {
  useGuardedHistory();
  const location = useLocation();
  const {pathname} = location;
  const {projectId, activeSection} = useShellLocation();
  const holdsEdits = useLeaveGuardStore((state) => state.pages.length > 0);
  const holdsText = useAnyStartText();
  const holdsAnswers = useSyncExternalStore(watchUnsavedAnswers, anyUnsavedAnswer);
  const holdsNote = useSyncExternalStore(watchUnsavedAnswers, anyUnsavedNote);
  const holdsStrategy = useAnyUnsavedStrategy();
  const holdsForm = useAnyUnsavedTemplate();
  const waiting = useLeaveGuardStore((state) => state.waiting);

  const loss =
    waiting &&
    lossText(
      waiting.pages.length > 0,
      waiting.endsSession && holdsText,
      waiting.endsSession && holdsAnswers,
      waiting.endsSession && holdsNote,
      waiting.endsSession && holdsStrategy,
      waiting.endsSession && holdsForm,
      waiting.refused,
    );
  // The last words stay while the dialog closes.
  const [words, setWords] = useState(loss);
  if (loss !== null && loss !== words) setWords(loss);
  // What only the session holds has nothing to save here. The buttons stay while the dialog closes too.
  const [saves, setSaves] = useState(false);
  const canSave = waiting ? waiting.canSave && waiting.pages.length > 0 : saves;
  if (canSave !== saves) setSaves(canSave);
  const saving = waiting?.saving ?? false;

  // The page the question was asked on is gone (start-box text, screening answers and strategies left unsaved have no page of their own to say so).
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

  useEffect(() => watchRefusals((refusal) => noteRefusal(noticeText(refusal))), []);

  // The answers it asked about were stored while the question was open: nothing is lost, so it runs.
  // What goes with its account takes the question along (`AuthContext`), and never comes here.
  const moot = waiting !== null && loss === null;
  useEffect(() => {
    if (moot) confirmLeave();
  }, [moot]);

  const armed = holdsEdits || holdsText || holdsAnswers || holdsNote || holdsStrategy || holdsForm;
  useEffect(() => {
    if (!armed) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      // What saves itself is sent as the tab closes.
      const waits = useLeaveGuardStore.getState().pages.some((page) => !page.savesItself());
      if (waits || holdsText || holdsAnswers || holdsNote || holdsStrategy || holdsForm) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [armed, holdsText, holdsAnswers, holdsNote, holdsStrategy, holdsForm]);

  return (
    <AlertDialog open={loss !== null && !waiting?.quiet} onOpenChange={(next) => !next && forgetExit()}>
      <AlertDialogContent
        // Three answers do not fit the width of two.
        size={canSave ? 'md' : 'sm'}
        onCloseAutoFocus={(event) => {
          // No trigger owns this dialog: a save that was refused takes the person to the reason,
          // and any other end gives focus back to whoever asked.
          const {asker, goTo} = useLeaveGuardStore.getState();
          if (goTo) {
            event.preventDefault();
            goTo();
          } else if (asker?.isConnected) {
            event.preventDefault();
            asker.focus();
          }
          // Not kept: the store must not hold a page element once focus is back.
          useLeaveGuardStore.setState({asker: null, goTo: null});
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('layout', 'leaveTitle')}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogBody>
          <AlertDialogDescription>{words}</AlertDialogDescription>
        </AlertDialogBody>
        <AlertDialogFooter>
          {canSave ? (
            <>
              <Button
                variant="ghost"
                className="text-muted-foreground hover:text-destructive sm:mr-auto"
                disabled={saving}
                onClick={confirmLeave}
              >
                {t('layout', 'leaveConfirm')}
              </Button>
              <AlertDialogCancel>{t('layout', 'leaveStay')}</AlertDialogCancel>
              {/* Not an AlertDialogAction: the question stays until the save has its answer. */}
              <Button disabled={saving} onClick={() => void saveAndLeave()}>
                {saving ? t('layout', 'leaveSaving') : t('layout', 'leaveSave')}
              </Button>
            </>
          ) : (
            <>
              <AlertDialogCancel>{t('layout', 'leaveStay')}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={confirmLeave}>
                {t('layout', 'leaveConfirm')}
              </AlertDialogAction>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
