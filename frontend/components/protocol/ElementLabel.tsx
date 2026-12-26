import {Label} from '@/components/ui/label';
import type {SlotKey} from '@/lib/protocol/fields';
import {cn} from '@/lib/utils';

const LETTER: Record<SlotKey, string> = {
  population: 'P',
  index_models: 'I',
  comparator_models: 'C',
  outcomes: 'O',
  timing: 'T',
  setting_and_intended_use: 'S',
};

/** PCC's two names share a letter; the colour stays the slot's. */
const PCC = new Set(['Concept', 'Context']);

/** Whole class names, so Tailwind sees them. Timing and setting are not PICO: they stay grey. */
const CHIP: Record<SlotKey, string> = {
  population: 'bg-pico-population/10 text-pico-population',
  index_models: 'bg-pico-index/10 text-pico-index',
  comparator_models: 'bg-pico-comparator/10 text-pico-comparator',
  outcomes: 'bg-pico-outcomes/10 text-pico-outcomes',
  timing: 'bg-muted text-foreground',
  setting_and_intended_use: 'bg-muted text-foreground',
};

/**
 * The name of one block. A PICOTS element (`slot`) is led by its letter in a chip, coloured for the
 * four PICO elements; a block that is not an element (general criteria, study designs) has no letter,
 * and keeps the chip's width empty so its text sits where an element's text does.
 * Without `htmlFor` it names a group, not a control.
 */
export function ElementLabel({slot, label, htmlFor}: {slot?: SlotKey; label: string; htmlFor?: string}) {
  return (
    <span className="inline-flex items-center gap-2">
      {slot ? (
        <span
          aria-hidden="true"
          className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold', CHIP[slot])}
        >
          {PCC.has(label) ? 'C' : LETTER[slot]}
        </span>
      ) : (
        <span aria-hidden="true" className="size-5 shrink-0" />
      )}
      {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <span className="text-[13px] font-medium text-foreground">{label}</span>}
    </span>
  );
}
