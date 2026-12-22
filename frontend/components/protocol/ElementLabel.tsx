import {Label} from '@/components/ui/label';
import type {SlotKey} from '@/lib/protocol/fields';

/** The six PICOTS elements, and the two blocks that carry the same weight: general criteria and study designs. */
type ElementKey = SlotKey | 'general' | 'designs';

const LETTER: Record<ElementKey, string> = {
  population: 'P',
  index_models: 'I',
  comparator_models: 'C',
  outcomes: 'O',
  timing: 'T',
  setting_and_intended_use: 'S',
  general: 'G',
  designs: 'D',
};

/** The name of one element, led by its letter in a neutral chip. Without `htmlFor` it names a block, not a control. */
export function ElementLabel({slot, label, htmlFor}: {slot: ElementKey; label: string; htmlFor?: string}) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-semibold text-foreground"
      >
        {LETTER[slot]}
      </span>
      {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <span className="text-[13px] font-medium text-foreground">{label}</span>}
    </span>
  );
}
