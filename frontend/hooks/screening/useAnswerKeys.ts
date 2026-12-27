/**
 * The keys of a title/abstract record, and the one way to give an answer, by key or button:
 * `give` refuses what `useAnswerGuard` refuses, so nobody answers a record they have not read.
 *
 * All keys but `?` wait while a panel view other than Criteria, a menu or a dialog is open. The
 * buttons still work then, and `waits` is the sentence that says why the keys do not.
 */
import {useSyncExternalStore} from 'react';

import type {Answer} from '@/components/screening/title/AnswerMark';
import {useAnswerGuard} from '@/hooks/useAnswerGuard';
import {isDialogOpen, useKeyboardShortcuts, type Binding} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {useSingleKeys} from '@/lib/singleKeys';

export interface AnswerKeysOptions {
  /** What is answered: it changes each time a record opens, and is null until its text is on screen. */
  subject: unknown;
  /** The name of the open panel view that makes the keys wait; null for none, and for Criteria. */
  openView: string | null;
  /** The answers this record takes; left out, all three. */
  offered?: readonly Answer[];
  /** Look again: the answer that stands. Enter gives it once more. */
  keep?: Answer;
  onAnswer: (answer: Answer) => void;
  /** An answer is not saved: Enter tries again. */
  onRetry?: () => void;
  onUndo?: () => void;
  onNext?: () => void;
  onPrevious?: () => void;
  onLookAgain?: () => void;
  onBack: () => void;
  onKeys: () => void;
}

const ANSWER_KEYS = [
  ['e', 'exclude'],
  ['m', 'maybe'],
  ['i', 'include'],
] as const;

/** Menus and dialogs are portals: each comes and goes as a child of the body. */
function watchOverlays(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {childList: true});
  return () => observer.disconnect();
}

export function useAnswerKeys(options: AnswerKeysOptions): {give: (answer: Answer) => void; waits: string | null} {
  const {subject, openView, offered, keep, onAnswer, onRetry} = options;
  const allow = useAnswerGuard(subject, {sameKeyMs: 0, burstMs: 250});
  const overlay = useSyncExternalStore(watchOverlays, () => isDialogOpen());
  const singleKeys = useSingleKeys();

  const give = (answer: Answer) => {
    if ((offered && !offered.includes(answer)) || !allow(answer)) return;
    onAnswer(answer);
  };

  const bare = (key: string, handler: (() => void) | undefined): Binding[] =>
    handler ? [{type: 'chord', key, ignoreRepeat: true, handler}] : [];
  const enter = onRetry ?? (keep && (() => give(keep)));
  useKeyboardShortcuts({
    enabled: openView === null,
    bindings: [
      ...ANSWER_KEYS.flatMap(([key, answer]) => bare(key, () => give(answer))),
      ...bare('u', options.onUndo),
      ...bare('j', options.onNext),
      ...bare('k', options.onPrevious),
      ...bare('b', options.onLookAgain),
      ...bare('Escape', options.onBack),
      ...bare('Enter', enter).map((binding) => ({...binding, yieldToControls: true})),
    ],
  });
  useKeyboardShortcuts({
    enabled: true,
    bindings: [{type: 'chord', key: '?', shift: true, ignoreRepeat: true, handler: options.onKeys}],
  });

  let waits: string | null = null;
  if (singleKeys && openView !== null) waits = t('screeningRead', 'keysWait').replace('{{view}}', () => openView);
  else if (singleKeys && overlay) waits = t('screeningRead', 'keysWaitOverlay');
  return {give, waits};
}
