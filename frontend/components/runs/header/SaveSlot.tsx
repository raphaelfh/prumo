import { useEffect, useState } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { t } from '@/lib/copy';
import type { SaveState } from '@/hooks/runs';

const SAVED_VISIBLE_MS = 2000;
const FADE_MS = 300;

/**
 * Subtle, transient save indicator that lives by the title:
 *  - "Saving…" while a write is in flight,
 *  - a brief "✓ Saved" that stays for SAVED_VISIBLE_MS then fades to opacity-0
 *    (kept mounted through the FADE_MS transition so it really fades),
 *  - "Not saved" persists (red), with a button that tries again while trying can help. The button
 *    stays, at one size, until a save works, also while the next try waits or runs.
 */
export function SaveSlot({ state, failing, lastSavedAt, hidden, onRetry }: { state: SaveState; failing: boolean; lastSavedAt: Date | null; hidden?: boolean; onRetry?: () => void }) {
  // The "Saved" pill is keyed by the timestamp of the save it represents, so a
  // NEW save restarts the show→fade→gone lifecycle.
  const savedKey = state === 'saved' && lastSavedAt ? lastSavedAt.getTime() : null;
  const [shownKey, setShownKey] = useState<number | null>(null);
  const [phase, setPhase] = useState<'shown' | 'fading' | 'gone'>('gone');

  // Render-phase restart when a new save lands (the adjust-state-on-prop-change
  // pattern — not an effect, so no cascading-render). Guarded by the key
  // comparison so it runs once per new save and then stabilises.
  if (savedKey !== null && savedKey !== shownKey) {
    setShownKey(savedKey);
    setPhase('shown');
  }

  // Timer-only effect: every setState here runs inside a setTimeout callback,
  // never synchronously. Cleared in cleanup (no try/finally — React Compiler).
  useEffect(() => {
    if (shownKey === null) return;
    const fadeAt = setTimeout(() => setPhase('fading'), SAVED_VISIBLE_MS);
    const hideAt = setTimeout(() => setPhase('gone'), SAVED_VISIBLE_MS + FADE_MS);
    return () => {
      clearTimeout(fadeAt);
      clearTimeout(hideAt);
    };
  }, [shownKey]);

  if (hidden) return null;
  const saving = state === 'saving';
  const failed = failing && !saving;
  const retry = failing ? onRetry : undefined;
  const showSaved = !saving && !failed && savedKey !== null && phase !== 'gone';
  // Nothing to show: idle, or a Saved that has already faded out.
  if (!saving && !failed && !showSaved) return null;

  const label = saving ? t('runs', 'saving') : failed ? t('runs', 'saveFailed') : t('runs', 'saved');
  const status = (
    <span
      role="status"
      aria-live={failed ? 'assertive' : 'polite'}
      className={cn(
        'flex items-center gap-1 whitespace-nowrap text-[11px] transition-opacity duration-300',
        failed ? 'text-destructive' : 'text-muted-foreground',
        showSaved && phase === 'fading' ? 'opacity-0' : 'opacity-100',
      )}
      title={lastSavedAt ? lastSavedAt.toLocaleTimeString() : undefined}
    >
      {/* Distinct glyph per state so the non-color cue survives the label fold:
          alert (failed) vs. neutral pulsing dot (saving) vs. check (saved). */}
      {failed ? (
        <AlertCircle className="h-3 w-3 text-destructive" strokeWidth={1.5} aria-hidden="true" />
      ) : saving ? (
        <span className={cn('h-1.5 w-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse', retry && 'mx-[3px]')} aria-hidden="true" />
      ) : (
        <Check className="h-3 w-3 text-success" strokeWidth={1.5} aria-hidden="true" />
      )}
      {/* Compact tier (phone): keep only the status glyph; the word collapses to
          sr-only below 34rem. Kept at 34rem (not pushed wider) so the "Not
          saved" WORD stays visible on tablet/mid widths — the aria-live region
          is the only other failure signal and (being conditionally mounted) is an
          unreliable SR announcement, so the visible word must not fold early.
          Beside "Try again", which tells it too, it folds below 64rem. */}
      <span className={cn('whitespace-nowrap sr-only', retry ? '@[64rem]/headerbar:not-sr-only' : '@[34rem]/headerbar:not-sr-only')}>{label}</span>
    </span>
  );
  if (!retry) return status;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {status}
      <Button type="button" size="xs" variant="outline" onClick={retry}>
        {t('runs', 'saveRetry')}
      </Button>
    </span>
  );
}
