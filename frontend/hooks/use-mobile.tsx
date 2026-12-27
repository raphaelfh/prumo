import * as React from "react";

/** Below Tailwind sm (640px): use card list instead of table */
const NARROW_BREAKPOINT = 640;

// matchMedia is an external store; useSyncExternalStore reads it without
// the mount-effect setState the previous implementation needed.
function useMediaQuery(query: string): boolean {
  // kept: useSyncExternalStore re-subscribes whenever `subscribe` changes
  // identity — that stability is a React API contract, not a perf detail,
  // so it stays explicit instead of relying on compiler output.
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query],
  );
  return React.useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}


/**
 * True when viewport is below Tailwind sm (640px).
 * Use for switching table vs card list in responsive list views.
 */
export function useIsNarrow() {
  return useMediaQuery(`(max-width: ${NARROW_BREAKPOINT - 1}px)`);
}

/**
 * True on a phone in EITHER orientation: narrow, or touch with a short viewport
 * (a phone on its side). A layout that mounts a different tree on a phone keys on
 * this, so turning the phone does not remount it and drop an unsaved edit.
 */
export function useIsPhone() {
  return useMediaQuery(`(max-width: ${NARROW_BREAKPOINT - 1}px), (max-height: 500px) and (pointer: coarse)`);
}

/** Under 800px, or a phone on its side: the side panel covers the page instead of docking. */
export function useIsPanelCover() {
  return useMediaQuery("(max-width: 799px), (max-height: 500px) and (pointer: coarse)");
}

/** Tailwind lg (1024px). Below it the docked split is not viable and the
 *  articles panel falls back to an overlay sheet. */
const DESKTOP_BREAKPOINT = 1024;

/** True when the viewport is below Tailwind lg (1024px). */
export function useIsBelowDesktop() {
  return !useMediaQuery(`(min-width: ${DESKTOP_BREAKPOINT}px)`);
}

/** True when the person asked for less motion: what only feeds a transition is skipped. */
export function usePrefersReducedMotion() {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

/** True on a coarse primary pointer (touch). Radix tooltips do not open on
 *  tap, so FieldHint swaps its tooltip for a popover there. */
export function useIsCoarsePointer() {
  return useMediaQuery("(pointer: coarse)");
}
