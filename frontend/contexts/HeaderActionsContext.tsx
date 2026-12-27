/**
 * Generic slots a PAGE can fill in the shell without the shell ever learning
 * what that page is: one action in the header, the way back from where it is,
 * drawn in place of the breadcrumb, the page's panel toggle, which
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

import {useViewActive} from '@/contexts/ViewActiveContext';

type SlotSetter<T = ReactNode> = (value: T) => void;

/** The way back from a page inside a section: the name of the place it goes to. */
export interface HeaderBack {
  label: string;
  onBack: () => void;
}

// Two contexts per slot on purpose: a page only WRITES. If it also subscribed to the value,
// every write would re-render it, and a fresh element per render would write again, forever.
const HeaderActionsValue = createContext<ReactNode>(null);
const HeaderActionsSetter = createContext<SlotSetter | null>(null);
const HeaderBackValue = createContext<HeaderBack | null>(null);
const HeaderBackSetter = createContext<SlotSetter<HeaderBack | null> | null>(null);
const PanelToggleValue = createContext<ReactNode>(null);
const PanelToggleSetter = createContext<SlotSetter | null>(null);
const SidePanelSlotValue = createContext<HTMLElement | null>(null);
const SidePanelSlotSetter = createContext<((element: HTMLElement | null) => void) | null>(null);
const SidePanelDockedValue = createContext(false);
const SidePanelDockedSetter = createContext<((docked: boolean) => void) | null>(null);

export function HeaderActionsProvider({children}: {children: ReactNode}) {
  const [actions, setActions] = useState<ReactNode>(null);
  const [back, setBack] = useState<HeaderBack | null>(null);
  const [panelToggle, setPanelToggle] = useState<ReactNode>(null);
  const [sidePanelSlot, setSidePanelSlot] = useState<HTMLElement | null>(null);
  const [sidePanelDocked, setSidePanelDocked] = useState(false);
  return (
    <HeaderActionsSetter.Provider value={setActions}>
      <HeaderBackSetter.Provider value={setBack}>
        <PanelToggleSetter.Provider value={setPanelToggle}>
          <SidePanelSlotSetter.Provider value={setSidePanelSlot}>
            <SidePanelDockedSetter.Provider value={setSidePanelDocked}>
              <HeaderActionsValue.Provider value={actions}>
                <HeaderBackValue.Provider value={back}>
                  <PanelToggleValue.Provider value={panelToggle}>
                    <SidePanelSlotValue.Provider value={sidePanelSlot}>
                      <SidePanelDockedValue.Provider value={sidePanelDocked}>{children}</SidePanelDockedValue.Provider>
                    </SidePanelSlotValue.Provider>
                  </PanelToggleValue.Provider>
                </HeaderBackValue.Provider>
              </HeaderActionsValue.Provider>
            </SidePanelDockedSetter.Provider>
          </SidePanelSlotSetter.Provider>
        </PanelToggleSetter.Provider>
      </HeaderBackSetter.Provider>
    </HeaderActionsSetter.Provider>
  );
}

/** A view kept but hidden leaves the slot to the one on screen: every cleanup of a commit runs before its effects. */
function useFillSlot<T>(setSlot: SlotSetter<T | null> | null, value: T | null): void {
  const active = useViewActive();
  useEffect(() => {
    if (!setSlot || !active) return;
    setSlot(value);
    return () => setSlot(null);
  }, [setSlot, value, active]);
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

/** Breadcrumb-side: the way back a page has provided, or null. */
export function useHeaderBack(): HeaderBack | null {
  return useContext(HeaderBackValue);
}

/** Page-side: show a way back in place of the breadcrumb while mounted. */
export function useSetHeaderBack(back: HeaderBack | null): void {
  useFillSlot(useContext(HeaderBackSetter), back);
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
  const active = useViewActive();
  useLayoutEffect(() => {
    if (!setDocked || !active) return;
    setDocked(docked);
    return () => setDocked(false);
  }, [setDocked, docked, active]);
}
