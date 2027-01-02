import {AlertTriangle} from 'lucide-react';

import {t} from '@/lib/copy';

/**
 * Presentational atoms shared by the Configuration surface's two views of
 * the same section — the outline rail and the grid's header row. They must
 * stay pixel-identical (the rail is a map of the grid), so they live here
 * rather than being written twice.
 */

/**
 * `hasDescription` marker. A drawn 5px disc, not a `●` glyph: the glyph
 * inherits the row's line-height, so it renders as a ~12x20px box that
 * pushes the neighbouring count away from the label and rides the text
 * baseline instead of the row's optical centre.
 */
export function DescriptionDot() {
  return <span aria-hidden className="size-[5px] shrink-0 rounded-full bg-primary/70" />;
}

/** On a question or a section whose last change the server does not hold. */
export function NotSavedMark() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-normal text-destructive">
      <AlertTriangle className="size-3" aria-hidden />
      {t('templateConfig', 'changeNotSavedMark')}
    </span>
  );
}
