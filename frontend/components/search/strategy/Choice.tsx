/**
 * A text to be picked by a button. A button holds one line at a fixed height, so a
 * longer text stands whole beside a short one: two that begin alike must not read
 * the same, also on a touch screen, where no tooltip helps.
 */
import type {ReactNode} from 'react';

/** What a button shows whole on a phone, its verb included. */
const FITS = 36;

/** What the button shows, and its name where that no longer says which text it picks. */
interface Face {
  children: ReactNode;
  'aria-label'?: string;
}

interface ChoiceProps {
  text: string;
  /** What the button of a short text says. */
  compact: string;
  /** The verb alone, on the button beside a long text. */
  short: string;
  /** The accessible name of that button. */
  name: string;
  children: (face: Face) => ReactNode;
}

export function Choice({text, compact, short, name, children}: ChoiceProps) {
  if (compact.length <= FITS) return children({children: <span className="truncate">{compact}</span>});
  return (
    <div className="flex w-full min-w-0 items-start gap-2 py-1">
      <span className="min-w-0 flex-1 text-foreground wrap-anywhere">{text}</span>
      {children({children: short, 'aria-label': name})}
    </div>
  );
}
