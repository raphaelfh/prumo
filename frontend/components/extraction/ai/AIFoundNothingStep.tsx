/**
 * "AI found nothing: 3": how many questions this person still has to look up by
 * hand, and the way through them, by mouse or by keyboard from any control.
 */
import {useState} from 'react';
import {SearchX} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useRunEditability} from '@/components/runs/RunEditabilityContext';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import type {Coord} from '@/lib/runs/coord';

interface FoundNothingQuestion extends Coord {
  /** `needsLookAfterAI` for this question. */
  needsLook: boolean;
}

interface AIFoundNothingStepProps<Q extends FoundNothingQuestion> {
  /** Every question of the form, in the order it is read. */
  questions: Q[];
  /** The question the reader is on, where the form knows it. */
  current?: Coord | null;
  onStep: (question: Q) => void;
}

export function AIFoundNothingStep<Q extends FoundNothingQuestion>({questions, current, onStep}: AIFoundNothingStepProps<Q>) {
  const [last, setLast] = useState<Coord | null>(null);
  const {readOnly} = useRunEditability();
  const waiting = readOnly ? [] : questions.filter((q) => q.needsLook);
  const from = current ?? last;
  const at = from ? questions.findIndex((q) => q.instanceId === from.instanceId && q.fieldId === from.fieldId) : -1;
  const next = waiting.find((q) => questions.indexOf(q) > at) ?? waiting[0];
  const step = () => {
    if (!next) return;
    setLast(next);
    onStep(next);
  };
  useKeyboardShortcuts({
    enabled: waiting.length > 0,
    bindings: [{type: 'chord', key: 'Enter', mod: true, shift: true, handler: step}],
  });
  if (!next) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="xs" variant="ghost" className="shrink-0 gap-1" onClick={step}>
          <SearchX strokeWidth={1.5} />
          {t('extraction', 'aiFoundNothingCount').replace('{{n}}', String(waiting.length))}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-2">
        {t('extraction', 'aiFoundNothingNext')}
        <KbdBadge keys={['mod', 'shift', '↵']} />
      </TooltipContent>
    </Tooltip>
  );
}
