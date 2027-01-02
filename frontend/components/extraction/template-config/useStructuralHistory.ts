/**
 * The Configuration surface's one-level Undo/Redo slot, and the ONE Sonner
 * toast that announces it.
 *
 * Every structural edit on this screen is written to the server the moment
 * it is made — there is no client-side draft to rewind — so "history" here
 * is not a buffer of pending state but a pair of *inverse writes* the
 * toolbar can dispatch. A step therefore carries a function rather than a
 * snapshot: `apply()` performs the write and resolves the step that
 * reverses it, which is what makes Undo and Redo the same machinery
 * pointed in opposite directions.
 *
 * One level, deliberately. A deeper stack would have to re-resolve every
 * older step against a tree that later edits have already moved, and a
 * restore comes back with a NEW id (the row is re-created, not
 * tombstoned) — so entry N-2 can address a row that entry N-1's undo
 * replaced. The whole-draft rewind that a real history would compete with
 * already exists and is honest about its granularity: Discard.
 *
 * `push` takes the edit while it is still on its way: the slot is its own
 * once it is stored, in the order the edits were made, and an Undo pressed
 * meanwhile waits for it, so it always takes back what was done last. The
 * Undo of a message takes back the step the message names, whatever was
 * done since: a press on it takes the focus out of a box first, and what was
 * typed there is then an edit of its own.
 *
 * It also retires the redo branch, the usual editor semantics: a fresh edit
 * makes the previously-undone one unreachable rather than leaving a
 * redo that would re-apply an edit the manager has since diverged from.
 *
 * The toast lives HERE, raised by `push` and dismissed by a dispatch,
 * rather than at each call site. Callers own the write; the slot owns how
 * the slot is announced. Three hand-copied `toast(...)` blocks was three
 * chances for the id, the 6s duration or the action label to drift — and
 * the id IS the single-slot mechanism (same-id push replaces a live toast
 * in Sonner 2.x), so a fourth structural edit shipping without it would
 * silently stack a second undo. A Redo raises nothing: only a fresh edit
 * announces itself, and a change of a question's details stays quiet.
 */
import {useCallback, useRef, useState} from 'react';
import {toast} from 'sonner';

import {t} from '@/lib/copy';

/** What a dispatch came to: the step that reverses it; null when its target is
 * gone; false when it did not work and the same step can be pressed again. */
export type StepResult = StructuralStep | null | false;

/** The ONE toast slot for the whole Configuration surface. One that was closed is not
 * opened again: the library closes it a frame later, with what it shows by then. */
export const STRUCTURAL_UNDO_TOAST_ID = 'template-config-structural-undo';

export interface StructuralStep {
  /** Names the edit this step acts on, already interpolated — e.g.
   * "Deleted Sample size". It is both the toast's message and the half of
   * the toolbar tooltip that says WHICH edit is on the slot. */
  label: string;
  /**
   * Performs the write and resolves the step that reverses it.
   *
   * On null the slot empties rather than offering a button that dispatches
   * against a ghost; on false the step keeps its place, or what it gives
   * back could be lost for one dropped connection. Callers own their own
   * error toast — this layer never invents one.
   */
  apply: () => Promise<StepResult>;
}

export interface StructuralHistory {
  undoStep: StructuralStep | null;
  redoStep: StructuralStep | null;
  /** A dispatch is in flight, or waits for an edit; both buttons disable until it lands. */
  busy: boolean;
  /** Registers an edit: it resolves to the step that undoes it, or to null
   * when it was refused. It is announced, unless `quiet`: an edit the person
   * watched happen needs no message over the pane they are working in, and
   * the toolbar's Undo is there. */
  push: (edit: Promise<StepResult>, options?: {quiet: boolean}) => void;
  undo: () => void;
  redo: () => void;
  /** The form went back to another version: no step fits it, those on their way included. */
  clear: () => void;
}

interface Slot {
  undo: StructuralStep | null;
  redo: StructuralStep | null;
  busy: boolean;
}

const EMPTY: Slot = {undo: null, redo: null, busy: false};

export function useStructuralHistory(): StructuralHistory {
  // The slot is held in a ref and MIRRORED into state, written through one
  // door so the two cannot drift.
  //
  // The ref is not a memoization nicety: the toast that offers Undo is
  // armed inside `push`, whose caller reached it from the `settled`
  // continuation of the edit — the render that follows has not happened
  // yet. A callback closing over state would still see the empty slot, and
  // the toast's Undo would silently do nothing. The ref is current whenever
  // the click lands, and the identity of `undo`/`redo` stays stable for the
  // toolbar's buttons. It is also what guards re-entrancy: two clicks
  // inside one frame both read `busy === false` from state, and a
  // double-dispatched delete is exactly what this slot protects against.
  const ref = useRef<Slot>(EMPTY);
  const [slot, setSlot] = useState<Slot>(EMPTY);

  /** The edits on their way: resolves to the step of the last one. Null while there are none. */
  const coming = useRef<Promise<StepResult> | null>(null);
  /** One more each time the slot is cleared: what started before it registers nothing. */
  const cleared = useRef(0);

  const commit = useCallback((next: Slot) => {
    ref.current = next;
    setSlot(next);
  }, []);

  const closed = useRef(0);
  const messageId = useCallback(() => `${STRUCTURAL_UNDO_TOAST_ID}-${closed.current}`, []);
  const closeMessage = useCallback(() => {
    toast.dismiss(messageId());
    closed.current += 1;
  }, [messageId]);

  const run = useCallback(
    (direction: 'undo' | 'redo', named?: StructuralStep) => {
      const left = ref.current[direction];
      const step = named ?? left;
      if (!step || ref.current.busy) return;
      const opposite = direction === 'undo' ? 'redo' : 'undo';
      // The consumed side empties BEFORE the write lands: the button must
      // not stay armed while its own dispatch is in flight. An edit made
      // after the step of a message keeps its place.
      commit({...ref.current, [direction]: left === step ? null : left, busy: true});
      closeMessage();
      const startedAt = cleared.current;
      const held = ref.current.undo;
      void step.apply().then((result) => {
        if (startedAt !== cleared.current) return;
        if (result !== false) {
          commit({...ref.current, [opposite]: result, busy: false});
          return;
        }
        // Not done: the step is there again, unless an edit made meanwhile took the slot.
        const isFree = ref.current.undo === held;
        commit({...ref.current, ...(isFree ? {[direction]: left ?? step} : {}), busy: false});
      });
    },
    [commit, closeMessage],
  );

  const dispatch = useCallback(
    (direction: 'undo' | 'redo') => {
      if (coming.current === null || ref.current.busy) {
        run(direction);
        return;
      }
      commit({...ref.current, busy: true});
      closeMessage();
      const startedAt = cleared.current;
      void coming.current.then((last) => {
        if (startedAt !== cleared.current) return;
        commit({...ref.current, busy: false});
        // Refused: what was done last is not there to take back.
        if (last) run(direction);
      });
    },
    [commit, closeMessage, run],
  );

  const undo = useCallback(() => dispatch('undo'), [dispatch]);
  const redo = useCallback(() => dispatch('redo'), [dispatch]);

  const arm = useCallback(
    (step: StructuralStep, quiet: boolean) => {
      commit({...ref.current, undo: step, redo: null});
      if (quiet) return;
      const id = messageId();
      toast(step.label, {
        id,
        duration: 6000,
        action: {
          label: t('templateConfig', 'undoAction'),
          // A closed message can be pressed until it has faded.
          onClick: () => {
            if (id === messageId()) run('undo', step);
          },
        },
      });
    },
    [commit, messageId, run],
  );

  const push = useCallback(
    (edit: Promise<StepResult>, {quiet} = {quiet: false}) => {
      const startedAt = cleared.current;
      const last = Promise.all([edit, coming.current]).then(([step]) => {
        if (step && startedAt === cleared.current) arm(step, quiet);
        if (coming.current === last) coming.current = null;
        return step;
      });
      coming.current = last;
    },
    [arm],
  );

  const clear = useCallback(() => {
    cleared.current += 1;
    coming.current = null;
    commit(EMPTY);
    closeMessage();
  }, [commit, closeMessage]);

  return {undoStep: slot.undo, redoStep: slot.redo, busy: slot.busy, push, undo, redo, clear};
}
