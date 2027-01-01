/**
 * The answer queues of the account signed in, one per person, project and phase, and whether any
 * answer or note would be lost: what signing out, closing the window and the toasts of a refusal ask.
 */
import type {AnswerNotice, AnswerQueue, AnswerRefusal} from '@/lib/screening/answerQueueTypes';
import type {ScreeningPhase} from '@/services/screeningService';

/** The queues of the account signed in, by person, project and phase. */
const queues = new Map<string, AnswerQueue>();
const watchers = new Set<() => void>();
const refusalWatchers = new Set<(refusal: AnswerRefusal) => void>();
const tell = () => watchers.forEach((watcher) => watcher());

export function answerQueueOf(
  userId: string,
  projectId: string,
  phase: ScreeningPhase,
  make: () => AnswerQueue,
): AnswerQueue {
  const key = `${userId}:${projectId}:${phase}`;
  const held = queues.get(key);
  if (held) return held;
  const queue = make();
  queues.set(key, queue);
  let heard: AnswerNotice | null = null;
  queue.subscribe(() => {
    const {notice} = queue.snapshot();
    const isNews = notice !== heard;
    heard = notice;
    // First, so that nothing goes on as if the answer had been saved.
    if (isNews && notice?.kind === 'refused') refusalWatchers.forEach((watcher) => watcher(notice));
    tell();
  });
  return queue;
}

/** Answers that no queue holds and a screen still shows as not saved. */
const onScreen = new Set<symbol>();

/** An answer that a screen shows as not saved counts too, until the function returned is called. */
export function holdUnsavedAnswer(): () => void {
  const held = Symbol('answer');
  onScreen.add(held);
  tell();
  return () => {
    if (onScreen.delete(held)) tell();
  };
}

/** Whether signing out or closing the window would lose an answer, in any project. */
export const anyUnsavedAnswer = (): boolean =>
  onScreen.size > 0 || [...queues.values()].some((queue) => queue.snapshot().unsaved);

/** The same of a note typed for an answer that was not given yet. */
export const anyUnsavedNote = (): boolean => [...queues.values()].some((queue) => queue.snapshot().noteWaits);

export function watchUnsavedAnswers(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/** Hears each answer or undo that was refused, in any project. */
export function watchRefusals(watcher: (refusal: AnswerRefusal) => void): () => void {
  refusalWatchers.add(watcher);
  return () => void refusalWatchers.delete(watcher);
}

/** Another account, or none: nothing of the last one is sent or shown any more. */
export function clearAnswerQueues(): void {
  const all = [...queues.values()];
  queues.clear();
  onScreen.clear();
  all.forEach((queue) => queue.close());
  tell();
}
