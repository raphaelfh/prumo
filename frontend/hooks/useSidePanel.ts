/**
 * State and room of the page's right panel (`components/layout/SidePanel`).
 * Open state and view are remembered in this browser per person and page type; where the
 * panel would cover the page it never loads already open.
 */
import {useCallback, useState, useSyncExternalStore} from 'react';

import {useIsPanelCover} from '@/hooks/use-mobile';
import {useCurrentUser} from '@/hooks/useCurrentUser';

export const SIDE_PANEL = {width: 360, min: 320, max: 640, contentMin: 480} as const;

const SIDEBAR_DEFAULT_WIDTH = 280;

interface Stored {
  open: boolean;
  view: string | null;
}

export interface SidePanelOptions {
  /** The main view: the page always starts at it, and the others are visits that end there. */
  start?: string;
  /** On a first visit it is open, unless the panel would cover the page. */
  openFirst?: boolean;
  /** What the page is about is in the main view now: it is open until the person closes it, and that is not remembered. */
  needsStart?: boolean;
}

export interface SidePanelState extends Stored {
  /** The main view, or null where the page has none. */
  start: string | null;
  /** The panel's element id, unique per person and page type. */
  id: string;
  /** Grows each time a view is chosen, so the panel can focus its heading. */
  chosen: number;
  /** Open the panel on a view: what an action that asks for its content calls. */
  show: (view: string) => void;
  /** Leave the view: from a visit back to the main view, open or closed as it was. */
  close: () => void;
  /** Open or close the panel, which is remembered. Open, it closes from a visit too. */
  toggle: () => void;
}

/** Null on a first visit, or when what is stored cannot be read. */
function read(key: string): Stored | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '') as Partial<Stored>;
    return {open: value.open === true, view: typeof value.view === 'string' ? value.view : null};
  } catch {
    return null;
  }
}

function write(key: string, {open, view}: Stored): void {
  try {
    localStorage.setItem(key, JSON.stringify({open, view}));
  } catch {
    /* ignore */
  }
}

export function useSidePanel(pageType: string, {start, openFirst = false, needsStart = false}: SidePanelOptions = {}): SidePanelState {
  const {userId} = useCurrentUser();
  const id = `side-panel:${userId ?? 'anonymous'}:${pageType}`;
  const key = `prumo:${id}`;
  const cover = useIsPanelCover();
  // `open` is the person's choice; a visit shows the panel without changing it.
  const load = (chosen: number) => {
    const stored = read(key);
    return {key, chosen, view: start ?? stored?.view ?? null, open: (stored?.open ?? openFirst) && !cover, refused: false};
  };
  const [state, setState] = useState(() => load(0));
  // `chosen` goes on: going to another page is not choosing a view.
  if (state.key !== key) setState(load(state.chosen));

  const visiting = ({view}: {view: string | null}) => start !== undefined && view !== start;
  /** Open because the page needs it, and not closed since. */
  const isNeeded = ({refused}: {refused: boolean}) => needsStart && !refused;
  const update = (next: (previous: typeof state) => Partial<typeof state>) =>
    setState((previous) => {
      const merged = {...previous, ...next(previous)};
      // A visit is not remembered: neither its view nor, on a first visit, what the page opened by itself.
      if (start === undefined || merged.open !== previous.open) write(merged.key, merged);
      return merged;
    });

  return {
    id,
    start: start ?? null,
    open: state.open || visiting(state) || isNeeded(state),
    view: state.view,
    chosen: state.chosen,
    show: (view) =>
      update((previous) => ({view, chosen: previous.chosen + 1, ...(visiting({view}) ? {} : {open: true})})),
    close: () => update((previous) => (visiting(previous) ? {view: start} : {open: false, refused: true})),
    toggle: () =>
      update((previous) => {
        const wasOpen = previous.open || visiting(previous) || isNeeded(previous);
        return {open: !wasOpen, refused: wasOpen, view: start ?? previous.view};
      }),
  };
}

/**
 * The panel's maximum in a `frame` wide shell whose sidebar takes `sidebar`,
 * and whether the sidebar has to step aside for the content to keep 480.
 */
export function fitSidePanel(frame: number, sidebar: number): {aside: boolean; max: number} {
  if (frame <= 0) return {aside: false, max: SIDE_PANEL.max};
  const aside = sidebar > 0 && frame - sidebar - SIDE_PANEL.min < SIDE_PANEL.contentMin;
  const room = aside ? frame : frame - sidebar;
  const max = Math.min(SIDE_PANEL.max, Math.floor(room / 2), room - SIDE_PANEL.contentMin);
  return {aside, max: Math.max(SIDE_PANEL.min, max)};
}

/** Each frame's sidebar as last measured: a drag, or a refused write, leaves the saved width behind. */
const lastShown = new WeakMap<Element, number>();

/** The sidebar's open width, read live; while it is out of the tree, the last one seen, then the saved one. */
function openSidebarWidth(frame: Element | null | undefined): number {
  if (!frame) return SIDEBAR_DEFAULT_WIDTH;
  const shown = frame.querySelector<HTMLElement>('#sidebar [data-resizable-content]')?.offsetWidth;
  if (shown) {
    lastShown.set(frame, shown);
    return shown;
  }
  const seen = lastShown.get(frame);
  if (seen) return seen;
  try {
    return Number(localStorage.getItem('prumo:sidebar:width')) || SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

/**
 * The widths of the shell around `slot`, measured live. `sidebar` is what the
 * person's sidebar takes when it is out, 0 when they keep it closed.
 */
export function useShellWidths(
  slot: HTMLElement | null,
  {sidebarKept, sidebarShown}: {sidebarKept: boolean; sidebarShown: boolean},
): {frame: number; sidebar: number} {
  // Stable for React's sake: it re-subscribes when the sidebar's element comes or goes.
  const subscribe = useCallback(
    (onChange: () => void) => {
      const frame = slot?.parentElement;
      if (!frame) return () => {};
      const observer = new ResizeObserver(onChange);
      observer.observe(frame);
      const sidebar = sidebarShown ? frame.querySelector('#sidebar') : null;
      if (sidebar) observer.observe(sidebar);
      window.addEventListener('resize', onChange);
      return () => {
        observer.disconnect();
        window.removeEventListener('resize', onChange);
      };
    },
    [slot, sidebarShown],
  );
  const frame = useSyncExternalStore(subscribe, () => slot?.parentElement?.clientWidth ?? 0);
  const sidebar = useSyncExternalStore(subscribe, () =>
    sidebarKept ? openSidebarWidth(slot?.parentElement) : 0,
  );
  return {frame, sidebar};
}
