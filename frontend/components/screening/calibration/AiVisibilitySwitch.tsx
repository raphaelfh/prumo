/**
 * The one-way switch that shows AI suggestions to reviewers. Turning it on asks first and says it
 * cannot be undone; once on it is disabled and shows since when (the server refuses turning it off,
 * and records decisions made afterwards as made with the suggestion visible).
 */
import {useId, useState} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Switch} from '@/components/ui/switch';
import {useSetAiVisibility} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {screeningErrorMessage} from '@/lib/screening/errors';
import type {ScreeningAiStateRead} from '@/services/screeningService';

export function AiVisibilitySwitch({projectId, state}: {projectId: string; state: ScreeningAiStateRead}) {
  const setVisibility = useSetAiVisibility(projectId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const switchId = useId();
  const hintId = useId();
  const on = state.ai_visible;
  // The server stamps `ai_visible_since` on the first flip, so "on" always has a date.
  const hint = !on
    ? t('screeningAi', 'visibleHint')
    : state.ai_visible_since
      ? t('screeningAi', 'visibleOnSince').replace('{{date}}', formatCalendarDate(state.ai_visible_since))
      : null;

  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <Switch
          id={switchId}
          checked={on}
          disabled={on || setVisibility.isPending}
          aria-describedby={hintId}
          onCheckedChange={(next) => {
            if (next) setConfirmOpen(true);
          }}
        />
        <label htmlFor={switchId} className="text-sm font-medium text-foreground">
          {t('screeningAi', 'visibleLabel')}
        </label>
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {setVisibility.error && (
        <p role="alert" className="text-[13px] text-destructive">
          {screeningErrorMessage(setVisibility.error)}
        </p>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('screeningAi', 'visibleConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('screeningAi', 'visibleConfirmBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('screeningAi', 'dialogCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => setVisibility.mutate(true)}>
              {t('screeningAi', 'visibleConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
