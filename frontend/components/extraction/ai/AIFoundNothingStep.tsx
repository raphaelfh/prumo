/**
 * "AI found nothing: 3": how many questions this person still has to look up by
 * hand, and the way to the next one, by mouse or by keyboard from any control.
 * Where the next one is, the form's own "next gap" decides.
 */
import {SearchX} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useRunEditability} from '@/components/runs/RunEditabilityContext';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';

export function AIFoundNothingStep({count, onStep}: {count: number; onStep: () => void}) {
  const {readOnly} = useRunEditability();
  const waiting = !readOnly && count > 0;
  useKeyboardShortcuts({
    enabled: waiting,
    bindings: [{type: 'chord', key: 'Enter', mod: true, shift: true, handler: onStep}],
  });
  if (!waiting) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="xs" variant="ghost" className="shrink-0 gap-1" onClick={onStep}>
          <SearchX strokeWidth={1.5} />
          {t('extraction', 'aiFoundNothingCount').replace('{{n}}', String(count))}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-2">
        {t('extraction', 'aiFoundNothingNext')}
        <KbdBadge keys={['mod', 'shift', '↵']} />
      </TooltipContent>
    </Tooltip>
  );
}
