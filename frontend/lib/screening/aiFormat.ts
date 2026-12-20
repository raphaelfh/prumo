/** Formatting for the AI calibration figures, shared by the report and the AI-use statement. */
import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

type CalibrationFigure = components['schemas']['CalibrationFigure'];

/** `0.8` -> `80.0%`. */
export function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** `95% interval 37.6% to 96.4%`. */
export function formatInterval({low, high}: CalibrationFigure): string {
  return t('screeningAi', 'intervalLabel').replace('{{low}}', pct(low)).replace('{{high}}', pct(high));
}
