/**
 * The line of the AI match: what it says of the records kept so far, and a manager's slider. A moved
 * slider is stored by its button, not at each step: every line set by hand is a sentence in Methods.
 */
import {useId, useState} from 'react';
import {flushSync} from 'react-dom';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import type {ScreeningAiLineRead} from '@/services/screeningAiService';

/** Where the slider starts while there is no line. */
const MIDDLE = 50;

interface LineControlProps {
  line: ScreeningAiLineRead;
  /** A manager, while the AI's reading holds. */
  canSet: boolean;
  /** False while the reading waits for its own button: there is one at a time. */
  canStart?: boolean;
  isSaving: boolean;
  /** Null: back to the suggested one. */
  onSet: (value: number | null) => void;
}

function lineText({value, by_hand: byHand, kept, kept_above: above}: ScreeningAiLineRead): string {
  if (value === null) return t('screeningAi', 'lineNone');
  if (above !== null) return fill(t('screeningAi', 'lineKept'), {above: count(above), kept: count(kept)});
  return byHand ? t('screeningAi', 'lineByHand') : '';
}

export function LineControl({line, canSet, canStart = true, isSaving, onSet}: LineControlProps) {
  const id = useId();
  const focusSlider = () => document.getElementById(id)?.focus();
  /** Where the slider was moved to and not stored, with the line it was moved from. */
  const [moved, setMoved] = useState<{from: number | null; to: number} | null>(null);
  // Another line since, stored here or by a colleague: the slider is there.
  const draft = moved && moved.from === line.value ? moved.to : null;
  const isMoved = draft !== null && draft !== line.value;
  const shown = draft ?? line.value;
  const hasSlider = canSet && shown !== null;

  const press = (value: number | null) => {
    if (isSaving) return;
    // The button goes away: the focus stays on the line.
    focusSlider();
    onSet(value);
  };

  let step = null;
  if (canSet && shown === null) {
    step = canStart && {
      label: t('screeningAi', 'lineStart'),
      run: () => {
        flushSync(() => setMoved({from: null, to: MIDDLE}));
        focusSlider();
      },
    };
  } else if (canSet && isMoved) {
    step = {label: fill(t('screeningAi', 'lineSet'), {n: draft}), run: () => press(draft)};
  } else if (canSet && line.by_hand) {
    step = {
      label:
        line.suggested === null
          ? t('screeningAi', 'lineRemove')
          : fill(t('screeningAi', 'lineBack'), {n: line.suggested}),
      run: () => press(null),
    };
  }

  return (
    <div className="flex flex-col items-start gap-1 text-[13px]">
      {shown !== null && (
        <div className="flex w-full items-center gap-3 [@media(pointer:coarse)]:min-h-11">
          <label htmlFor={hasSlider ? id : undefined} className="text-foreground">
            {t('screeningAi', 'line')}
          </label>
          {hasSlider && (
            <input
              id={id}
              type="range"
              min={0}
              max={100}
              step={1}
              value={shown}
              aria-valuetext={String(shown)}
              aria-describedby={`${id}-about`}
              onChange={(event) => setMoved({from: line.value, to: Number(event.target.value)})}
              className="h-6 min-w-0 flex-1 rounded-md accent-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:h-11"
            />
          )}
          <span className="w-7 text-right font-medium tabular-nums text-foreground">{shown}</span>
        </div>
      )}
      <p id={`${id}-about`} className="text-foreground empty:hidden">
        {lineText(line)}
      </p>
      {step && (
        <Button type="button" variant="outline" size="xs" aria-disabled={isSaving} onClick={step.run}>
          {step.label}
        </Button>
      )}
    </div>
  );
}
