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

/** The name of one PICOTS element, led by its letter in a neutral chip. The server's label is the name. */
export function ElementLabel({slot, label, htmlFor}: {slot: SlotKey; label: string; htmlFor: string}) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-semibold text-foreground"
      >
        {LETTER[slot]}
      </span>
      <Label htmlFor={htmlFor}>{label}</Label>
    </span>
  );
}
