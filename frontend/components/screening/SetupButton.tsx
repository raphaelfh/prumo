/**
 * Setup in the app header, on every view of Screening. What it opens depends on who holds the
 * view's panel, so the view says whether it is open and what a press does.
 */
import {SlidersHorizontal} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {t} from '@/lib/copy';

export function SetupButton({open, onToggle}: {open: boolean; onToggle: () => void}) {
  useSetHeaderActions(
    // Folds first of the bar's controls: to an icon, and under 360 to the panel's own menu.
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={open}
      onClick={onToggle}
      className="shrink-0 gap-1.5 @max-[22.5rem]/headerbar:hidden"
    >
      <SlidersHorizontal strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only not-[@media(pointer:coarse)]:@[67rem]/headerbar:not-sr-only @[71rem]/headerbar:not-sr-only">{t('navigation', 'setup')}</span>
    </Button>,
  );
  return null;
}
