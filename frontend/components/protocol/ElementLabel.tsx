import {Label} from '@/components/ui/label';
import type {SlotKey} from '@/lib/protocol/fields';

const LETTER: Record<SlotKey, string> = {
  population: 'P',
  index_models: 'I',
  comparator_models: 'C',
  outcomes: 'O',
  timing: 'T',
  setting_and_intended_use: 'S',
};

/**
 * The name of one block. A PICOTS element (`slot`) is led by its letter in a neutral chip; a block
 * that is not an element (general criteria, study designs) has no letter, and keeps the chip's width empty so its text sits where an element's text does.
 * Without `htmlFor` it names a group, not a control.
 */
export function ElementLabel({slot, label, htmlFor}: {slot?: SlotKey; label: string; htmlFor?: string}) {
  return (
    <span className="inline-flex items-center gap-2">
      {slot ? (
        <span
          aria-hidden="true"
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-semibold text-foreground"
        >
          {LETTER[slot]}
        </span>
      ) : (
        <span aria-hidden="true" className="size-5 shrink-0" />
      )}
      {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <span className="text-[13px] font-medium text-foreground">{label}</span>}
    </span>
  );
}
