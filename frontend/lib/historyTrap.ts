/**
 * Holds the browser's Back and Forward while the page on screen would lose something by them.
 *
 * The browser moves first and says so afterwards, so a move that has to ask is undone: the trap hears the
 * event before the router does, keeps it from the router, and steps back to the entry the page is on. Once
 * the person has answered, the same step is made again and let through. No entry is added to the history,
 * and the address is the page's own while the question is open.
 *
 * `useBlocker` is not used: it needs a data router, where every `navigate()` and `setSearchParams()` of the
 * app would be asked about, a page's own redirects and the moves after a save too; and two Backs in the
 * same moment leave it on the wrong address (React Router 8.5.5, tried in Chromium).
 */
const entry = (): number | null => (window.history.state as {idx?: number} | null)?.idx ?? null;

const trail = {
  /** The entry in force: what the router goes by. */
  here: null as number | null,
  /** The entry whose page is on screen. Another one than `here` while the next page's code still loads. */
  drawn: null as number | null,
  /** Where the last event left the browser, and the step back that has yet to land; 0 for none. */
  at: 0,
  correction: 0,
  /** The entry that the person was let through to. */
  allowed: null as number | null,
};

/** The app went to another address by itself: call it right after, and again once its page is on screen. */
export function noteEntry(isDrawn: boolean): void {
  // A step still being undone is not where the app is.
  if (trail.correction !== 0) return;
  trail.here = entry();
  if (isDrawn) trail.drawn = trail.here;
}

/** A step that has not landed by now was dropped: the browser does that when two meet. */
const STEP_MS = 300;
/** Looks whether the step under way was dropped. */
let check: ReturnType<typeof setTimeout> | undefined;

/** One step back at a time: a second press can land between this one and its arrival. */
function stepBack(at: number, here: number): void {
  clearTimeout(check);
  trail.at = at;
  trail.correction = here - at;
  if (trail.correction === 0) return;
  window.history.go(trail.correction);
  check = setTimeout(() => {
    const now = entry();
    if (trail.correction !== 0 && trail.here === here && now !== null && now === trail.at) stepBack(now, here);
  }, STEP_MS);
}

type MayGo = (to: string, go: () => void) => boolean;
let mayGo: MayGo | null = null;

/**
 * `ask(to, go)` says whether the move to `to` is free; when it is not, `go` makes it later.
 * Returns what takes the question away.
 */
export function trapHistory(ask: MayGo): () => void {
  mayGo = ask;
  trail.correction = 0;
  trail.allowed = null;
  return () => {
    if (mayGo !== ask) return;
    mayGo = null;
    clearTimeout(check);
  };
}

function onPop(event: PopStateEvent): void {
  const {here} = trail;
  const at = entry();
  if (trail.correction !== 0 && at !== null && here !== null) {
    event.stopImmediatePropagation();
    if (at === trail.at + trail.correction) stepBack(at, here);
    else trail.at = at;
    return;
  }
  trail.correction = 0;
  const isAllowed = at !== null && at === trail.allowed;
  trail.allowed = null;
  // An entry without a number was not written by the router (an address typed by hand): no step leads back.
  // A page on its way out was asked about already.
  if (mayGo && !isAllowed && at !== null && here !== null && at !== here && trail.drawn === here) {
    const go = () => {
      trail.allowed = at;
      window.history.go(at - here);
    };
    const {pathname, search, hash} = window.location;
    if (!mayGo(pathname + search + hash, go)) {
      event.stopImmediatePropagation();
      stepBack(at, here);
      return;
    }
  }
  trail.here = at;
}

// Here and not in an effect: listeners of the window run in the order they were added, `capture` or not
// (Chromium), and the router adds its own as it mounts.
window.addEventListener('popstate', onPop);
