import {useId, type ReactNode} from 'react';

import {FieldHint} from '@/components/patterns/FieldHint';
import {FIELD_LABEL} from '@/components/ui/typography';
import {cn} from '@/lib/utils';

/** A container query on SettingsPage's body, not a viewport breakpoint: the
 *  body sits beside a 224px rail. Shared with SettingsActions. */
export const SETTINGS_ROW_GRID = 'grid gap-x-3 gap-y-1 py-1 @[36rem]/settings:grid-cols-[10rem_minmax(0,1fr)] @[36rem]/settings:items-start';

export interface SettingsRowA11y {
  describedBy: string | undefined;
}

interface SettingsRowProps {
  label: string;
  /** The control's id. Omit for a row with no control (read-only text). */
  htmlFor?: string;
  hint?: string;
  required?: boolean;
  /** Plain validation text. react-hook-form rows put FormMessage in the value cell instead. */
  error?: string;
  /** A hinted or errored row uses the render-prop and puts `describedBy` on
   *  the control (or on FormControl). Never cloneElement: the child is often
   *  not the control. */
  children: ReactNode | ((a11y: SettingsRowA11y) => ReactNode);
}

export function SettingsRow({label, htmlFor, hint, required, error, children}: SettingsRowProps) {
  const generatedId = useId();
  const baseId = htmlFor ?? generatedId;
  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={SETTINGS_ROW_GRID}>
      {/* Left-aligned at the top of its cell: `min-h-8` is the compact control's
          height, so the label centres on the first line of the field however
          tall the field grows. */}
      <div className={cn('flex min-w-0 items-center gap-1 @[36rem]/settings:min-h-8', hint && '[@media(pointer:coarse)]:min-h-11')}>
        <label htmlFor={htmlFor} className={FIELD_LABEL}>
          {label}
        </label>
        {/* Siblings of the label, never inside it: they must not join the control's name. */}
        {required ? <span aria-hidden="true" className="text-[13px] text-destructive">*</span> : null}
        {hint ? <FieldHint label={label} hint={hint} /> : null}
      </div>
      {/* A row with no control (read-only text) centres its value on the label's line. */}
      <div className={cn('min-w-0', !htmlFor && '@[36rem]/settings:grid @[36rem]/settings:min-h-8 @[36rem]/settings:content-center')}>
        {typeof children === 'function' ? children({describedBy}) : children}
        {hint ? <span id={hintId} className="sr-only">{hint}</span> : null}
        {error ? <p id={errorId} className="mt-1 text-xs text-destructive">{error}</p> : null}
      </div>
    </div>
  );
}
