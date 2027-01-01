/**
 * The keys of a record, and the one way to give an answer, by key or button: `give` refuses what
 * `useAnswerGuard` refuses, so nobody answers a record they have not read.
 *
 * At full text (`reasons` given) Exclude asks for its main reason first: only `pick`, by digit or
 * button, answers it. While it is asked, every other key but Esc and `?` does nothing. A new
 * record, a refusal, another panel view or an Exclude that is offered no more closes the question.
 *
 * All keys but `?`, `W` and `L` wait while a panel view other than Criteria, a menu or a dialog is open. The
 * buttons still work then, and `waits` is the sentence that says why the keys do not; on a touch screen nobody is told.
 */
import {useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject} from 'react';

import type {Answer} from '@/components/screening/title/AnswerMark';
import {useIsCoarsePointer} from '@/hooks/use-mobile';
import {useAnswerGuard} from '@/hooks/useAnswerGuard';
import {useHeldWhile} from '@/hooks/useHeldWhile';
import {isDialogOpen, useKeyboardShortcuts, type Binding} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {TITLE_ANSWERS} from '@/lib/screening/recordMode';
import {useSingleKeys} from '@/lib/singleKeys';

export interface AnswerKeysOptions {
  /** What is answered: it changes each time a record opens, and is null until its text is on screen. */
  subject: unknown;
  /** The name of the open panel view that makes the keys wait; null for none, and for Criteria. */
  openView: string | null;
  /** The answers this record takes; left out, the three of title/abstract. */
  offered?: readonly Answer[];
  /** Look again: the answer that stands. Enter gives it once more. */
  keep?: Answer;
  /** The reason of a kept Exclude, which goes with it again. */
  keepReason?: string;
  /** Full text: every reason of the question in the order of its numbers (`listedReasons`). */
  reasons?: readonly string[];
  /** No answer would be taken now: no reason is asked for, and a question that is open closes. */
  isBlocked?: boolean;
  /** What the bar says of a refused answer. */
  refusal?: string | null;
  /** With an Exclude of full text, always its reason. False: not taken, so the question stays open. */
  onAnswer: (answer: Answer, reason?: string) => boolean | void;
  /** The question opens: another panel view that is open makes room for it. */
  onAsk?: () => void;
  /** An answer is not saved: Enter tries again. */
  onRetry?: () => void;
  onUndo?: () => void;
  onNext?: () => void;
  onPrevious?: () => void;
  onLookAgain?: () => void;
  onBack: () => void;
  /** Title/abstract, `1` to `9`: finds the words of the criterion with that number. At full text a digit only picks a reason. */
  onCriterion?: (number: number) => void;
  /** Title/abstract: the AI match before the answer. At full text the viewer has `R`. */
  onShowNow?: () => void;
  /** Hides the lines under the key terms, or shows them. It answers nothing. */
  onMarks?: () => void;
  onKeys: () => void;
  /** Key terms, also from beside another view. */
  onTerms?: () => void;
  /** The line of the AI match, also from beside another view. */
  onLine?: () => void;
  /**
   * The box that Space, the arrows, Page Up and Down, Home and End scroll now; null leaves each key to
   * what has the focus. They answer nothing, so they work with single keys off and beside any view.
   */
  scrollBox?: () => HTMLElement | null;
}

const LINE_PX = 40;
/** Part of the last screen stays in sight, as in a browser. */
const pageOf = (box: HTMLElement) => box.clientHeight * 0.875;
const SCROLLS: ReadonlyArray<{key: string; shift?: boolean; by: (box: HTMLElement) => number}> = [
  {key: ' ', by: pageOf},
  {key: ' ', shift: true, by: (box) => -pageOf(box)},
  {key: 'PageDown', by: pageOf},
  {key: 'PageUp', by: (box) => -pageOf(box)},
  {key: 'ArrowDown', by: () => LINE_PX},
  {key: 'ArrowUp', by: () => -LINE_PX},
  {key: 'Home', by: (box) => -box.scrollTop},
  {key: 'End', by: (box) => box.scrollHeight},
];

const ANSWER_KEYS = [
  ['e', 'exclude'],
  ['m', 'maybe'],
  ['i', 'include'],
  ['n', 'not_retrieved'],
] as const;
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

interface AnswerKeys {
  give: (answer: Answer) => void;
  /** Why the keys wait. */
  waits: string | null;
  /** The question for the reason is open. */
  asked: boolean;
  /** Change reason, and `E`. */
  ask: () => void;
  pick: (reason: string) => void;
  /** The Cancel button. */
  cancel: () => void;
  /** For the button that asks: it gets the focus back after Cancel and Esc. */
  askRef: RefObject<HTMLButtonElement | null>;
}

/** Menus and dialogs are portals: each comes and goes as a child of the body. */
function watchOverlays(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {childList: true});
  return () => observer.disconnect();
}

export function useAnswerKeys(options: AnswerKeysOptions): AnswerKeys {
  const {subject, openView, offered = TITLE_ANSWERS, keep, keepReason, isBlocked = false, refusal = null, onAnswer, onRetry} = options;
  const allow = useAnswerGuard(subject, {sameKeyMs: 0, burstMs: 250});
  const overlay = useSyncExternalStore(watchOverlays, () => isDialogOpen());
  const singleKeys = useSingleKeys();
  const touch = useIsCoarsePointer();

  const [question, setQuestion] = useState<'closed' | 'open' | 'cancelled'>('closed');
  const [seen, setSeen] = useState({subject, openView, refusal});
  if (seen.subject !== subject || seen.openView !== openView || seen.refusal !== refusal) {
    setSeen({subject, openView, refusal});
    // The view that was open when Exclude was clicked closes: that is no change of view.
    const isLeft = seen.openView !== openView && openView !== null;
    const isRefused = seen.refusal !== refusal && refusal !== null;
    if (seen.subject !== subject || isLeft || isRefused) setQuestion('closed');
  }
  const asks = options.reasons !== undefined && !isBlocked && offered.includes('exclude');
  if (question === 'open' && !asks) setQuestion('closed');
  const asked = question === 'open' && asks;
  // A read may bring other reasons meanwhile: a digit means what it meant when the question opened.
  const reasons = useHeldWhile(asked, options.reasons);

  const askRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (question === 'cancelled') askRef.current?.focus();
  }, [question]);

  const ask = () => {
    if (asked || !asks || !allow('exclude')) return;
    options.onAsk?.();
    setQuestion('open');
  };
  const give = (answer: Answer) => {
    const kept = answer === 'exclude' && keep === 'exclude' ? keepReason : undefined;
    if (reasons && answer === 'exclude' && !kept) {
      ask();
      return;
    }
    if (asked || !offered.includes(answer) || !allow(answer)) return;
    if (kept) onAnswer(answer, kept);
    else onAnswer(answer);
  };
  // One name for all of them: two digits at once are one answer.
  const pick = (reason: string) => {
    if (!asked || !allow('reason')) return;
    if (onAnswer('exclude', reason) !== false) setQuestion('closed');
  };
  // Cancel takes the place of Exclude: the second click of a double one is not for it.
  const cancel = () => {
    if (allow('exclude')) setQuestion('cancelled');
  };

  const bare = (key: string, handler: (() => void) | undefined): Binding[] =>
    handler ? [{type: 'chord', key, ignoreRepeat: true, handler}] : [];
  const onCriterion = options.reasons ? undefined : options.onCriterion;
  const enter = onRetry ?? (keep && (() => give(keep)));
  const answering = [
    ...ANSWER_KEYS.flatMap(([key, answer]) => bare(key, () => (reasons && answer === 'exclude' ? ask() : give(answer)))),
    ...bare('u', options.onUndo),
    ...bare('j', options.onNext),
    ...bare('k', options.onPrevious),
    ...bare('b', options.onLookAgain),
    ...bare('h', options.onMarks),
    ...bare('r', options.onShowNow),
    // Not through the guard: it answers nothing, and the next answer does not wait for it.
    ...DIGITS.flatMap((digit) => bare(digit, onCriterion && (() => onCriterion(Number(digit))))),
    ...bare('Escape', options.onBack),
    ...bare('Enter', enter).map((binding) => ({...binding, yieldToControls: true})),
  ];
  const asking = [
    ...DIGITS.slice(0, reasons?.length).flatMap((digit, at) => bare(digit, reasons && (() => pick(reasons[at])))),
    ...bare('Escape', () => setQuestion('cancelled')),
  ];
  useKeyboardShortcuts({enabled: openView === null, bindings: asked ? asking : answering});
  const {scrollBox} = options;
  const scrolling: Binding[] = scrollBox
    ? SCROLLS.map(({key, shift, by}) => ({
        type: 'chord',
        key,
        shift,
        when: () => scrollBox() !== null,
        handler: () => {
          const box = scrollBox();
          if (box) box.scrollTop = Math.max(0, box.scrollTop + by(box));
        },
      }))
    : [];
  useKeyboardShortcuts({
    enabled: true,
    bindings: [
      {type: 'chord', key: '?', shift: true, ignoreRepeat: true, handler: options.onKeys},
      ...bare('w', asked ? undefined : options.onTerms),
      ...bare('l', asked ? undefined : options.onLine),
      ...scrolling,
    ],
  });

  const tellKeys = singleKeys && !touch;
  let waits: string | null = null;
  if (tellKeys && openView !== null) waits = t('screeningRead', 'keysWait').replace('{{view}}', () => openView);
  else if (tellKeys && overlay) waits = t('screeningRead', 'keysWaitOverlay');
  return {give, waits, asked, ask, pick, cancel, askRef};
}
