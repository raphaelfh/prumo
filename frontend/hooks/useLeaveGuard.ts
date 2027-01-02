/**
 * The leave guard (R7): what holds unsaved edits calls `useLeaveGuard`; every
 * exit the app offers goes through `useGuardedNavigate` or `GuardedLink` (a
 * navigation) or `useGuardedAction` (sign-out), the browser's Back and Forward
 * through `useGuardedHistory`, and waits for the answer in `LeaveGuardDialog`,
 * mounted once above all routes.
 *
 * A waiting exit runs in two cases only: the user says so, or the pages it
 * asked about saved their edits (or the answers it asked about were stored)
 * and nothing else would be lost. An answer refused while a sign-out waits is
 * said in the question, which then waits for the user.
 *
 * A session that ends by itself asks nothing: the page waits behind
 * `SignInAgain`. A reload, a closed tab and a Back out of the app get the
 * browser's own question, armed by the dialog component.
 */
import {useCallback, useEffect, useRef} from 'react';
import {useLocation, useNavigate, type NavigateOptions} from 'react-router';
import {isDialogOpen} from '@/hooks/useKeyboardShortcuts';
import {noteEntry, trapHistory} from '@/lib/historyTrap';
import {anyUnsavedAnswer, anyUnsavedNote} from '@/lib/screening/answerQueues';
import {anyTypedText, useLeaveGuardStore, type GuardedPage, type SaveOutcome, type WaitingExit} from '@/stores/leaveGuard';
import {anyStartText} from '@/stores/protocolStartText';
import {anyUnsavedStrategy} from '@/stores/strategyDrafts';
import {anyUnsavedTemplate} from '@/stores/templateSaves';

interface LeaveGuardOptions {
  /** Hears *Leave without saving*, for a page that would otherwise save as it unmounts. */
  confirmed?: (to: string | null) => void;
  /** Saves what is held, for *Save and leave*. Leave it out while that cannot be done without the person. */
  save?: () => Promise<SaveOutcome>;
  /** What is held saves itself in a moment: an exit waits for that, and asks only when it fails or takes long. */
  savesItself?: boolean;
  /** What is held is saved as the page goes: only the end of the session asks. It hears `confirmed` all the same. */
  savesAsItGoes?: boolean;
}

/** How long an exit waits for a page that saves itself before it says so. */
const QUIET_MS = 600;

/**
 * `stays(to)` says whether going to `to` keeps this page, as another view of
 * it does: that never asks. The latest functions are the ones called, so a new
 * identity on every render neither resets the guard nor drops a waiting exit.
 *
 * Returns `ask`, for a move inside the page that would lose the same edits
 * (another row of its list): it runs at once while there are none.
 */
export function useLeaveGuard(
  active: boolean,
  stays: (to: string) => boolean,
  {confirmed, save, savesItself = false, savesAsItGoes = false}: LeaveGuardOptions = {},
): (run: () => void) => void {
  const latest = useRef({stays, confirmed, save, savesItself, savesAsItGoes});
  useEffect(() => {
    latest.current = {stays, confirmed, save, savesItself, savesAsItGoes};
  }, [stays, confirmed, save, savesItself, savesAsItGoes]);

  const held = useRef<GuardedPage | null>(null);
  // Declared before the guard: on unmount the exit that asked about this page is forgotten first, so
  // the release below finds one only when the edits were saved.
  useEffect(
    () => () => {
      const {waiting} = useLeaveGuardStore.getState();
      if (held.current && waiting?.pages.includes(held.current)) forgetExit();
    },
    [],
  );

  useEffect(() => {
    if (!active) return undefined;
    const page: GuardedPage = {
      stays: (to) => latest.current.stays(to),
      confirmed: (to) => latest.current.confirmed?.(to),
      canSave: () => latest.current.save !== undefined,
      save: async () => latest.current.save?.() ?? 'saved',
      savesItself: () => latest.current.savesItself,
      savesAsItGoes: () => latest.current.savesAsItGoes,
    };
    held.current = page;
    useLeaveGuardStore.setState(({pages}) => ({pages: [...pages, page]}));
    return () => {
      held.current = null;
      release(page);
    };
  }, [active]);

  return useCallback((run) => {
    if (held.current) ask({run, to: null, pages: [held.current], endsSession: false});
    else run();
  }, []);
}

/** What only the end of the session loses: start-box text, screening answers, their notes, search strategies and changes of a form not stored yet. */
const sessionHoldsWork = (): boolean =>
  anyStartText() || anyUnsavedAnswer() || anyUnsavedNote() || anyUnsavedStrategy() || anyUnsavedTemplate();

/** Whether the end of the session would lose something that the person typed or chose. */
export const holdsUnsavedWork = (): boolean => useLeaveGuardStore.getState().pages.length > 0 || anyTypedText() || sessionHoldsWork();

/** The page holds no edits any more: the exit that asked about them runs, unless it would still lose something else. */
function release(page: GuardedPage): void {
  const {pages, waiting} = useLeaveGuardStore.getState();
  useLeaveGuardStore.setState({pages: pages.filter((other) => other !== page)});
  if (!waiting?.pages.includes(page)) return;
  const left = waiting.pages.filter((other) => other !== page);
  if (left.length > 0 || (waiting.endsSession && (sessionHoldsWork() || waiting.refused.length > 0))) {
    useLeaveGuardStore.setState({waiting: {...waiting, pages: left}});
  } else {
    forgetExit();
    // No question was on screen to give the focus back and forget who had it.
    if (waiting.quiet) useLeaveGuardStore.setState({asker: null});
    waiting.run();
  }
}

/** The pages that going to `to` leaves; null is the end of the session, which leaves every one. */
function leftBy(to: string | null): readonly GuardedPage[] {
  const {pages} = useLeaveGuardStore.getState();
  return to === null ? pages : pages.filter((page) => !page.stays(to));
}

/** Those of them whose edits it would lose. */
const lostBy = (to: string | null): readonly GuardedPage[] =>
  leftBy(to).filter((page) => to === null || !page.savesAsItGoes());

/** Ask first when the exit would lose something; `to` is null for sign-out, which leaves every page. */
function guard(to: string | null, run: () => void): void {
  // One question at a time: a shortcut pressed over it is not an answer.
  if (useLeaveGuardStore.getState().waiting !== null) return;
  const losing = lostBy(to);
  const endsSession = to === null;
  if (losing.length === 0 && !(endsSession && sessionHoldsWork())) run();
  else ask({run, to, pages: losing, endsSession});
}

function ask(exit: {run: () => void; to: string | null; pages: readonly GuardedPage[]; endsSession: boolean}): void {
  if (useLeaveGuardStore.getState().waiting !== null) return;
  const canSave = exit.pages.every((page) => page.canSave());
  const quiet = canSave && exit.pages.length > 0 && exit.pages.every((page) => page.savesItself());
  useLeaveGuardStore.setState({
    waiting: {...exit, canSave, saving: false, quiet, refused: []},
    asker: focusOrigin(),
    goTo: null,
  });
  if (!quiet) return;
  void saveAndLeave();
  setTimeout(() => changeWaiting(exit.run, {quiet: false}), QUIET_MS);
}

/** Changes the exit that waits, unless it is another one by now. */
function changeWaiting(run: () => void, change: Partial<WaitingExit>): void {
  const {waiting} = useLeaveGuardStore.getState();
  if (waiting?.run === run) useLeaveGuardStore.setState({waiting: {...waiting, ...change}});
}

/** What has focus, or the button of the menu it is in: a menu's items are gone once one is chosen. */
function focusOrigin(): HTMLElement | null {
  const active = document.activeElement;
  const triggerId = active?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  const origin = triggerId ? document.getElementById(triggerId) : active;
  return origin instanceof HTMLElement ? origin : null;
}

/**
 * `useNavigate`, asking first while the page holds unsaved edits. `onNavigate`
 * runs when the navigation does (at once, or after "Leave without saving"),
 * never when the user stays: the phone drawer closes there.
 */
export function useGuardedNavigate(): (to: string, options?: NavigateOptions, onNavigate?: () => void) => void {
  const navigate = useNavigate();
  return useCallback(
    (to, options, onNavigate) =>
      guard(to, () => {
        navigate(to, options);
        noteEntry(false);
        onNavigate?.();
      }),
    [navigate],
  );
}

/** For a part of a page that Escape closes before the page itself, as `BACK_CLOSES`, where it is no dialog. */
export const BACK_CLOSES = {'data-back-closes': ''};

/**
 * Gives Escape to what lies over the page: a dialog, a sheet, a menu, a part marked with `BACK_CLOSES`,
 * or the side panel where it covers everything. True when it was taken, also by a dialog that has to stay.
 */
function closeWhatCovers(): boolean {
  if (!isDialogOpen() && document.querySelector('main[inert], [data-back-closes]') === null) return false;
  return !document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
}

/**
 * The browser's Back and Forward: what covers the page closes first, and the person stays; then they ask
 * as every other exit does. Mounted once, with the question.
 */
export function useGuardedHistory(): void {
  const location = useLocation();
  useEffect(() => noteEntry(true), [location]);
  useEffect(
    () =>
      trapHistory((to, go) => {
        const {waiting} = useLeaveGuardStore.getState();
        // Another Back over the question is no answer to it.
        if (waiting !== null && !waiting.quiet) return false;
        if (waiting === null && closeWhatCovers()) return false;
        const losing = lostBy(to);
        if (losing.length > 0) ask({run: go, to, pages: losing, endsSession: false});
        return losing.length === 0;
      }),
    [],
  );
}

/** Sign-out: it leaves every page and ends what is kept in memory, so the whole action waits for the answer. */
export function useGuardedAction(): (run: () => void) => void {
  return useCallback((run) => guard(null, run), []);
}

/**
 * The answer "Leave without saving": run what waited. Every page it leaves hears it, one that it did not
 * ask about included: it saves nothing either. The guard stays on: the page's own unmount turns it off, so an exit that fails (a sign-out) leaves
 * the edits protected.
 */
export function confirmLeave(): void {
  const {waiting} = useLeaveGuardStore.getState();
  forgetExit();
  if (waiting === null) return;
  const isInsidePage = waiting.to === null && !waiting.endsSession;
  (isInsidePage ? waiting.pages : leftBy(waiting.to)).forEach((page) => page.confirmed(waiting.to));
  waiting.run();
}

/**
 * The answer "Save and leave". The exit itself runs in `release`, once the
 * pages hold nothing. A save that does not go through keeps the person here,
 * and takes them to the reason.
 */
export async function saveAndLeave(): Promise<void> {
  const asked = useLeaveGuardStore.getState().waiting;
  if (asked === null || asked.saving) return;
  useLeaveGuardStore.setState({waiting: {...asked, saving: true}});
  for (const page of asked.pages) {
    const outcome = await page.save();
    // Meanwhile the person chose to stay, or the exit ran.
    if (useLeaveGuardStore.getState().waiting?.run !== asked.run) return;
    if (outcome !== 'saved') {
      // Nobody pressed *Save and leave*: the exit still waits for an answer.
      if (asked.quiet) changeWaiting(asked.run, {saving: false, quiet: false});
      else useLeaveGuardStore.setState({waiting: null, goTo: outcome === 'failed' ? null : outcome.goTo});
      return;
    }
  }
  // Still asked: something else would be lost, so the question says what and takes another answer.
  changeWaiting(asked.run, {saving: false, quiet: false});
}

/** An answer was refused: a waiting sign-out may not run before the person has read it. */
export function noteRefusal(text: string): void {
  const {waiting} = useLeaveGuardStore.getState();
  if (waiting?.endsSession) useLeaveGuardStore.setState({waiting: {...waiting, refused: [...waiting.refused, text]}});
}

/** The answer "Keep editing", and what happens to a question whose page is gone. */
export function forgetExit(): void {
  useLeaveGuardStore.setState({waiting: null});
}
