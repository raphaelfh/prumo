import {AiMark, FieldError} from '@/components/protocol/FieldNotes';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {fieldId, REVIEW_PHASES, type ProtocolFieldKey} from '@/lib/protocol/fields';

const PHASE_LABELS = {
  pilot: 'stagePilot',
  searching: 'stageSearching',
  screening: 'stageScreening',
  extraction: 'stageExtraction',
  rob: 'stageRob',
  synthesis: 'stageSynthesis',
} as const;

const STATES = [
  ['not_started', 'stageNotStarted'],
  ['started', 'stageStarted'],
  ['completed', 'stageCompleted'],
] as const;

/** The review stage: six phases, each Not started, Started or Completed. The whole record is one value. */
export function StageField({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const {value, setValue, aiDraft, error} = useProtocolField<Record<string, string>>(doc, fieldKey);
  const canEdit = doc.ledger.read.can_edit;
  const id = fieldId(fieldKey);
  return (
    <fieldset className="space-y-2">
      <legend className="flex items-baseline gap-2 text-[13px] font-medium text-foreground">
        {t('protocolFields', 'reviewStageLabel')}
        {aiDraft && <AiMark id={id} />}
      </legend>
      <div className="space-y-1.5">
        {REVIEW_PHASES.map((phase, index) => {
          const state = value[phase] ?? 'not_started';
          const known = STATES.some(([option]) => option === state);
          const selectId = index === 0 ? id : `${id}-${phase}`;
          return (
            <div key={phase} className="grid items-center gap-1.5 @[32rem]/section:grid-cols-[1fr_10rem] @[32rem]/section:gap-3">
              <Label htmlFor={selectId} className="font-normal">
                {t('protocol', PHASE_LABELS[phase])}
              </Label>
              <Select value={state} disabled={!canEdit} onValueChange={(next) => setValue({...value, [phase]: next})}>
                <SelectTrigger id={selectId} size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATES.map(([option, copy]) => (
                    <SelectItem key={option} value={option}>
                      {t('protocol', copy)}
                    </SelectItem>
                  ))}
                  {!known && <SelectItem value={state}>{state}</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          );
        })}
      </div>
      <FieldError id={id} message={error} />
    </fieldset>
  );
}
