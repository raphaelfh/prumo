/** The one confirm dialog of the run screen; what it asks comes from `lib/runs/runQuestions`. */
import { useRef, useState } from 'react';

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
import { Button } from '@/components/ui/button';
import { t } from '@/lib/copy';
import { cn } from '@/lib/utils';
import type { RunQuestion } from '@/lib/runs/runQuestions';

export function RunQuestionDialog({ question, onClose }: { question: RunQuestion | null; onClose: () => void }) {
  // The closing animation still shows the question that was asked.
  const [shown, setShown] = useState(question);
  if (question && question !== shown) setShown(question);
  const others = shown?.others ?? [];
  const showing = useRef<(() => void | Promise<void>) | null>(null);
  // While it closes the buttons are still there: a second click answers nothing.
  const answer = (act?: () => void | Promise<void>) => {
    if (question !== null) void act?.();
  };
  return (
    <AlertDialog open={question !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          const show = showing.current;
          if (!show) return;
          showing.current = null;
          event.preventDefault();
          void show();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">{shown?.lines.map((line) => (typeof line === 'string' ? <p key={line}>{line}</p> : (
              <div key={line.text}>
                <p>{line.text}</p>
                <ul className="list-disc pl-5 text-foreground">{line.names.map((name, i) => <li key={`${i} ${name}`}>{name}</li>)}</ul>
              </div>
            )))}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* Three ways on or more do not fit one row in plain words. */}
        <AlertDialogFooter className={cn(others.length > 0 && 'sm:flex-col-reverse sm:space-x-0 gap-2')}>
          <AlertDialogCancel>{shown?.cancelLabel ?? (others.length > 0 ? t('runs', 'goBack') : t('common', 'cancel'))}</AlertDialogCancel>
          {[...others].reverse().map((other) => (
            <Button key={other.label} variant="outline" size="sm" onClick={() => answer(other.shows ? () => { showing.current = other.onSelect; onClose(); } : other.onSelect)}>
              {other.label}
            </Button>
          ))}
          <AlertDialogAction
            variant={shown?.destructive ? 'destructive' : 'default'}
            onClick={() => answer(shown?.onConfirm)}
          >
            {shown?.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
