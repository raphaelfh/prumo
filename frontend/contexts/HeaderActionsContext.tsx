/**
 * Generic slots a PAGE can fill in the shell without the shell ever learning
 * what that page is: one action in the header, the page's panel toggle, which
 * the shell draws pinned at the top right corner, and the place its right panel
 * is portalled into (`components/layout/SidePanel`).
 *
 * Topbar is global — it renders on every route — so a page-specific control
 * cannot be wired in as a prop without coupling the shell to that one
 * feature; the next feature would add another branch. Instead the provider
 * (mounted once, above both the shell chrome and the routed page content in
 * `AppShell`) holds each node as state; a `useSet…` hook lets a page fill a
 * slot for as long as it stays mounted and clears it on unmount, and the
 * chrome reads it directly via the matching `use…` hook — never as a prop
 * handed down from a memoized ancestor, which is the documented React
 * Compiler hazard for subscriptions like this one.
 */
import {createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode} from 'react';

type SlotSetter = (node: ReactNode) => void;

// Two contexts per slot on purpose: a page only WRITES. If it also subscribed to the value,
// every write would re-render it, and a fresh element per render would write again, forever.
const HeaderActionsValue = createContext<ReactNode>(null);
const HeaderActionsSetter = createContext<SlotSetter | null>(null);
const PanelToggleValue = createContext<ReactNode>(null);
const PanelToggleSetter = createContext<SlotSetter | null>(null);
const SidePanelSlotValue = createContext<HTMLElement | null>(null);
const SidePanelSlotSetter = createContext<((element: HTMLElement | null) => void) | null>(null);
const SidePanelDockedValue = createContext(false);
const SidePanelDockedSetter = createContext<((docked: boolean) => void) | null>(null);

export function HeaderActionsProvider({children}: {children: ReactNode}) {
  const [actions, setActions] = useState<ReactNode>(null);
  const [panelToggle, setPanelToggle] = useState<ReactNode>(null);
  const [sidePanelSlot, setSidePanelSlot] = useState<HTMLElement | null>(null);
  const [sidePanelDocked, setSidePanelDocked] = useState(false);
  return (
    <HeaderActionsSetter.Provider value={setActions}>
      <PanelToggleSetter.Provider value={setPanelToggle}>
        <SidePanelSlotSetter.Provider value={setSidePanelSlot}>
          <SidePanelDockedSetter.Provider value={setSidePanelDocked}>
            <HeaderActionsValue.Provider value={actions}>
              <PanelToggleValue.Provider value={panelToggle}>
                <SidePanelSlotValue.Provider value={sidePanelSlot}>
                  <SidePanelDockedValue.Provider value={sidePanelDocked}>{children}</SidePanelDockedValue.Provider>
                </SidePanelSlotValue.Provider>
              </PanelToggleValue.Provider>
            </HeaderActionsValue.Provider>
          </SidePanelDockedSetter.Provider>
        </SidePanelSlotSetter.Provider>
      </PanelToggleSetter.Provider>
    </HeaderActionsSetter.Provider>
  );
}

function useFillSlot(setSlot: SlotSetter | null, node: ReactNode): void {
  useEffect(() => {
    if (!setSlot) return;
    setSlot(node);
    return () => setSlot(null);
  }, [setSlot, node]);
}

/** Topbar-side: the action node a page has provided, or null. */
export function useHeaderActions(): ReactNode {
  return useContext(HeaderActionsValue);
}

/**
 * Page-side: fill the Topbar's header-actions slot for as long as the
 * calling component is mounted. Clears itself on unmount so navigating away
 * never leaves a stale action in the header.
 */
export function useSetHeaderActions(actions: ReactNode): void {
  useFillSlot(useContext(HeaderActionsSetter), actions);
}

/** Shell-side: the panel toggle a page has provided, or null. */
export function usePanelToggle(): ReactNode {
  return useContext(PanelToggleValue);
}

/** Page-side: fill the panel-toggle slot while mounted. No provider: does nothing. */
export function useSetPanelToggle(toggle: ReactNode): void {
  useFillSlot(useContext(PanelToggleSetter), toggle);
}

/** Shell-side: the callback ref of the element a page's right panel goes into. */
export function useSidePanelSlotRef(): ((element: HTMLElement | null) => void) | undefined {
  return useContext(SidePanelSlotSetter) ?? undefined;
}

/** Page-side: that element, or null outside the shell. */
export function useSidePanelSlot(): HTMLElement | null {
  return useContext(SidePanelSlotValue);
}

/** Shell-side: true while a docked panel lies under the pinned right toggle. */
export function useSidePanelDocked(): boolean {
  return useContext(SidePanelDockedValue);
}

/** Page-side: say so while mounted. */
export function useSetSidePanelDocked(docked: boolean): void {
  const setDocked = useContext(SidePanelDockedSetter);
  useLayoutEffect(() => {
    if (!setDocked) return;
    setDocked(docked);
    return () => setDocked(false);
  }, [setDocked, docked]);
}
