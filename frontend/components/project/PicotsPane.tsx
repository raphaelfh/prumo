/**
 * The single editor for the project's AI review question (PICOTS).
 *
 * One write path. The six slots used to be edited inside `ProjectSettings`'
 * batched PostgREST draft, which had two problems this replaces: the draft
 * PATCHed every settings column on save (so a stale client snapshot could
 * overwrite a migrated row), and an RLS-filtered write returns no error, so a
 * non-manager saw a success toast and silently lost the edit. Here the write
 * is a manager-gated typed PUT whose response is the server's own re-read.
 *
 * Slot LABELS come from that response, not from `lib/copy`: they vary by review
 * type and use the instrument's own wording ("Index model(s)" for a
 * predictive-model review), and they are the exact strings the prompt emits. A
 * second copy in the frontend could drift from what the model is told.
 *
 * It is mounted inline by ReviewQuestionSection (Project → Configuration →
 * Review question). The form owns its draft; the host only hears whether it
 * is dirty.
 */

import {useState} from 'react';
import {AlertTriangle, ChevronRight} from 'lucide-react';
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {Switch} from '@/components/ui/switch';
import {Skeleton} from '@/components/ui/skeleton';
import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsRow, TagInput} from '@/components/settings';
import {t} from '@/lib/copy';
import {useAiContext, useSetAiContext} from '@/hooks/project/useAiContext';
import {
  type EligibilityCriteria,
  type PicotsSlot,
  type PicotsSlots,
  type ProjectAiContextRead,
  type ProjectAiContextUpdate,
  type StudyDesign,
} from '@/services/aiContextService';
import {staleValuesOf} from '@/services/projectSettingsService';
import {PICOTSItemEditor} from './settings/PICOTSItemEditor';

/** Storage order = the instrument's P-I-C-O-T-S order = the prompt's order. */
const SLOT_KEYS = [
  'population',
  'index_models',
  'comparator_models',
  'outcomes',
  'timing',
  'setting_and_intended_use',
] as const;

/** The empty-state prompt of each slot, so no description box is ever blank. */
const SLOT_PLACEHOLDER_KEYS = {
  population: 'placeholderPopulation',
  index_models: 'placeholderIndexModels',
  comparator_models: 'placeholderComparatorModels',
  outcomes: 'placeholderOutcomes',
  timing: 'placeholderTiming',
  setting_and_intended_use: 'placeholderSettingAndIntendedUse',
} as const satisfies Record<(typeof SLOT_KEYS)[number], string>;

const EMPTY_SLOT: PicotsSlot = {description: '', inclusion: [], exclusion: []};
const EMPTY_ELIGIBILITY: EligibilityCriteria = {inclusion: [], exclusion: [], notes: ''};
const EMPTY_STUDY_DESIGN: StudyDesign = {types: [], notes: ''};
const MAX_PREVIEW_CHARS = 4000;

interface PicotsFormProps {
  initial: ProjectAiContextRead;
  pending: boolean;
  /** A save was refused as stale: Save stays disabled until Reload re-seeds. */
  conflict: boolean;
  readOnly?: boolean;
  onSave: (body: ProjectAiContextUpdate) => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

/**
 * The form, mounted only once the read has arrived.
 *
 * The seed is captured ONCE at mount and everything reads from it: the draft,
 * the dirty baseline and the `expected_revision` the save sends. A background
 * refetch moves the live read (a details save invalidates it,
 * `refetchOnReconnect` is on) but must not move the precondition under unsaved
 * edits — that would turn a stale save into a silent overwrite. The host
 * re-seeds by bumping a `key` (see `PicotsPane`), never by an effect here, and
 * never by keying on the revision, which would wipe unsaved edits on a refetch.
 */
function PicotsForm({initial, pending, conflict, readOnly = false, onSave, onCancel, onDirtyChange}: PicotsFormProps) {
  const [seed] = useState(() => initial);
  const seedEligibility: EligibilityCriteria = {
    inclusion: seed.eligibility_criteria?.inclusion ?? EMPTY_ELIGIBILITY.inclusion,
    exclusion: seed.eligibility_criteria?.exclusion ?? EMPTY_ELIGIBILITY.exclusion,
    notes: seed.eligibility_criteria?.notes ?? EMPTY_ELIGIBILITY.notes,
  };
  const seedStudyDesign: StudyDesign = {
    types: seed.study_design?.types ?? EMPTY_STUDY_DESIGN.types,
    notes: seed.study_design?.notes ?? EMPTY_STUDY_DESIGN.notes,
  };
  const [draft, setDraft] = useState<PicotsSlots>(() => seed.picots);
  const [enabled, setEnabled] = useState(() => seed.picots_enabled ?? true);
  const [eligibility, setEligibility] = useState<EligibilityCriteria>(() => seedEligibility);
  const [studyDesign, setStudyDesign] = useState<StudyDesign>(() => seedStudyDesign);
  const baseline = JSON.stringify([seed.picots, seed.picots_enabled ?? true, seedEligibility, seedStudyDesign]);
  const dirty = !readOnly && JSON.stringify([draft, enabled, eligibility, studyDesign]) !== baseline;

  const commit = (
    nextDraft: PicotsSlots,
    nextEnabled: boolean,
    nextEligibility: EligibilityCriteria,
    nextStudyDesign: StudyDesign,
  ) => {
    setDraft(nextDraft);
    setEnabled(nextEnabled);
    setEligibility(nextEligibility);
    setStudyDesign(nextStudyDesign);
    onDirtyChange(JSON.stringify([nextDraft, nextEnabled, nextEligibility, nextStudyDesign]) !== baseline);
  };

  const slots = draft as unknown as Record<string, PicotsSlot>;

  const writeSlot = (key: string, next: PicotsSlot) =>
    commit(
      {...(slots as Record<string, PicotsSlot>), [key]: next} as unknown as PicotsSlots,
      enabled,
      eligibility,
      studyDesign,
    );

  const updateField = (key: string, subField: string, value: unknown) =>
    writeSlot(key, {...(slots[key] ?? EMPTY_SLOT), [subField]: value} as PicotsSlot);

  // Reads the CURRENT slot by its own key. The predecessor looked up a dotted
  // path that never existed on the object, so every add replaced the list with
  // one entry and every remove cleared it.
  const addItem = (
    key: string,
    arrayField: 'inclusion' | 'exclusion',
    value: string,
  ) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const slot = slots[key] ?? EMPTY_SLOT;
    writeSlot(key, {
      ...slot,
      [arrayField]: [...(slot[arrayField] ?? []), trimmed],
    });
  };

  const removeItem = (
    key: string,
    arrayField: 'inclusion' | 'exclusion',
    index: number,
  ) => {
    const slot = slots[key] ?? EMPTY_SLOT;
    writeSlot(key, {
      ...slot,
      [arrayField]: (slot[arrayField] ?? []).filter((_, i) => i !== index),
    });
  };

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          label={t('aiContext', 'enabledLabel')}
          htmlFor="picots-enabled"
          hint={t('aiContext', 'enabledHint')}
        >
          {({describedBy}) => (
            <Switch
              id="picots-enabled"
              checked={enabled}
              disabled={readOnly}
              onCheckedChange={(value) => commit(draft, value, eligibility, studyDesign)}
              aria-describedby={describedBy}
            />
          )}
        </SettingsRow>

        {/* The prompt preview is the ground truth of this whole section — what
            the model actually receives — so it sits at the TOP, where it is
            discoverable, and collapsed, so it costs nothing until asked for. */}
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              className="group w-full justify-start gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground"
            >
              {/* Radix puts data-state on the TRIGGER, which is this button —
                  so the group is the button, not a wrapper. */}
              <ChevronRight
                className="shrink-0 transition-transform group-data-[state=open]:rotate-90"
                strokeWidth={1.5}
                aria-hidden
              />
              {t('aiContext', 'previewTitle')}
              {seed.preview ? (
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {seed.preview.length.toLocaleString()} / {MAX_PREVIEW_CHARS.toLocaleString()}
                </span>
              ) : null}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mt-1 px-2 text-xs text-muted-foreground">{t('aiContext', 'previewHint')}</p>
            <pre className="mt-1.5 max-h-40 overflow-auto rounded-md bg-muted/40 p-2.5 text-xs whitespace-pre-wrap">
              {seed.preview ?? t('aiContext', 'previewEmpty')}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      </SettingsGroup>

      <SettingsGroup>
        {SLOT_KEYS.map((key) => (
          <PICOTSItemEditor
            key={key}
            label={seed.labels?.[key] ?? key}
            fieldKey={key}
            data={slots[key] ?? EMPTY_SLOT}
            hint={key === 'timing' ? t('aiContext', 'timingHint') : undefined}
            descriptionPlaceholder={t('aiContext', SLOT_PLACEHOLDER_KEYS[key])}
            showCriteria={key === 'population'}
            disabled={readOnly}
            onUpdate={updateField}
            onAddItem={addItem}
            onRemoveItem={removeItem}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          label={t('project', 'advancedInclusionLabel')}
          htmlFor="protocol-eligibility-inclusion"
          hint={t('project', 'advancedSentToAiHint')}
        >
          {({describedBy}) => (
            <TagInput
              id="protocol-eligibility-inclusion"
              aria-describedby={describedBy}
              addLabel={t('common', 'addToLabel').replace('{{label}}', t('project', 'advancedInclusionLabel'))}
              items={eligibility.inclusion ?? []}
              onAdd={(value) =>
                commit(draft, enabled, {...eligibility, inclusion: [...(eligibility.inclusion ?? []), value]}, studyDesign)
              }
              onRemove={(index) =>
                commit(
                  draft,
                  enabled,
                  {...eligibility, inclusion: (eligibility.inclusion ?? []).filter((_, i) => i !== index)},
                  studyDesign,
                )
              }
              placeholder={t('project', 'advancedInclusionPlaceholder')}
              variant="list"
              listVariant="neutral"
              disabled={readOnly}
            />
          )}
        </SettingsRow>

        <SettingsRow
          label={t('project', 'advancedExclusionLabel')}
          htmlFor="protocol-eligibility-exclusion"
          hint={t('project', 'advancedSentToAiHint')}
        >
          {({describedBy}) => (
            <TagInput
              id="protocol-eligibility-exclusion"
              aria-describedby={describedBy}
              addLabel={t('common', 'addToLabel').replace('{{label}}', t('project', 'advancedExclusionLabel'))}
              items={eligibility.exclusion ?? []}
              onAdd={(value) =>
                commit(draft, enabled, {...eligibility, exclusion: [...(eligibility.exclusion ?? []), value]}, studyDesign)
              }
              onRemove={(index) =>
                commit(
                  draft,
                  enabled,
                  {...eligibility, exclusion: (eligibility.exclusion ?? []).filter((_, i) => i !== index)},
                  studyDesign,
                )
              }
              placeholder={t('project', 'advancedExclusionPlaceholder')}
              variant="list"
              listVariant="neutral"
              disabled={readOnly}
            />
          )}
        </SettingsRow>

        <SettingsRow label={t('project', 'advancedAdditionalNotesLabel')} htmlFor="eligibility_notes">
          <Textarea
            id="eligibility_notes"
            size="sm"
            value={eligibility.notes ?? ''}
            onChange={(e) => commit(draft, enabled, {...eligibility, notes: e.target.value}, studyDesign)}
            placeholder={t('project', 'advancedEligibilityNotesPlaceholder')}
            disabled={readOnly}
          />
        </SettingsRow>

        <SettingsRow
          label={t('project', 'advancedCardStudyTypesTitle')}
          htmlFor="protocol-study-types"
          hint={`${t('project', 'advancedCardStudyTypesDesc')} ${t('project', 'advancedSentToAiHint')}`}
        >
          {({describedBy}) => (
            <TagInput
              id="protocol-study-types"
              aria-describedby={describedBy}
              addLabel={t('common', 'addToLabel').replace('{{label}}', t('project', 'advancedCardStudyTypesTitle'))}
              items={studyDesign.types ?? []}
              onAdd={(value) =>
                commit(draft, enabled, eligibility, {...studyDesign, types: [...(studyDesign.types ?? []), value]})
              }
              onRemove={(index) =>
                commit(
                  draft,
                  enabled,
                  eligibility,
                  {...studyDesign, types: (studyDesign.types ?? []).filter((_, i) => i !== index)},
                )
              }
              placeholder={t('project', 'advancedStudyTypesPlaceholder')}
              variant="badge"
              disabled={readOnly}
            />
          )}
        </SettingsRow>

        <SettingsRow label={t('project', 'advancedDesignNotesLabel')} htmlFor="study_design_notes">
          <Textarea
            id="study_design_notes"
            size="sm"
            value={studyDesign.notes ?? ''}
            onChange={(e) => commit(draft, enabled, eligibility, {...studyDesign, notes: e.target.value})}
            placeholder={t('project', 'advancedDesignNotesPlaceholder')}
            disabled={readOnly}
          />
        </SettingsRow>

        {dirty && (
          <div className="sticky bottom-0 flex justify-end gap-1.5 border-t border-border/40 bg-background py-2">
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
              {t('aiContext', 'cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() =>
                onSave({
                  picots: draft,
                  picots_enabled: enabled,
                  eligibility_criteria: eligibility,
                  study_design: studyDesign,
                  expected_revision: seed.revision,
                })
              }
              disabled={pending || conflict}
            >
              {pending ? t('aiContext', 'saving') : t('aiContext', 'save')}
            </Button>
          </div>
        )}
      </SettingsGroup>
    </>
  );
}

interface PicotsPaneProps {
  projectId: string;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function PicotsPane({projectId, readOnly = false, onDirtyChange}: PicotsPaneProps) {
  const {data, isError, refetch} = useAiContext(projectId);
  const mutation = useSetAiContext(projectId);
  // Bumped on Cancel, after a save and on Reload: the form is keyed by it, so
  // it re-seeds from the latest read without an effect.
  const [formSeq, setFormSeq] = useState(0);
  const [conflict, setConflict] = useState(false);
  const reportDirty = (dirty: boolean) => onDirtyChange?.(dirty);

  const reset = () => {
    setFormSeq((n) => n + 1);
    reportDirty(false);
  };

  const save = (body: ProjectAiContextUpdate) => {
    mutation.mutate(body, {
      onSuccess: () => {
        toast.success(t('aiContext', 'saveSuccess'));
        reset();
      },
      onError: (error) => {
        if (staleValuesOf(error)) setConflict(true);
        else toast.error(t('aiContext', 'saveError'));
      },
    });
  };

  // The fresh read must land before the re-seed, or the form would remount
  // from the same stale revision and refuse again. A failed refetch keeps the
  // banner and the draft: re-seeding then would remount from the stale read.
  const reload = () => {
    void refetch().then((result) => {
      if (result.isError) {
        toast.error(t('aiContext', 'loadError'));
        return;
      }
      setConflict(false);
      reset();
    });
  };

  // Only a missing read replaces the form: a failed refetch keeps the cached
  // data, and swapping the form out then would drop unsaved edits.
  if (!data && isError) {
    // Save stays unreachable: with no read there is no draft, and an empty
    // one would overwrite the stored review question with blanks.
    return (
      <SettingsGroup>
        <p className="text-[13px] text-destructive">{t('aiContext', 'loadError')}</p>
      </SettingsGroup>
    );
  }
  if (!data) {
    return (
      <SettingsGroup>
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </SettingsGroup>
    );
  }
  return (
    <>
      {conflict && (
        // A flat line in its own group, not a framed alert box: settings
        // surfaces carry no card or callout (check_ui_primitives settings-frame).
        <SettingsGroup>
          <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
            <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.5} aria-hidden />
            {/* basis-56: on a narrow column the button wraps below instead of crushing the text. */}
            <p className="min-w-0 flex-1 basis-56">{t('aiContext', 'conflictBanner')}</p>
            <Button size="sm" onClick={reload}>
              {t('aiContext', 'conflictReload')}
            </Button>
          </div>
        </SettingsGroup>
      )}
      <PicotsForm
        key={formSeq}
        initial={data}
        pending={mutation.isPending}
        conflict={conflict}
        readOnly={readOnly}
        onSave={save}
        onCancel={reset}
        onDirtyChange={reportDirty}
      />
    </>
  );
}
