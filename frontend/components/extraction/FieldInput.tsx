/**
 * Universal extraction field input
 *
 * One question: its text, the editor for its type (`FieldValueEditor`), the
 * "no value, on purpose" chips and what the AI found.
 *
 * @component
 */

import {memo, useState} from 'react';
import {Label} from '@/components/ui/label';
import {AlertCircle, History} from 'lucide-react';
import {IconButton} from '@/components/patterns/IconButton';
import {cn} from '@/lib/utils';
import type {ExtractionField} from '@/types/extraction';
import type {AISuggestion, AISuggestionHistoryItem} from '@/hooks/extraction/ai/useAISuggestions';
import {AISuggestionDisplay, type AISuggestionReviewBinding} from './ai/AISuggestionDisplay';
import {AISuggestionReviewPopover} from './ai/AISuggestionReviewPopover';
import {FieldValueEditor} from './FieldValueEditor';
import {DispositionRow} from './DispositionRow';
import {isEmptyValue} from '@/lib/ai-extraction/valueParser';
import {isSuggestionPending} from '@/lib/ai-extraction/suggestionUtils';
import {questionHelp} from '@/lib/extraction/questionHelp';
import {valueAbsentReason} from '@/lib/extraction/valueSemantics';
import {useJustUpdatedValue} from '@/hooks/extraction/useJustUpdatedValue';
import {useRunEditability} from '@/components/runs/RunEditabilityContext';
import {t} from '@/lib/copy';
import {answerText} from '@/lib/runs/answerText';
import {coordKey} from '@/lib/runs/coord';
import {questionRowId} from '@/lib/runs/questionRow';
import {PublishedBefore} from '@/components/runs/PublishedBefore';
import {RefusedAnswer} from '@/components/runs/RefusedAnswer';

// =================== INTERFACES ===================

interface FieldInputProps {
  field: ExtractionField;
  instanceId: string;
  value: any;
  onChange: (value: any) => void;
  projectId: string;
  aiSuggestion?: AISuggestion;
  onAcceptAI?: () => void;
  onRejectAI?: () => void;
  getSuggestionsHistory?: (instanceId: string, fieldId: string) => Promise<AISuggestionHistoryItem[]>;
  /**
   * Select a specific AI version by proposal id (drilled verbatim from the
   * hook; FieldInput binds the coord). Powers the review popover's version
   * switching; a null value records an explicit "no information" selection.
   */
  selectSuggestion?: (
    instanceId: string,
    fieldId: string,
    proposalRecordId: string,
    value: unknown,
    confidence: number,
  ) => void | Promise<void>;
  disabled?: boolean;
  /** The AI answered other questions of this run and was not asked this one (`aiNotRunOn`). */
  aiNotRun?: boolean;
  /** Threaded to the review popover's generation dialog so it can lazily fetch
   *  the stored article markdown the prompt was built from (the prompt also
   *  carries block refs, which that view omits). */
  articleId?: string;
}

/** The whole answer, wrapped and with its line breaks. A marker is DispositionRow's to say. */
function ReadOnlyAnswer({ field, value }: { field: ExtractionField; value: unknown }) {
  if (valueAbsentReason(value) !== null) return null;
  const text = answerText(value, field);
  return (
    <div
      role="group"
      aria-label={field.label}
      className={cn('text-sm whitespace-pre-wrap wrap-anywhere', text === null && 'text-muted-foreground')}
    >
      {text ?? t('extraction', 'fieldNotAnswered')}
    </div>
  );
}

// =================== COMPONENT ===================

export function FieldInput(props: FieldInputProps) {
  const { field, instanceId, value, onChange, disabled, aiSuggestion, onAcceptAI, onRejectAI, getSuggestionsHistory, selectSuggestion, aiNotRun, articleId } = props;
  // Read-only run (published/consensus/pending): the answer is text, not a box,
  // and there is no disposition to press; the actionable AI chrome (badge + inline
  // accept/reject strip) hides — the History popover stays as audit trail.
  const { readOnly } = useRunEditability();
  const [validationError, setValidationError] = useState<string | null>(null);
  // Briefly highlights this field when its value was just updated (e.g. by an
  // AI extraction refresh) so the user sees what changed without having to
  // hunt the page for newly-populated cells.
  const justUpdated = useJustUpdatedValue(coordKey(instanceId, field.id));

  const help = questionHelp(field.label, field.description);

    // Fixed comfortable spacing
  const containerPadding = 'py-2.5';
  const gap = 'gap-x-3.5 gap-y-1';

    // Display value logic:
    // - Local state value always has priority (manual or AI-accepted)
    // - If there is accepted suggestion and no manual value, show suggestion value
  const hasAIPending = aiSuggestion ? isSuggestionPending(aiSuggestion) : false;
  const hasAIAccepted = aiSuggestion ? aiSuggestion.status === 'accepted' : false;

    // Helper to normalize values for comparison
  const normalizeValueForComparison = (val: any): any => {
    if (val === null || val === undefined) return null;
    if (typeof val === 'object' && 'value' in val) {
      return { value: val.value, unit: val.unit || null };
    }
    return val;
  };

    // Distinguish manual value from AI-accepted:
    // - If accepted suggestion and current value equals suggestion value, NOT manual
    // - If current value differs from accepted suggestion, manual (user edited)
    // - If no accepted suggestion, any non-empty value is considered manual
  const aiAcceptedValue = hasAIAccepted && aiSuggestion?.value !== null && aiSuggestion?.value !== undefined 
    ? aiSuggestion.value 
    : null;

    // More robust value comparison (handles objects and arrays)
  const isValueEqualToAccepted = aiAcceptedValue !== null && 
    JSON.stringify(normalizeValueForComparison(value)) === JSON.stringify(normalizeValueForComparison(aiAcceptedValue));

    // If field has value but it's not equal to accepted, it's manual
    // If no accepted suggestion, field value is considered manual
  const hasManualValue = !isEmptyValue(value) && (!hasAIAccepted || !isValueEqualToAccepted);

    // A required field the reviewer has not answered yet. `isEmptyValue` is the
    // shared oracle `computeProgress` counts with, so this accent and
    // the rail's "N required left" can never disagree — and a resolved ADR-0016
    // marker reads as answered, so recording "Not reported" quiets the field.
    // Suppressed on read-only runs: a fill-completion CTA is noise on a published
    // view (same rule the nav rail footer already applies).
  const pendingRequired = field.is_required && isEmptyValue(value) && !readOnly;

  const handleChange = (newValue: any) => {
    setValidationError(field.is_required && isEmptyValue(newValue) ? t('extraction', 'fieldRequired') : null);
    onChange(newValue);
  };

  // ADR-0016 disposition control — the chips, their per-field gating and the
  // marker envelope all live in the shared DispositionRow. Setting a marker
  // clears any validation error (the coordinate is resolved); clearing one
  // leaves the error alone, exactly as before.
  const handleDisposition = (next: unknown) => {
    if (valueAbsentReason(next) !== null) setValidationError(null);
    onChange(next);
  };

    // Render input by type — delegated to the shared, AI-chrome-free editor
    // (FieldValueEditor) so the consensus override can reuse the exact same
    // per-type inputs. This component keeps the AI badges, disposition row,
    // validation, and read-only gating around it.
  const renderInput = () => readOnly ? <ReadOnlyAnswer field={field} value={value} /> : (
    <FieldValueEditor
      field={field}
      // The form value, and ONLY the form value: falling back to an accepted
      // suggestion made a cleared field keep showing its old answer, and left no
      // way to pick that same option again.
      value={value}
      onChange={handleChange}
      disabled={disabled}
      inputClassName={cn(
        // The empty box itself carries the accent, so the eye lands on the thing
        // to type into — not just on the row gutter. A real validation error
        // outranks it (listed last so tailwind-merge keeps the destructive border).
        pendingRequired && 'border-warning/70 bg-warning/5',
        validationError && 'border-destructive',
      )}
      textAccentClassName={cn(hasAIPending && 'border-ai/60 bg-ai/5')}
    />
  );

    // Determine whether to show suggestion display below input
    // Show if:
    // - Suggestion exists (pending, accepted or rejected) AND
    // - For PENDING: always show (even if field has value)
    // - For ACCEPTED: show if current value equals accepted (not manually edited)
    // - For REJECTED: show to allow revert
  const shouldShowSuggestion = aiSuggestion && (
      // Always show pending suggestions
    aiSuggestion.status === 'pending' ||
    // Show accepted if value is still equal (not manually edited)
    (aiSuggestion.status === 'accepted' && !hasManualValue) ||
    // Show rejected to allow revert
    aiSuggestion.status === 'rejected'
  );

  // One binding for the AI review popover (its props minus `trigger`), shared by
  // the History-icon trigger and the inline suggestion strip so the two entry
  // points to the same coord can't drift. align='end' opens it left of the
  // right-edge trigger, clear of the PDF/markdown viewer.
  const reviewBinding: AISuggestionReviewBinding | undefined =
    getSuggestionsHistory && aiSuggestion
      ? {
          instanceId,
          fieldId: field.id,
          getHistory: getSuggestionsHistory,
          selectedProposalId: aiSuggestion.id,
          onSelect: (proposalRecordId, selectedValue, selectedConfidence) =>
            selectSuggestion?.(instanceId, field.id, proposalRecordId, selectedValue, selectedConfidence),
          onClear: onRejectAI,
          align: 'end',
          // So the version-history popover resolves a select/multiselect CODE
          // to its human label, same as the inline card.
          fieldType: field.field_type,
          allowedValues: field.allowed_values,
          articleId,
        }
      : undefined;

  return (
      <div
          id={questionRowId({instanceId, fieldId: field.id})}
          tabIndex={-1}
          data-just-updated={justUpdated || undefined}
          data-field-row
          data-pending-required={pendingRequired || undefined}
          className={cn(
            // Label over input, or beside it where the section itself is wide
            // enough to leave the input room: with the article open it is not.
            'grid grid-cols-1 @lg:grid-cols-[minmax(0,232px)_1fr] items-start',
            'border-b border-border/40 last:border-b-0 transition-colors',
            'outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            // Left gutter reserved on EVERY row (transparent when answered), so
            // marking a row pending tints the rail instead of shifting the whole
            // form sideways as fields get filled in.
            'border-l-2 border-l-transparent pl-2',
            pendingRequired && 'border-l-warning bg-warning/5',
            justUpdated && "field-just-updated",
            gap,
            containerPadding
          )}>

      {/* Left column: Label + Description */}
      <div className="space-y-1">
        <Label className="text-sm font-medium flex items-center gap-2">
          {field.label}
          {field.is_required && <span className="text-destructive ml-1">*</span>}
        </Label>
        {help && <p className="text-xs text-muted-foreground leading-relaxed">{help}</p>}
      </div>
      
      {/* Coluna direita: Input */}
              <div className="space-y-2 min-w-0">
                  {/* Input with badge + history on the right */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex-1 min-w-0">
            {renderInput()}
          </div>
          
          <div className="flex items-center gap-1 shrink-0">
              {/* Single AI trigger: review + select past versions, see how each
                  was generated, locate evidence, or clear. Replaces the old
                  split history + details popovers. */}
            {reviewBinding && (
              <AISuggestionReviewPopover
                {...reviewBinding}
                trigger={
                  <IconButton
                    label={t('extraction', 'reviewTitle')}
                    icon={<History />}
                  />
                }
              />
            )}
          </div>
        </div>

                  {/* Disposition control (ADR-0016) — the shared chip row, also
                      used by the consensus override editor. */}
        <DispositionRow
          field={field}
          value={value}
          onChange={handleDisposition}
          disabled={disabled}
          readOnly={readOnly}
        />
        <RefusedAnswer instanceId={instanceId} field={field} />
        <PublishedBefore instanceId={instanceId} field={field} />

                  {/* Suggested value + accept/reject buttons below input — only
                      when no manual value, and never on read-only runs (a
                      published view offers no pending decisions to act on). */}
        {!readOnly && shouldShowSuggestion && (
          <AISuggestionDisplay
            suggestion={aiSuggestion}
            onAccept={onAcceptAI}
            onReject={onRejectAI}
            // Same review surface as the History icon (shared binding): clicking
            // the inline value/confidence opens the version history + provenance.
            review={reviewBinding}
            // Render a select/multiselect CODE as its human label on the card.
            fieldType={field.field_type}
            allowedValues={field.allowed_values}
          />
        )}

        {!readOnly && aiNotRun && !aiSuggestion && (
          <p className="text-xs text-muted-foreground">{t('extraction', 'aiNotRun')}</p>
        )}

        {/* Validation error */}
        {validationError && (
          <p className="text-xs text-destructive flex items-center gap-1">
            <AlertCircle className="h-3 w-3" />
            {validationError}
          </p>
        )}
      </div>
    </div>
  );
}

// kept: custom comparator — compiler does not replicate arePropsEqual
export default memo(FieldInput, (prevProps, nextProps) => {
    // Optimized comparison: only props that affect THIS field
  const aiSuggestionChanged = prevProps.aiSuggestion?.id !== nextProps.aiSuggestion?.id ||
                                prevProps.aiSuggestion?.status !== nextProps.aiSuggestion?.status;

  return (
    prevProps.field.id === nextProps.field.id &&
    prevProps.instanceId === nextProps.instanceId &&
    prevProps.value === nextProps.value &&
    prevProps.disabled === nextProps.disabled &&
    prevProps.aiNotRun === nextProps.aiNotRun &&
    !aiSuggestionChanged // Re-render when suggestion changes (status or ID)
  );
});

