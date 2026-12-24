import {useEffect, useRef} from 'react';

import {AiMark, describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {COARSE_HIT} from '@/components/ui/touch';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {fieldId, fieldLabel} from '@/lib/protocol/fields';
import {announcesFrames, isUnconfirmed, offersType} from '@/lib/protocol/frames';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

/** The review type: its line, whether anybody chose it, and what choosing another one changes. */
export function ReviewTypeField({doc}: {doc: ProtocolDocumentApi}) {
  const {value, setValue, aiDraft, error} = useProtocolField<string | null>(doc, 'review_type');
  const read = doc.ledger.read;
  const {labels, can_edit: canEdit} = read;
  const id = fieldId('review_type');
  const current = value ?? '';
  const saved = read.document.review_type ?? '';
  const changed = current !== saved;
  const unconfirmed = !changed && isUnconfirmed(read);

  const types = (Object.keys(REVIEW_TYPES) as ReviewType[]).filter(
    // A stored type keeps its name, whatever the API offers.
    (type) => type === current || type === saved || offersType(read, type),
  );
  const line = Object.hasOwn(REVIEW_TYPES, current) ? t('reviewTypes', REVIEW_TYPES[current as ReviewType].line) : undefined;
  const hintId = line ? `${id}-hint` : undefined;
  const unconfirmedId = unconfirmed ? `${id}-unconfirmed` : undefined;

  const onSaveId = changed && announcesFrames(read) ? `${id}-on-save` : undefined;

  const trigger = useRef<HTMLButtonElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // The button is disabled while the confirm runs, and gone after it: focus goes back to it when
  // the confirm failed, else to the field. Somebody who has moved on meanwhile is left there.
  useEffect(() => {
    if (doc.saving || !refocus.current) return;
    refocus.current = false;
    const focused = document.activeElement;
    if (focused === document.body || focused === button.current) (button.current ?? trigger.current)?.focus();
  }, [doc.saving]);
  const confirm = () => {
    refocus.current = true;
    void doc.confirmType();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <Label htmlFor={id}>{fieldLabel('review_type', labels)}</Label>
        {aiDraft && <AiMark id={id} />}
      </div>
      <Select value={current} disabled={!canEdit} onValueChange={setValue}>
        <SelectTrigger
          ref={trigger}
          id={id}
          size="sm"
          className={`relative ${COARSE_HIT}`}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={[describedBy(id, aiDraft, error), hintId, unconfirmedId, onSaveId].filter(Boolean).join(' ') || undefined}
        >
          <SelectValue placeholder={canEdit ? t('protocolFields', 'reviewTypeAsk') : t('protocol', 'notSpecified')} />
        </SelectTrigger>
        {/* Never wider than the room there is: a line wraps on a phone. */}
        <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
          {types.map((type) => (
            <SelectItem key={type} value={type} hint={t('reviewTypes', REVIEW_TYPES[type].line)}>
              {REVIEW_TYPES[type].label}
            </SelectItem>
          ))}
          {current !== '' && !Object.hasOwn(REVIEW_TYPES, current) && <SelectItem value={current}>{current}</SelectItem>}
        </SelectContent>
      </Select>
      {hintId && (
        <p id={hintId} className="text-[13px] text-muted-foreground">
          {line}
        </p>
      )}
      {unconfirmed && (
        <div className="flex flex-wrap items-center gap-2">
          <p id={unconfirmedId} className="text-[13px] text-foreground">
            {t('protocolFrames', 'unconfirmed')}
          </p>
          {canEdit && (
            <Button
              ref={button}
              type="button"
              variant="outline"
              size="sm"
              disabled={doc.saving}
              // The visible word first, then what it confirms.
              aria-label={`${t('protocolFrames', 'confirm')} ${REVIEW_TYPES[saved as ReviewType]?.label ?? saved}`}
              onClick={confirm}
            >
              {t('protocolFrames', 'confirm')}
            </Button>
          )}
        </div>
      )}
      {onSaveId && (
        <p id={onSaveId} className="text-[13px] text-muted-foreground">
          {t('protocolFrames', 'typeOnSave')}
        </p>
      )}
      <FieldError id={id} message={error} />
    </div>
  );
}
