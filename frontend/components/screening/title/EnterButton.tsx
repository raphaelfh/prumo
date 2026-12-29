/** The one button of a page. Enter presses it, unless a control or the panel has the key. */
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {refuseHeldEnter, useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';

interface EnterButtonProps {
  label: string;
  onPress: () => void;
  className?: string;
}

export function EnterButton({label, onPress, className}: EnterButtonProps) {
  useKeyboardShortcuts({
    enabled: true,
    bindings: [
      {type: 'chord', key: 'Enter', yieldToControls: true, yieldToPanel: true, ignoreRepeat: true, handler: onPress},
    ],
  });
  return (
    <Button type="button" className={className} onKeyDown={refuseHeldEnter} onClick={onPress}>
      {label}
      <KbdBadge keys={['Enter']} className="border-primary-foreground/40 bg-transparent text-primary-foreground" />
    </Button>
  );
}
