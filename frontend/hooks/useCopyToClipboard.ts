/**
 * useCopyToClipboard — copy text and flash a "copied" state for `resetMs`.
 *
 * The clipboard-with-checkmark idiom (copy → show a check → revert after ~2s)
 * was duplicated across the AI-suggestion surfaces (provenance prompt, cited
 * evidence). This is the single home for it.
 *
 * A rejected write (permission denied, insecure context, no Clipboard API) is
 * never silent: the hook raises the app's error toast (`common.copyFailed`) and
 * `copy` resolves `false`, so every consumer reports failure the same way and
 * none can flash "Copied". The IO lives in `writeClipboard` (returns an
 * `ErrorResult`), so no try/finally sits in the hook body — the React Compiler
 * bans that.
 */

import {useEffect, useState} from 'react';
import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {toResult} from '@/lib/error-utils';

export interface UseCopyToClipboardResult {
  /** True for `resetMs` after the last successful copy; never flips on failure. */
  copied: boolean;
  /** Write `text` to the clipboard. Resolves `true` on success; on failure toasts and resolves `false`. */
  copy: (text: string) => Promise<boolean>;
}

function writeClipboard(text: string) {
  return toResult(() => navigator.clipboard.writeText(text), 'useCopyToClipboard.writeClipboard');
}

export function useCopyToClipboard(resetMs = 2000): UseCopyToClipboardResult {
  // A new object for each copy, so that the last one restarts the time.
  const [lastCopy, setLastCopy] = useState<object | null>(null);

  useEffect(() => {
    if (!lastCopy) return;
    const timer = setTimeout(() => setLastCopy(null), resetMs);
    return () => clearTimeout(timer);
  }, [lastCopy, resetMs]);

  const copy = async (text: string) => {
    const result = await writeClipboard(text);
    if (!result.ok) {
      toast.error(t('common', 'copyFailed'));
      return false;
    }
    setLastCopy({});
    return true;
  };

  return {copied: lastCopy !== null, copy};
}
