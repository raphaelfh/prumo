/**
 * A question's details. Every control saves the moment it is left or changed,
 * like the grid cells beside it, and the surface's Undo takes it back; there is
 * nothing to remember to save. The value shown is always the panel's: what
 * waits for the server, or was refused by it, is already in `field`.
 *
 * A change of type on a question with answers is not blocked here: the
 * Publish review lists it and asks for a confirmation.
 */
import {ChevronRight, Sparkles} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import type {FieldSave} from '@/stores/templateSaves';
import type {ExtractionFieldUpdate} from '@/types/extraction';

import {AllowedUnitsList} from '../dialogs/AllowedUnitsList';
import {AllowedValuesList} from '../dialogs/AllowedValuesList';
import {AnalysisRoleControl} from './AnalysisRoleControl';
import {typeChangeUpdates} from './fieldEdits';
import {Label} from './inspectorShared';
import {
  FIELD_TYPE_OPTIONS,
  hasNoOptions,
  isChoiceType,
  type GridField,
  type GridSection,
  type MoveTargetSection,
} from './templateTree';
import {useCommitText} from './useCommitText';

/** What a deep link into the pane puts the cursor on. */
export type InspectorFocusTarget = 'ai' | 'options' | 'analysis';

export interface FieldPaneActions {
  /** Saves only the columns given. */
  onSaveField: (field: GridField, updates: ExtractionFieldUpdate) => void;
  /** Checked first: two questions of a section never share a technical name. */
  onRenameKey: (field: GridField, key: string) => void;
  /** A move is an action of its own, with its own Undo. */
  onMoveField: (field: GridField, toSectionId: string) => void;
  onRetrySave: (save: FieldSave) => void;
  onUndoSave: (save: FieldSave) => void;
}

const SELECT_CLASS =
  'h-7 w-full rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';
const HINT_CLASS = 'mt-[3px] text-[11px] text-muted-foreground';

const orNull = (text: string): string | null => (text === '' ? null : text);

function SwitchRow({
  id,
  label,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border bg-background px-2 py-1.5">
      <label htmlFor={id} className={checked ? '' : 'text-muted-foreground'}>
        {label}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

/** What the server refused, and the two ways out of it. */
function RefusedSave({
  save,
  onRetry,
  onUndo,
}: {
  save: FieldSave;
  onRetry: () => void;
  onUndo: () => void;
}) {
  return (
    <div
      role="alert"
      // Stays in sight while the pane scrolls: an opaque base under the tint.
      className="sticky top-0 z-10 mt-2 rounded-md bg-card text-[12px]"
    >
      <div className="space-y-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5">
        <p>
          {t('templateConfig', 'changeNotSavedBody').replace('{{reason}}', save.reason ?? '')}
        </p>
        <div className="flex gap-1.5">
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            {t('templateConfig', 'changeTryAgain')}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onUndo}>
            {t('templateConfig', 'changeUndo')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function FieldInspectorForm({
  field,
  owningSection,
  sections,
  refused,
  moveDisabled,
  focusTarget,
  onSaveField,
  onRenameKey,
  onMoveField,
  onRetrySave,
  onUndoSave,
}: FieldPaneActions & {
  field: GridField;
  owningSection: GridSection | null;
  sections: MoveTargetSection[];
  /** This question's edits the server refused. */
  refused: readonly FieldSave[];
  moveDisabled: boolean;
  focusTarget: InspectorFocusTarget | null;
}) {
  const save = (updates: ExtractionFieldUpdate) => onSaveField(field, updates);

  const label = useCommitText(field.label, (next) => save({label: next}), {required: true});
  const key = useCommitText(field.key, (next) => onRenameKey(field, next), {required: true});
  const otherLabel = useCommitText(field.otherLabel ?? '', (next) =>
    save({other_label: orNull(next)}),
  );
  const otherPlaceholder = useCommitText(field.otherPlaceholder ?? '', (next) =>
    save({other_placeholder: orNull(next)}),
  );
  const aiInstruction = useCommitText(field.aiInstruction ?? '', (next) =>
    save({llm_description: orNull(next)}),
  );
  const description = useCommitText(field.description ?? '', (next) =>
    save({description: orNull(next)}),
  );

  return (
    <>
      <strong className="block truncate">{field.label}</strong>
      <p className={HINT_CLASS}>{t('templateConfig', 'inspectorSavesAsYouGo')}</p>
      {refused.map((failed) => (
        <RefusedSave
          key={failed.id}
          save={failed}
          onRetry={() => onRetrySave(failed)}
          onUndo={() => onUndoSave(failed)}
        />
      ))}

      <Label htmlFor="inspector-field-label">{t('extraction', 'inspectorLabelLabel')}</Label>
      <Input
        id="inspector-field-label"
        {...label}
        maxLength={100}
        className="h-7 text-[13px]"
      />

      {owningSection && (
        <>
          <Label htmlFor="inspector-field-section">
            {t('extraction', 'inspectorSectionLabel')}
          </Label>
          <select
            id="inspector-field-section"
            value={owningSection.id}
            onChange={(e) => onMoveField(field, e.target.value)}
            disabled={moveDisabled}
            className={SELECT_CLASS}
          >
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {`${'\u00A0\u00A0'.repeat(s.depth)}${s.label}`}
              </option>
            ))}
          </select>
        </>
      )}

      <Label htmlFor="inspector-field-type">{t('extraction', 'inspectorTypeLabel')}</Label>
      {/* Native select on purpose: dense, fully keyboard-accessible, and
          the only Radix-free way to keep this form drivable in jsdom. */}
      <select
        id="inspector-field-type"
        value={field.fieldType}
        onChange={(e) => save(typeChangeUpdates(e.target.value))}
        className={SELECT_CLASS}
      >
        {FIELD_TYPE_OPTIONS.map(({value, copyKey}) => (
          <option key={value} value={value}>
            {t('extraction', copyKey)}
          </option>
        ))}
      </select>
      <p className={HINT_CLASS}>{t('extraction', 'inspectorTypeChangeHint')}</p>

      {field.fieldType === 'number' && (
        <>
          <Label>{t('extraction', 'inspectorUnitsLabel')}</Label>
          <AllowedUnitsList
            values={field.allowedUnits ?? []}
            onChange={(units) =>
              // The first unit is the one reviewers start with.
              save({allowed_units: units.length > 0 ? units : null, unit: units[0] ?? null})
            }
          />
        </>
      )}

      <Label htmlFor="inspector-field-required">
        {t('extraction', 'inspectorRequiredLabel')}
      </Label>
      <div className="flex items-center justify-between rounded-md border bg-background px-2 py-1.5">
        <span className={field.isRequired ? '' : 'text-muted-foreground'}>
          {t('extraction', field.isRequired ? 'inspectorRequiredYes' : 'inspectorRequiredNo')}
        </span>
        <Switch
          id="inspector-field-required"
          checked={field.isRequired}
          onCheckedChange={(checked) => save({is_required: checked})}
          aria-label={t('extraction', 'inspectorRequiredSwitch')}
        />
      </div>

      {isChoiceType(field.fieldType) && (
        <>
          <Label>{t('extraction', 'inspectorOptionsLabel')}</Label>
          {hasNoOptions(field) && (
            <p className="mb-1.5 text-[11px] text-warning">
              {t('templateConfig', 'optionsNeeded')}
            </p>
          )}
          <AllowedValuesList
            options={field.allowedValues ?? []}
            onChange={(options) =>
              save({allowed_values: options.length > 0 ? options : null})
            }
            showReorder
            autoFocusInput={focusTarget === 'options'}
          />
          <div className="mt-1.5">
            <SwitchRow
              id="inspector-field-allow-other"
              label={t('extraction', 'allowOtherSpecifyLabel')}
              checked={field.allowOther}
              onCheckedChange={(checked) =>
                save(
                  checked
                    ? {allow_other: true}
                    : {allow_other: false, other_label: null, other_placeholder: null},
                )
              }
            />
          </div>
          {field.allowOther && (
            <>
              <Label htmlFor="inspector-field-other-label">
                {t('extraction', 'otherLabelLabel')}
              </Label>
              <Input
                id="inspector-field-other-label"
                {...otherLabel}
                maxLength={100}
                placeholder={t('extraction', 'otherSpecifyDefault')}
                className="h-7 text-[13px]"
              />
              <Label htmlFor="inspector-field-other-placeholder">
                {t('extraction', 'placeholderLabel')}
              </Label>
              <Input
                id="inspector-field-other-placeholder"
                {...otherPlaceholder}
                maxLength={200}
                placeholder={t('extraction', 'placeholderTypeHere')}
                className="h-7 text-[13px]"
              />
            </>
          )}
        </>
      )}

      <Label>{t('extraction', 'inspectorDispositionsLabel')}</Label>
      <div className="space-y-1.5">
        <SwitchRow
          id="inspector-field-not-applicable"
          label={t('extraction', 'dispositionAllowNotApplicableLabel')}
          checked={field.allowsNotApplicable}
          onCheckedChange={(checked) => save({allows_not_applicable: checked})}
        />
        <SwitchRow
          id="inspector-field-not-evaluated"
          label={t('extraction', 'dispositionAllowNotEvaluatedLabel')}
          checked={field.allowsNotEvaluated}
          onCheckedChange={(checked) => save({allows_not_evaluated: checked})}
        />
      </div>
      <p className={HINT_CLASS}>{t('extraction', 'dispositionBuilderHint')}</p>

      <Label htmlFor="inspector-field-ai">
        <span className="inline-flex items-center gap-1 text-primary">
          <Sparkles className="size-3" aria-hidden />
          {t('extraction', 'inspectorAiLabel')}
        </span>
      </Label>
      <Textarea
        id="inspector-field-ai"
        {...aiInstruction}
        autoFocus={focusTarget === 'ai'}
        maxLength={1000}
        placeholder={t('extraction', 'inspectorAiEmpty')}
        className="text-[13px]"
      />
      <p className={HINT_CLASS}>{t('extraction', 'inspectorAiHint')}</p>

      <Label htmlFor="inspector-field-description">
        {t('extraction', 'inspectorDescriptionLabel')}
      </Label>
      <Textarea
        id="inspector-field-description"
        {...description}
        maxLength={500}
        placeholder={t('extraction', 'inspectorDescriptionEmpty')}
        className="text-[13px]"
      />
      <p className={HINT_CLASS}>{t('extraction', 'inspectorDescriptionHint')}</p>

      <AnalysisRoleControl
        role={field.analysisRole}
        measure={field.measure}
        autoFocus={focusTarget === 'analysis'}
        onSave={save}
      />

      <details className="group mt-3 border-t pt-2">
        <summary className="flex list-none items-center gap-1 rounded text-[12px] text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3 transition-transform group-open:rotate-90" aria-hidden />
          {t('templateConfig', 'inspectorTechnicalName')}
        </summary>
        <Input
          {...key}
          aria-label={t('templateConfig', 'inspectorTechnicalName')}
          maxLength={50}
          className="mt-1.5 h-7 font-mono text-[11px]"
        />
        <p className={HINT_CLASS}>{t('templateConfig', 'inspectorTechnicalNameHint')}</p>
      </details>
    </>
  );
}
