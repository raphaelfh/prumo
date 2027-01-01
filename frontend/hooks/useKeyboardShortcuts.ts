/**
 * Generic keyboard shortcut hook with input/dialog guards.
 * See docs/superpowers/design-system/sidebar-and-panels.md §7.
 */
import {useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {useViewActive} from '@/contexts/ViewActiveContext';
import {modifierKey} from '@/lib/platform';
import {isSingleKey, singleKeysOn} from '@/lib/singleKeys';

type ChordBinding = {
  type: 'chord';
  key: string;
  /** Match the physical key (`e.code`) instead of `e.key`: Shift+\ reports `e.key === '|'`. */
  code?: string;
  mod?: boolean;
  shift?: boolean;
  handler: () => void;
  /** Fire while typing in a field. Defaults to `mod`: a mod chord types nothing, a bare key would. */
  allowInInputs?: boolean;
  /** Fire while a dialog is open — for a binding that operates that dialog, like a palette's own toggle. */
  allowInDialogs?: boolean;
  /** Leave the key to a focused button or link: a bare Enter there is its click. */
  yieldToControls?: boolean;
  /** Leave the key to the side panel while it has the focus or covers the page. */
  yieldToPanel?: boolean;
  /** A held key does nothing. */
  ignoreRepeat?: boolean;
  /** Asked at the press: false leaves the key to the browser and to the other bindings. */
  when?: () => boolean;
};

type SequenceBinding = {
  type: 'sequence';
  prefix: string;
  key: string;
  handler: () => void;
};

export type Binding = ChordBinding | SequenceBinding;

interface UseKeyboardShortcutsOptions {
  bindings: Binding[];
  /** A view that is kept but hidden never listens, whatever this says. */
  enabled: boolean;
}

const SEQUENCE_TIMEOUT_MS = 1500;

/**
 * The prefix (`G`) that waits for its letter: one for the window, because the
 * shell and the page each mount this hook and hear the same keys.
 */
let waiting: {prefix: string; until: number} | null = null;
/** The key that ended the last wait: every other listener is told the same about it. */
let ended: {event: object; prefix: string} | null = null;
let mountedHooks = 0;

/**
 * The prefix `event` follows, or null. The first listener to ask ends the
 * wait, so a keydown listener asks before it does anything else. The prefix
 * itself, held or pressed again, goes on waiting.
 */
export function prefixBefore(event: {key: string}): string | null {
  if (ended?.event === event) return ended.prefix;
  if (!waiting || event.key.toLowerCase() === waiting.prefix) return null;
  const {prefix, until} = waiting;
  waiting = null;
  if (performance.now() >= until) return null;
  ended = {event, prefix};
  return prefix;
}

/** A closed Select/listbox trigger types too: a bare letter is its typeahead. */
export function isTypingTarget(e: KeyboardEvent): boolean {
  return e.composedPath().some(target => target instanceof HTMLElement && (
    target.matches('input:not([type="range"]), textarea, select, [role="combobox"], [aria-haspopup="listbox"]') || target.isContentEditable ||
    !!target.closest('[contenteditable]:not([contenteditable="false"])')
  ));
}

/** The field whose last key was text, until the focus or the pointer goes somewhere else. */
let typedIn: EventTarget | null = null;

function noteTyping(e: KeyboardEvent): void {
  if (isTypingTarget(e)) typedIn = e.key.length === 1 ? e.composedPath()[0] : null;
}
function endTyping(): void {
  typedIn = null;
}

/** The field left the page under somebody who goes on typing: what they type is text, no shortcut. */
function typesIntoNothing(): boolean {
  return typedIn instanceof Node && !typedIn.isConnected;
}

function isControlTarget(e: KeyboardEvent): boolean {
  return e.composedPath().some((target) => target instanceof HTMLElement && target.matches('button, a[href]'));
}

function isSidePanelTarget(e: KeyboardEvent): boolean {
  const focused = e.composedPath().some((target) => target instanceof HTMLElement && target.id.startsWith('side-panel:'));
  // `SidePanel` makes the page behind it inert while it covers it.
  return focused || document.querySelector('main[inert]') !== null;
}

/** For a button that must act once per press: the browser clicks a focused button at each repeat of a held Enter. */
export function refuseHeldEnter(event: ReactKeyboardEvent): void {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

const OPEN_OVERLAY_SELECTOR =
  'dialog[open], :is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]):not([hidden]):not([data-state="closed"])';

/**
 * A confirm is a dialog too: Radix AlertDialog renders `role="alertdialog"`.
 * `own`: an element inside the caller's own overlay; an overlay holding it
 * does not count.
 */
export function isDialogOpen(own?: Element | null): boolean {
  if (!own) return !!document.querySelector(OPEN_OVERLAY_SELECTOR);
  return Array.from(document.querySelectorAll(OPEN_OVERLAY_SELECTOR)).some((overlay) => !overlay.contains(own));
}

export function useKeyboardShortcuts({
  bindings,
  enabled,
}: UseKeyboardShortcutsOptions): void {
  const active = useViewActive();
  const listening = enabled && active;
  // Latest-bindings mirror for the keydown listener; written in an effect
  // (refs must not be written during render).
  const bindingsRef = useRef(bindings);
  useEffect(() => {
    bindingsRef.current = bindings;
  }, [bindings]);

  useEffect(() => {
    if (!listening) return;
    const modProp = modifierKey();
    const isModActive = (e: KeyboardEvent) => (e as unknown as Record<string, boolean>)[modProp] === true;

    /**
     * Runs the first mod (or bare) chord the event matches; true once one matched.
     * Match first, guard dialogs last: `isDialogOpen` queries the whole document,
     * and most keystrokes — typing in a form above all — match no binding.
     */
    function runChord(e: KeyboardEvent, mod: boolean): boolean {
      if (isModActive(e) !== mod) return false;
      // A bare chord is an unmodified key, whichever platform the modifier is.
      if (!mod && (e.metaKey || e.ctrlKey || e.altKey)) return false;
      const key = e.key.toLowerCase();
      for (const b of bindingsRef.current) {
        if (b.type !== 'chord' || !!b.mod !== mod) continue;
        if (b.code ? e.code !== b.code : key !== b.key.toLowerCase()) continue;
        if (!!b.shift !== e.shiftKey) continue;
        // Mod chords bypass the input guard unless they opt out.
        if (!(b.allowInInputs ?? mod) && isTypingTarget(e)) continue;
        if (b.yieldToControls && isControlTarget(e)) continue;
        if (b.yieldToPanel && isSidePanelTarget(e)) continue;
        if (b.when && !b.when()) continue;
        if (!b.allowInDialogs && isDialogOpen()) return true;
        e.preventDefault();
        if (!(b.ignoreRepeat && e.repeat)) b.handler();
        return true;
      }
      return false;
    }

    function runSequence(e: KeyboardEvent, prefix: string) {
      if (e.shiftKey || isTypingTarget(e)) return;
      const key = e.key.toLowerCase();
      for (const b of bindingsRef.current) {
        if (b.type !== 'sequence' || b.prefix.toLowerCase() !== prefix || b.key.toLowerCase() !== key) continue;
        if (isDialogOpen()) return;
        e.preventDefault();
        b.handler();
        return;
      }
    }

    // A mod chord outranks the focused control, so it claims its key in the
    // capture phase, before React dispatches: Radix primitives skip a
    // defaultPrevented key, and a focused Select trigger opens on ⌘↵ otherwise
    // (its open keys ignore modifiers).
    function onKeyDownCapture(e: KeyboardEvent) {
      noteTyping(e);
      runChord(e, true);
    }

    // A bare key is the focused control's first — Escape closes the innermost
    // Radix layer only while it is not defaultPrevented — so bare chords and
    // sequences match in the bubble phase, after it.
    function onKeyDown(e: KeyboardEvent) {
      const prefix = prefixBefore(e);
      if (e.defaultPrevented || (typesIntoNothing() && e.key !== 'Escape')) return;
      const single = isSingleKey(e);
      if (single && !singleKeysOn()) return;
      // A single key after a prefix belongs to the sequence, bound or not.
      if (single && prefix !== null) {
        runSequence(e, prefix);
        return;
      }
      if (runChord(e, false)) return;

      // Start a sequence if any binding uses this prefix: never inside inputs, nor under a dialog.
      if (!single || e.shiftKey || isTypingTarget(e)) return;
      const key = e.key.toLowerCase();
      const startsSeq = bindingsRef.current.some((b) => b.type === 'sequence' && b.prefix.toLowerCase() === key);
      if (startsSeq && !isDialogOpen()) waiting = {prefix: key, until: performance.now() + SEQUENCE_TIMEOUT_MS};
    }

    window.addEventListener('keydown', onKeyDownCapture, {capture: true});
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focusin', endTyping);
    window.addEventListener('pointerdown', endTyping, {capture: true});
    mountedHooks += 1;
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, {capture: true});
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focusin', endTyping);
      window.removeEventListener('pointerdown', endTyping, {capture: true});
      mountedHooks -= 1;
      if (mountedHooks > 0) return;
      waiting = null;
      typedIn = null;
    };
  }, [listening]);
}
