/**
 * A run held above the panel that sends it: it goes on when the panel closes, a
 * panel opened again finds it under way, and the holder tells how it ended. Once
 * the holder is gone too, a toast does.
 */
import {useEffect, useEffectEvent} from 'react';
import {toast} from 'sonner';

import {runEndedMessage, type RunSource} from '@/lib/search/searchErrors';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

interface HeldRun {
  isBusy: boolean;
  reset: () => void;
}

/** Drops what was said of a run. Never one under way: `reset` would drop its outcome. */
export function forgetRun(run: HeldRun): void {
  if (!run.isBusy) run.reset();
}

/** The person left the Search section: they read this wherever they are, until they close it or sign out. */
export function toastRunEnded(source: RunSource, reason: string): void {
  const {signIn} = usePubmedImportRuns.getState();
  const id = toast.error(runEndedMessage(source, reason), {duration: Infinity, onDismiss: () => stop()});
  const stop = usePubmedImportRuns.subscribe((now) => {
    if (now.signIn === signIn) return;
    stop();
    toast.dismiss(id);
  });
}

/** For the panel: what it said of a run is not said again by the holder once it closes. */
export function useForgetRunOnClose(run: HeldRun): void {
  const forget = useEffectEvent(() => forgetRun(run));
  useEffect(() => () => forget(), []);
}
