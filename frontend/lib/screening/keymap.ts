import {prefixBefore} from '@/hooks/useKeyboardShortcuts';
import {singleKeysOn} from '@/lib/singleKeys';

/**
 * The full-text keyboard: a keydown becomes one action, or `null` to let the
 * key through, as every key is while single keys are off or after `G`. Escape
 * is not mapped: the reasons dialog closes itself.
 *
 * 1 includes; 2 or E arm the reason list (a reason is required); armed, 1–9
 * picks a reason. not_retrieved has no key.
 */
export type ScreeningKeyAction =
  | {kind: 'decide'; decision: 'include'}
  | {kind: 'open_reasons'}
  | {kind: 'reason'; index: number}
  | null;

interface KeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])')) return true;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

export function screeningKeyAction(event: KeyEventLike, armed: boolean): ScreeningKeyAction {
  if (prefixBefore(event) !== null || !singleKeysOn()) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || isTextTarget(event.target)) return null;
  if (armed) {
    return /^[1-9]$/.test(event.key) ? {kind: 'reason', index: Number(event.key) - 1} : null;
  }
  if (event.key === '1') return {kind: 'decide', decision: 'include'};
  return ['2', 'e', 'E'].includes(event.key) ? {kind: 'open_reasons'} : null;
}
