import type {SetInstructionDraft} from '@/hooks/extraction/useTemplateInstruction';
import {cn} from '@/lib/utils';
import type {FieldSave} from '@/stores/templateSaves';

import {
  FieldInspectorForm,
  type FieldPaneActions,
  type InspectorFocusTarget,
} from './TemplateInspectorFieldPane';
import {SectionInspectorForm, sectionContentKey} from './TemplateInspectorSectionPane';
import {TemplateInspectorTemplatePane} from './TemplateInspectorTemplatePane';
import type {GridField, GridSection, MoveTargetSection} from './templateTree';

/**
 * Docked, non-modal details pane (spec §2): the selected question, the
 * selected section, or the form itself with nothing selected. Every control
 * saves at once through the panel; the pane holds no draft of its own but the
 * text being typed.
 */

/** Deep link into the pane: a new `seq` puts the cursor there again. */
export interface InspectorFocusGroup {
  group: InspectorFocusTarget;
  seq: number;
}

// No `border-l`: docked, the PaneResizer beside it draws that hairline;
// as a Sheet, the overlay draws its own edge. One hairline per boundary.
const PANEL_CLASS =
  'w-[300px] shrink-0 overflow-y-auto bg-muted/20 px-3.5 py-3 text-[13px]';

/** The template instruction draft, owned by the editor so re-selecting a row never destroys it. */
export interface TemplateInstructionSlot {
  draft: string | null;
  onDraftChange: SetInstructionDraft;
}

interface TemplateInspectorProps {
  projectId: string;
  templateId: string;
  /** The selected question as the person left it, refused edits included. */
  field: GridField | null;
  /** Names the question's form across the swap of a new row's id, so its
   * text stays under the cursor while the row is being created. */
  formKey: string;
  saves: readonly FieldSave[];
  section: GridSection | null;
  /** The section that owns the selected field — the combobox's value. */
  owningSection: GridSection | null;
  /** Label of the group owning a selected nested section — the locked
   * Placement line (null otherwise). */
  parentGroupLabel: string | null;
  actions: FieldPaneActions;
  /** Moves the "tells entries apart" mark of a section to another question. */
  onChangeEntryKey: (section: GridSection, fieldId: string | null) => void;
  /** Destinations for the Section combobox (current template only). */
  sections: MoveTargetSection[];
  /** True on PENDING rows — no server id to move yet (delete's gating). */
  moveDisabled: boolean;
  /** Deep-link from the grid; only forwarded when it targets `field`. */
  focusGroup?: InspectorFocusGroup | null;
  /** Shown with nothing selected: the inspector is then the template pane. */
  instruction: TemplateInstructionSlot;
  className?: string;
  /** Dragged width (PaneResizer) — docked host only; the Sheet host is
   * sized by the overlay and passes none. */
  style?: React.CSSProperties;
}

export function TemplateInspector({
  projectId,
  templateId,
  field,
  formKey,
  saves,
  section,
  owningSection,
  parentGroupLabel,
  actions,
  onChangeEntryKey,
  sections,
  moveDisabled,
  focusGroup,
  instruction,
  className,
  style,
}: TemplateInspectorProps) {
  const panelClass = cn(PANEL_CLASS, className);
  if (field) {
    return (
      <aside data-details-pane data-testid="template-inspector" style={style} className={panelClass}>
        <FieldInspectorForm
          key={`${formKey}:${focusGroup?.seq ?? 0}`}
          field={field}
          owningSection={owningSection}
          sections={sections}
          refused={saves.filter(
            (save) => save.fieldId === field.id && save.status === 'failed',
          )}
          moveDisabled={moveDisabled}
          focusTarget={focusGroup?.group ?? null}
          {...actions}
        />
      </aside>
    );
  }

  if (section) {
    return (
      <aside data-details-pane data-testid="template-inspector" style={style} className={panelClass}>
        <SectionInspectorForm
          // Content-keyed remount (B-8 T6): an external edit re-derives
          // the entry-label/Repeats controls.
          key={sectionContentKey(section)}
          projectId={projectId}
          templateId={templateId}
          section={section}
          parentGroupLabel={parentGroupLabel}
          onChangeEntryKey={onChangeEntryKey}
        />
      </aside>
    );
  }

  return (
    <aside data-details-pane style={style} className={panelClass}>
      <TemplateInspectorTemplatePane
        projectId={projectId}
        templateId={templateId}
        instruction={instruction}
      />
    </aside>
  );
}
