/**
 * Section pane of the docked inspector (B-8 T6, D10) — extracted from
 * TemplateInspector.tsx when it outgrew the file-size ceiling.
 *
 * One pane for every section, varying on `depth` / `repeats` /
 * `ownsChildren` rather than the three kinds 0069 retired — a nested
 * group is a group AND a child, which no single kind could say. Every
 * control saves the moment it is left or changed, as a question's do, and
 * shows what the panel holds: an edit that was refused stays, with the
 * reason and the two ways out of it.
 * - Repeats is an EDITABLE select on EVERY section (spec §5); the two
 *   refusals — the section owns children, or a parent already holds
 *   several entries — come back typed from the PATCH;
 * - a nested section (`depth > 0`) additionally shows its Placement,
 *   locked to the parent.
 *
 * Every section that REPEATS additionally shows the entry-group
 * controls: the
 * entry-label Input (emptied, it goes back to what it held) and
 * the entry-key select (0059). One entry of a repeating section needs a
 * name and an identity whether or not it is the model container.
 *
 * The description is the section's AI instruction — sent with every
 * extraction of the section and, when it repeats, as the instruction for
 * identifying its entries; the run form never shows it. It commits on
 * blur like the entry label, except that a blank IS a commit (it clears).
 */
import {Badge} from '@/components/ui/badge';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import type {UpdateSectionChanges} from '@/services/templateService';
import type {FieldSave} from '@/stores/templateSaves';

import {DEFAULT_ENTRY_NOUN} from '@/lib/extraction/entryKey';
import {Label, ReadOnlyValue, RefusedSave} from './inspectorShared';
import type {GridSection} from './templateTree';
import {useCommitText} from './useCommitText';

export interface SectionPaneActions {
  /** Saves only the columns given. */
  onSaveSection: (section: GridSection, changes: UpdateSectionChanges) => void;
  /** Moves the "tells entries apart" mark to another question of the section. */
  onChangeEntryKey: (section: GridSection, fieldId: string | null) => void;
  onRetrySave: (save: FieldSave) => void;
  onUndoSave: (save: FieldSave) => void;
}

/** The badge word. A nested group is BOTH a group and a child; "group" is
 * the more informative of the two, so it wins. */
function kindCopyKey(section: GridSection): 'inspectorKindGroup' | 'inspectorKindGroupChild' | 'inspectorKindRoot' {
  if (section.repeats && section.ownsChildren) return 'inspectorKindGroup';
  if (section.depth > 0) return 'inspectorKindGroupChild';
  return 'inspectorKindRoot';
}

export function SectionInspectorForm({
  section,
  parentGroupLabel,
  refused,
  onSaveSection,
  onChangeEntryKey,
  onRetrySave,
  onUndoSave,
}: SectionPaneActions & {
  section: GridSection;
  /** Label of the group owning a groupChild — the locked Placement line. */
  parentGroupLabel: string | null;
  /** This section's edits the server refused. */
  refused: readonly FieldSave[];
}) {
  const {repeats} = section;
  const entryLabel = useCommitText(
    section.ownEntryLabel ?? '',
    (next) => onSaveSection(section, {entry_label: next}),
    {required: true},
  );
  // A blank goes through: the server clears the column.
  const description = useCommitText(section.description ?? '', (next) =>
    onSaveSection(section, {description: next}),
  );
  const entryKeyFieldId = section.fields.find((f) => f.isEntityKey)?.id ?? '';

  return (
    <>
      <div className="flex items-center gap-1.5">
        <strong className="min-w-0 flex-1 truncate">{section.label}</strong>
        <Badge variant="secondary" className="shrink-0 text-[11px]">
          {t('extraction', kindCopyKey(section)).replace(
            '{{noun}}',
            section.scopeNoun ?? DEFAULT_ENTRY_NOUN,
          )}
        </Badge>
      </div>
      {refused.map((failed) => (
        <RefusedSave
          key={failed.id}
          save={failed}
          onRetry={() => onRetrySave(failed)}
          onUndo={() => onUndoSave(failed)}
        />
      ))}
      {section.repeats && section.ownsChildren && (
        <p className="mt-1 text-muted-foreground">
          {t('templateConfig', 'inspectorGroupKindLine').replace(
            '{{noun}}',
            section.entryNoun,
          )}
        </p>
      )}

      {section.depth > 0 && (
        <>
          <Label>{t('templateConfig', 'inspectorPlacementLabel')}</Label>
          <ReadOnlyValue muted>
            {t('templateConfig', 'inspectorInsideGroup').replace(
              '{{group}}',
              parentGroupLabel ?? '',
            )}
          </ReadOnlyValue>
        </>
      )}

      {repeats && (
        <>
          <Label htmlFor="inspector-section-entry-label">
            {t('templateConfig', 'entryLabelLabel')}
          </Label>
          <Input
            id="inspector-section-entry-label"
            {...entryLabel}
            // The fallback noun a legacy blank reads as — one word, spelled once.
            placeholder={DEFAULT_ENTRY_NOUN}
            className="h-7 text-[13px]"
          />
          <p className="mt-[3px] text-[11px] text-muted-foreground">
            {t('templateConfig', 'entryLabelHint')}
          </p>
        </>
      )}

      <Label htmlFor="inspector-section-repeats">
        {t('templateConfig', 'inspectorRepeatsLabel')}
      </Label>
      {/* Editable on EVERY section (spec §5): 0069 retired the role that
          made cardinality a create-time choice for a root and a group.
          The two refusals — a section that owns children, and one whose
          parent already holds several entries — come back from the PATCH
          as typed errors. */}
      {/* Native select for the same reasons as the Section combobox:
          dense, keyboard-accessible, drivable in jsdom. */}
      <select
        id="inspector-section-repeats"
        value={repeats ? 'many' : 'one'}
        onChange={(e) =>
          onSaveSection(section, {cardinality: e.target.value === 'many' ? 'many' : 'one'})
        }
        className="h-7 w-full rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* The scope a section repeats IN is its parent's entry, or the
            article at root — never its own noun. */}
        <option value="one">
          {section.scopeNoun === null
            ? t('templateConfig', 'repeatsOncePerArticle')
            : t('templateConfig', 'cardinalityOncePerEntry').replace(
                '{{noun}}',
                section.scopeNoun,
              )}
        </option>
        <option value="many">
          {section.scopeNoun === null
            ? t('templateConfig', 'repeatsPerArticle')
            : t('templateConfig', 'cardinalityRepeatsPerEntry').replace(
                '{{noun}}',
                section.scopeNoun,
              )}
        </option>
      </select>

      {/* 0059 — a repeating section needs an identity, or an AI re-run
          cannot tell a new entry from one it already extracted and the
          backend refuses rather than duplicating. Only rendered where it
          is meaningful: a group always repeats, a groupChild only when
          its cardinality says so. */}
      {repeats && (
        <>
          <Label htmlFor="inspector-entry-key">
            {t('templateConfig', 'inspectorEntryKeyLabel')}
          </Label>
          <div className="space-y-1">
            <select
              id="inspector-entry-key"
              value={entryKeyFieldId}
              onChange={(e) =>
                onChangeEntryKey(section, e.target.value === '' ? null : e.target.value)
              }
              disabled={section.fields.length === 0}
              className="h-7 w-full rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{t('templateConfig', 'inspectorEntryKeyNone')}</option>
              {section.fields.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {t('templateConfig', 'inspectorEntryKeyHint')}
            </p>
          </div>
        </>
      )}

      <Label htmlFor="inspector-section-description">
        {t('templateConfig', 'inspectorSectionDescriptionLabel')}
      </Label>
      <Textarea
        id="inspector-section-description"
        {...description}
        placeholder={t('extraction', 'inspectorDescriptionEmpty')}
        maxLength={500}
        className="text-[13px]"
      />
      <p className="mt-[3px] text-[11px] leading-snug text-muted-foreground">
        {t('templateConfig', 'sectionDescriptionHint')}
      </p>
    </>
  );
}
