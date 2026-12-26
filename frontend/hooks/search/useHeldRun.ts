/**
 * A run held above the panel that sends it: it goes on when the panel closes, a
 * panel opened again finds it under way, and the holder tells how it ended.
 */
import {useEffect, useEffectEvent} from 'react';

interface HeldRun {
  isBusy: boolean;
  reset: () => void;
}

/** Drops what was said of a run. Never one under way: `reset` would drop its outcome. */
export function forgetRun(run: HeldRun): void {
  if (!run.isBusy) run.reset();
}

/** For the panel: what it said of a run is not said again by the holder once it closes. */
export function useForgetRunOnClose(run: HeldRun): void {
  const forget = useEffectEvent(() => forgetRun(run));
  useEffect(() => () => forget(), []);
}
