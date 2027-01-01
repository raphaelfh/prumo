/** The one confirm dialog of the run screen; what it asks comes from `lib/runs/runQuestions`. */
import { useState } from 'react';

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
import { t } from '@/lib/copy';
import type { RunQuestion } from '@/lib/runs/runQuestions';

export function RunQuestionDialog({ question, onClose }: { question: RunQuestion | null; onClose: () => void }) {
  // The closing animation still shows the question that was asked.
  const [shown, setShown] = useState(question);
  if (question && question !== shown) setShown(question);
  return (
    <AlertDialog open={question !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">{shown?.lines.map((line) => <p key={line}>{line}</p>)}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant={shown?.destructive ? 'destructive' : 'default'}
            onClick={() => void shown?.onConfirm()}
          >
            {shown?.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
