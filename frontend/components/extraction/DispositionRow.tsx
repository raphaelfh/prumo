/**
 * ADR-0016 disposition chip row — the ONE control that records a coded
 * "no value, on purpose" answer, shared by the extraction form (`FieldInput`)
 * and the consensus override editor (`ConsensusOverrideEditor`).
 *
 * It was two hand-kept copies until PR #729 taught the `allows_no_information`
 * gate to one of them and PR #731 had to retrofit the other, so the rule, the
 * `{value: null, absent_reason}` envelope and the chip styling now live here
 * once. All three codes are per-field opt-ins and render only where the field
 * enables them; `no_information` defaults ON (migration 0062) because it was
 * universal before the flag existed, and is turned off where the answer set
 * already carries the concept as a value — PROBAST+AI's "NI", where rendering
 * both would give one answer two encodings and read as a consensus divergence.
 * Toggling the active chip clears back to unresolved.
 */
import { Check } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { absentReasonLabel } from '@/lib/extraction/absentReasonLabel';
import { offersNotReported } from '@/lib/extraction/notReported';
import { valueAbsentReason } from '@/lib/extraction/valueSemantics';
import { cn } from '@/lib/utils';
import { t } from '@/lib/copy';

/** The three ADR-0016 opt-in flags. Absent `allows_no_information` ⇒ ON. */
export interface DispositionRowField {
  allows_no_information?: boolean;
  allows_not_applicable?: boolean;
  allows_not_evaluated?: boolean;
  /** A scale with its own "Unclear" is not offered "Not reported" as well. */
  allowed_values?: unknown;
}

export interface DispositionRowProps {
  field: DispositionRowField;
  /** Form-shaped value — the active marker is read from it. */
  value: unknown;
  /** Emits `''` to clear, or `{value: null, absent_reason: <code>}` to set. */
  onChange: (value: unknown) => void;
  disabled?: boolean;
  /** Nobody can answer here: no chips, only the recorded marker, in words. */
  readOnly?: boolean;
  /**
   * Wording for the active state (trailing hint + the active chip's tooltip).
   * Defaults to the extraction form's phrasing; consensus overrides it because
   * there the marker is published as the consensus value.
   */
  activeHint?: string;
}

const DISPOSITIONS = [
  { code: 'no_information', flag: 'allows_no_information', label: 'dispositionNoInformation', hint: 'dispositionNoInformationHint' },
  { code: 'not_applicable', flag: 'allows_not_applicable', label: 'dispositionNotApplicable', hint: 'dispositionNotApplicableHint' },
  { code: 'not_evaluated', flag: 'allows_not_evaluated', label: 'dispositionNotEvaluated', hint: 'dispositionNotEvaluatedHint' },
] as const;

export function DispositionRow({
  field,
  value,
  onChange,
  disabled,
  readOnly,
  activeHint,
}: DispositionRowProps) {
  const activeReason = valueAbsentReason(value);
  const activeText = activeHint ?? t('extraction', 'dispositionActiveHint');
  const offered = DISPOSITIONS.filter(({ code, flag }) =>
    // A recorded marker keeps its chip, so it can always be cleared.
    code === activeReason || (code === 'no_information' ? offersNotReported(field) : field[flag]),
  );

  if (!activeReason && (readOnly || offered.length === 0)) return null;

  const hint = activeReason ? <span className="text-[11px] text-muted-foreground">{activeText}</span> : null;

  if (readOnly) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-success" data-disposition-control>
        <Check className="h-3 w-3" aria-hidden="true" />
        {absentReasonLabel(value)}
        {hint}
      </p>
    );
  }

  const setDisposition = (code: string) =>
    onChange(activeReason === code ? '' : { value: null, absent_reason: code });

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-disposition-control>
      {offered.map((d) => {
        const active = activeReason === d.code;
        return (
          <Tooltip key={d.code}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => setDisposition(d.code)}
                className={cn('gap-1', active && 'border-success text-success ring-1 ring-inset ring-success hover:text-success')}
              >
                {active ? <Check className="h-3 w-3" /> : null}
                {t('extraction', d.label)}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>{active ? activeText : t('extraction', d.hint)}</p>
            </TooltipContent>
          </Tooltip>
        );
      })}
      {hint}
    </div>
  );
}
