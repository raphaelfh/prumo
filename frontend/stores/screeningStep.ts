import {create} from 'zustand';

/** A step to another view of Screening that a press asked for, and the server has now answered. */
interface ScreeningStep {
  /** The history entry on screen at the press. */
  from: string;
  view: string;
  state?: unknown;
}

/** Held outside the control that was pressed: the answer may take that control off the page. */
export const useScreeningStep = create<{step: ScreeningStep | null}>(() => ({step: null}));
