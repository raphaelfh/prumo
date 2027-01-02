import {act, renderHook, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {dismiss: vi.fn()}),
}));

import {toast} from 'sonner';

import {
  STRUCTURAL_UNDO_TOAST_ID,
  useStructuralHistory,
  type StepResult,
  type StructuralHistory,
  type StructuralStep,
} from './useStructuralHistory';

/** A step that records its dispatches and hands back its own mirror, so a
 * test can bounce undo -> redo -> undo without hand-rolling inverses. */
function pingPong(name: string, log: string[]): StructuralStep {
  return {
    label: name,
    apply: async () => {
      log.push(name);
      return pingPong(name === 'undo' ? 'redo' : 'undo', log);
    },
  };
}

/** The options of the LAST `toast(...)` call — the live slot. Reading a
 * fixed index would pick up a previous test's toast, whose action closes
 * over a hook instance that is already unmounted. */
const toastOptions = () => {
  const calls = vi.mocked(toast).mock.calls;
  return calls[calls.length - 1]?.[1] as
    | {id?: string; duration?: number; action?: {label: string; onClick: () => void}}
    | undefined;
};

/** An edit that the server stored, with the step that undoes it. */
const edited = ({current}: {current: StructuralHistory}, step: StructuralStep) =>
  act(async () => current.push(Promise.resolve(step)));

describe('useStructuralHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('arms undo on push and leaves redo empty', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('undo', []));

    expect(result.current.undoStep?.label).toBe('undo');
    expect(result.current.redoStep).toBeNull();
  });

  it('moves the slot across on undo, and back on redo', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('undo', log));

    act(() => result.current.undo());
    await waitFor(() => expect(result.current.redoStep?.label).toBe('redo'));
    expect(result.current.undoStep).toBeNull();

    act(() => result.current.redo());
    await waitFor(() => expect(result.current.undoStep?.label).toBe('undo'));
    expect(result.current.redoStep).toBeNull();
    expect(log).toEqual(['undo', 'redo']);
  });

  it('empties the slot when the step reports the target is gone', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, {label: 'gone', apply: async () => null});

    act(() => result.current.undo());

    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.undoStep).toBeNull();
    expect(result.current.redoStep).toBeNull();
  });

  it('dispatches once when clicked twice inside one frame', async () => {
    const apply = vi.fn(async () => null);
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, {label: 'once', apply});

    act(() => {
      result.current.undo();
      result.current.undo();
    });

    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('retires the redo branch when a new edit is pushed', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('undo', log));
    act(() => result.current.undo());
    await waitFor(() => expect(result.current.redoStep).not.toBeNull());

    await edited(result, pingPong('fresh', log));

    expect(result.current.undoStep?.label).toBe('fresh');
    expect(result.current.redoStep).toBeNull();
  });

  // The toast lives here rather than at each call site, so these are its
  // tests: one slot id, one duration, one action — and no call site can
  // ship a structural edit that forgets them.
  it('raises the step label under the ONE slot id on push', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('Deleted Sample size', []));

    expect(toast).toHaveBeenCalledWith('Deleted Sample size', expect.anything());
    expect(toastOptions()).toMatchObject({
      id: expect.stringContaining(STRUCTURAL_UNDO_TOAST_ID),
      duration: 6000,
      action: {label: 'undoAction'},
    });
  });

  it('routes the toast action through the same slot the buttons drive', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('undo', log));

    act(() => toastOptions()?.action?.onClick());

    await waitFor(() => expect(result.current.redoStep?.label).toBe('redo'));
    expect(log).toEqual(['undo']);
  });

  it('raises nothing on redo — only a fresh edit announces itself', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('undo', []));
    act(() => result.current.undo());
    await waitFor(() => expect(result.current.redoStep).not.toBeNull());
    vi.mocked(toast).mockClear();

    act(() => result.current.redo());

    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(toast).not.toHaveBeenCalled();
  });

  it('dismisses the shared toast slot so the two surfaces agree', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, {label: 'x', apply: async () => null});

    act(() => result.current.undo());

    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(toast.dismiss).toHaveBeenCalledWith(expect.stringContaining(STRUCTURAL_UNDO_TOAST_ID));
  });

  it('a quiet edit leaves the message of the one before, which takes back its own step', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('deleted', log));
    await act(async () => result.current.push(Promise.resolve(pingPong('typed', log)), {quiet: true}));
    expect(toast.dismiss).not.toHaveBeenCalled();

    await act(async () => toastOptions()?.action?.onClick());
    expect(log).toEqual(['deleted']);
    expect(result.current.undoStep?.label).toBe('typed');
  });

  it('a message does not wait for an edit on its way, and that edit takes the slot after it', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('deleted', log));
    let stored!: (step: StructuralStep | null) => void;
    act(() => result.current.push(new Promise((done) => (stored = done)), {quiet: true}));
    await act(async () => toastOptions()?.action?.onClick());
    expect(log).toEqual(['deleted']);
    await act(async () => stored(pingPong('typed', log)));
    expect(result.current.undoStep?.label).toBe('typed');
  });

  it('a message takes its step back once, and not after the toolbar did', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('first', log));
    await act(async () => toastOptions()?.action?.onClick());
    await act(async () => toastOptions()?.action?.onClick());
    expect(log).toEqual(['first']);

    await edited(result, pingPong('second', log));
    await act(async () => result.current.undo());
    await act(async () => toastOptions()?.action?.onClick());
    expect(log).toEqual(['first', 'second']);
  });

  it('a message raised after one that was used has an id of its own', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('first', []));
    const used = toastOptions()?.id;
    await act(async () => toastOptions()?.action?.onClick());
    await edited(result, pingPong('second', []));
    expect(toastOptions()?.id).not.toBe(used);
  });

  it('an Undo pressed while an edit is on its way waits, and takes that edit back', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('older', log));
    let stored!: (step: StructuralStep | null) => void;
    act(() => result.current.push(new Promise((done) => (stored = done))));
    act(() => result.current.undo());
    expect(result.current.busy).toBe(true);
    expect(log).toEqual([]);

    await act(async () => stored(pingPong('newest', log)));
    await waitFor(() => expect(log).toEqual(['newest']));
    expect(result.current.busy).toBe(false);
  });

  it('and takes nothing back when that edit was refused', async () => {
    const log: string[] = [];
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('older', log));
    let stored!: (step: StructuralStep | null) => void;
    act(() => result.current.push(new Promise((done) => (stored = done))));
    act(() => result.current.undo());
    await act(async () => stored(null));
    expect(log).toEqual([]);
    expect(result.current.busy).toBe(false);
    expect(result.current.undoStep?.label).toBe('older');
  });

  it('a step that did not work keeps its place, and works the next time', async () => {
    const log: string[] = [];
    const apply = vi.fn(async (): Promise<StepResult> => pingPong('back', log)).mockResolvedValueOnce(false);
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, {label: 'deleted', apply});
    await act(async () => result.current.undo());
    expect(result.current).toMatchObject({undoStep: {label: 'deleted'}, redoStep: null, busy: false});

    await act(async () => result.current.undo());
    expect(result.current).toMatchObject({undoStep: null, redoStep: {label: 'back'}});
  });

  it('a step that did not work gives way to an edit made meanwhile', async () => {
    let end!: (result: StepResult) => void;
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, {label: 'deleted', apply: () => new Promise((done) => (end = done))});
    act(() => result.current.undo());
    await edited(result, pingPong('typed', []));
    await act(async () => end(false));
    expect(result.current.undoStep?.label).toBe('typed');
  });

  it('clear forgets the steps, the message and what is still on its way', async () => {
    const log: string[] = [];
    let stored!: (step: StructuralStep) => void;
    const {result} = renderHook(() => useStructuralHistory());
    await edited(result, pingPong('deleted', log));
    act(() => result.current.push(new Promise((done) => (stored = done))));
    act(() => result.current.clear());
    await act(async () => stored(pingPong('moved', log)));
    await act(async () => toastOptions()?.action?.onClick());
    expect(log).toEqual([]);
    expect(result.current).toMatchObject({undoStep: null, redoStep: null, busy: false});

    await edited(result, pingPong('later', log));
    expect(result.current.undoStep?.label).toBe('later');
  });

  it('the edit made last holds the slot, whichever was stored first', async () => {
    const {result} = renderHook(() => useStructuralHistory());
    let stored!: (step: StructuralStep | null) => void;
    act(() => result.current.push(new Promise((done) => (stored = done))));
    await edited(result, pingPong('second', []));
    await act(async () => stored(pingPong('first', [])));
    expect(result.current.undoStep?.label).toBe('second');
  });
});
