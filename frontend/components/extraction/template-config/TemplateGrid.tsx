import {Fragment, type ReactNode, useRef, useState} from 'react';
import {SortableContext, verticalListSortingStrategy} from '@dnd-kit/sortable';

import {t} from '@/lib/copy';
import type {RefusedQuestion} from '@/stores/templateSaves';
import {cn} from '@/lib/utils';

import {ACTIONS_CELL, AI_CELL, type CellFocus} from './gridCellFocus';
import {
  gridReducer,
  initialGridState,
  nextMoveSlot,
  type CellCoord,
} from './gridCellModel';
import {
  cellKindAt,
  coordFromTarget,
  clientKeyOf,
  findFocusTarget,
  interpretsActivation,
  isPrintableKey,
  resolveFocusCoord,
} from './gridDomFocus';
import {buildRowShapes, ghostRowId, groupChildGhostRowId} from './gridRowShapes';
import {FieldRow, type TextCellColumn} from './TemplateGridFieldRow';
import {AddSectionMenuRow, GhostRow, RefusedQuestionRow} from './TemplateGridGhostRow';
import {
  SectionHeaderRow,
  type GridSectionActions,
} from './TemplateGridSectionHeaderRow';
import {findField, type GridField, type GridSection} from './templateTree';
import type {CommitVia} from './useTypedCell';

// Re-exported (B-6 T0 split) so existing import sites keep working.
export type {TextCellColumn} from './TemplateGridFieldRow';
export type {TemplateSectionActions} from './TemplateGridSectionHeaderRow';

/**
 * The template configuration grid (spec §2, mock `manager-grid-v3-polish`).
 *
 * B-5 Task 2: an ARIA grid with roving tabIndex — EXACTLY ONE tab stop at
 * all times (defaulting to the first cell), arrows rove between cells via
 * the pure `gridCellModel` reducer, Tab exits (APG), and a grid-level
 * focusin listener keeps the roving coordinate in sync when focus moves by
 * other means (e.g. a Radix menu close refocusing its trigger). The focus
 * ring is painted on the whole <td> from MODEL state via className —
 * `:focus-visible` misses mouse clicks and `:focus-within` drops during
 * portals.
 *
 * B-5 Task 3: TEXT cells (Label; Key when shown) edit inline per the
 * Airtable contract — second-click/Enter/F2 open the editor on the current
 * value (selected), typing opens it seeded with the typed key (typing
 * replaces), Enter commits and advances DOWN, blur commits in place, Esc
 * reverts with focus staying on the cell. Commits surface through
 * `onCommitField`; every other field property edits in the inspector
 * (Task 5), so the row menu only deletes.
 *
 * B-5 Task 4: GHOST rows (every section, child sections included) edit
 * inline — click/Enter/typing opens the ghost editor, Enter commits the
 * drafted field through `onInsertField` and REOPENS the same editor (the
 * Enter-chain), Enter on an empty draft exits, a never-typed ghost
 * auto-discards on blur, a typed one commits. The `＋ ▾` New-field item
 * focuses the section's ghost editor — adds never leave the grid. The
 * panel owns the optimistic pending rows; `rowIdRemaps` keeps the focus
 * coordinate alive when a confirmed pending row swaps its client key for
 * the server id.
 *
 * B-5 Task 5: CONTROL cells act on the FIRST click. The Type cell is a
 * menu trigger (the pick routes through `onChangeType`, probed by the
 * panel), Required is a real checkbox (`onToggleRequired` — the panel
 * routes real rows vs pending rows; the grid stays write-free), and the
 * ✨/Options cells deep-link the inspector to the right group
 * (`onDeepLink`). Mouse/Space activation is native on each control;
 * keyboard Enter/F2 routes through the cell model and the effects loop
 * interprets `activateControl` — a native checkbox ignores Enter, and
 * preventDefault keeps button cells from double-firing.
 *
 * B-5 Task 6: the section RENAME is row-local — SectionHeaderRow owns
 * rename mode, the mounted editor owns the draft, and both exits leave
 * rename mode synchronously so the editor unmounts while focused (no
 * blur-commit can follow an Enter commit or an Esc cancel — the Task-3
 * exactly-once pattern). The parent receives ONE commit per rename;
 * Esc cancels locally (ladder rung 1) with focus staying on the cell.
 */

export interface TemplateGridSelection {
  kind: 'field' | 'section';
  id: string;
}

interface TemplateGridProps {
  sections: GridSection[];
  selection: TemplateGridSelection | null;
  onSelect: (selection: TemplateGridSelection) => void;
  onDeleteField: (field: GridField) => void;
  /** Inline text-cell commit — label/key writes belong to the panel. Only
   * called with a CHANGED, non-empty, trimmed value. An explicit `false`
   * REFUSES the commit (invalid key): the grid stays in edit mode so the
   * user can fix the draft in place. */
  onCommitField: (
    field: GridField,
    column: TextCellColumn,
    value: string,
  ) => boolean | void;
  /** Ghost-row commit (Task 4): the panel owns the optimistic insert
   * queue. Only called with a non-empty, trimmed label. */
  onInsertField: (sectionId: string, label: string) => void;
  /** Questions that were not added: each waits in its section, to change, send again or drop. */
  refused?: {
    questions: readonly RefusedQuestion[];
    onChange: (question: RefusedQuestion) => void;
    onRetry: (question: RefusedQuestion) => void;
    onDrop: (question: RefusedQuestion) => void;
  };
  /** Required-cell toggle (Task 5): the panel routes the write (update
   * mutation for real rows, insert queue for pending rows). */
  onToggleRequired: (field: GridField, isRequired: boolean) => void;
  /** Type-menu pick (Task 5): the panel applies the type-dependent clears
   * before writing. */
  onChangeType: (field: GridField, fieldType: string) => void;
  /** ✨/Options cell activation (Task 5): the panel selects the field and
   * opens the inspector on the group (docked or Sheet). */
  onDeepLink: (field: GridField, group: 'ai' | 'options') => void;
  /** ⌘⇧↑/↓ move dispatch (B-6 T3): the panel's serialized `moveFieldTo`
   * chokepoint. Optional so shells without the write layer render
   * unchanged. `settled` resolves after the write + refetch — the grid
   * then nudges DOM focus back onto the row (a React re-parent drops
   * focus to body). */
  onMoveField?: (
    field: GridField,
    toSectionId: string,
    toIndex: number,
  ) => {settled: Promise<boolean>} | null;
  /** Requests the panel-hosted "Move to section…" dialog for a row (B-6
   * T7) — ONE dialog instance lives at panel level; the row menu asks. */
  onOpenMoveDialog?: (field: GridField) => void;
  /** Client key → server id for pending rows the panel reconciled: the
   * focus coordinate follows the row identity across the drain refetch. */
  rowIdRemaps?: ReadonlyMap<string, string>;
  /** Rows still living under a client key (Task 7). Their queued insert
   * has no cancel API, so the row menu's Delete DISABLES until the drain
   * swaps the row to its server id — the simpler of the two options
   * (deleting a field right after creating it is rare enough not to buy
   * a queue-cancel path). */
  pendingRowIds?: ReadonlySet<string>;
  sectionActions: GridSectionActions;
  onAddSection: () => void;
  /** Bottom `＋▾` menu's "Add repeating group…" (B-8 D8) — opens
   * AddSectionDialog in group mode. Disabled in the menu itself while a
   * group exists (one container per template, DB partial-unique index). */
  onAddGroup: () => void;
  /** Esc pressed in focus mode: rungs 2-3 of the ladder belong to the
   * panel's central dispatcher (close inspector with focus-return, then
   * clear search / deselect). Rung 1 (cancel a cell or rename edit)
   * resolves inside the editors, which stopPropagation. */
  onEscapeEscalate: () => void;
  collapsed: ReadonlySet<string>;
  onToggleCollapse: (sectionId: string) => void;
  showKeyColumn: boolean;
  showOptionsColumn: boolean;
  isFiltering: boolean;
  /** Questions with an edit the server refused: marked until it is settled. */
  unsavedRowIds?: ReadonlySet<string>;
}

/** Indentation ladder from the mock: sub-header +14px per level, fields
 * +8px under a plain root and +22px anywhere an entry is in play.
 *
 * LITERAL classes, indexed by depth — a computed `pl-[${n}px]` is never
 * compiled by Tailwind, so it would render flat with no error anywhere.
 * Depth is clamped at the last rung: past four levels the tree is
 * unreadable for reasons indentation cannot fix. */
const HEADER_INDENT = ['pl-0', 'pl-[14px]', 'pl-[28px]', 'pl-[42px]', 'pl-[56px]'] as const;
const FIELD_INDENT = ['pl-[22px]', 'pl-[36px]', 'pl-[50px]', 'pl-[64px]', 'pl-[78px]'] as const;
/** A plain root section's fields sit one hair in, not a whole entry in. */
const ROOT_FIELD_INDENT = 'pl-2';

const rung = (ladder: readonly string[], depth: number): string =>
  ladder[Math.min(depth, ladder.length - 1)];

/** Keys the grid routes through the cell model on EVERY cell. Text and
 * ghost cells additionally route Enter/F2/printables (they open the
 * inline editor); on control cells those stay native — activation
 * happens on the focused inner control itself. */
const ROVING_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Escape',
  'Tab',
]);

export function TemplateGrid({
  sections,
  selection,
  onSelect,
  onDeleteField,
  onCommitField,
  onInsertField,
  refused,
  onToggleRequired,
  onChangeType,
  onDeepLink,
  onMoveField,
  onOpenMoveDialog,
  rowIdRemaps,
  pendingRowIds,
  sectionActions,
  onAddSection,
  onAddGroup,
  onEscapeEscalate,
  collapsed,
  onToggleCollapse,
  showKeyColumn,
  showOptionsColumn,
  isFiltering,
  unsavedRowIds,
}: TemplateGridProps) {
  // grab · label · [key] · type · [options] · required · ai · row actions
  const columnCount = 6 + (showKeyColumn ? 1 : 0) + (showOptionsColumn ? 1 : 0);
  const columns: string[] = [
    'label',
    ...(showKeyColumn ? ['key'] : []),
    'type',
    ...(showOptionsColumn ? ['options'] : []),
    'required',
    'sparkle',
    'actions',
  ];
  const spanCols = columns.filter((c) => c !== 'label' && c !== 'actions').join(' ');
  const rowShapes = buildRowShapes(sections, collapsed, isFiltering);

  const tableRef = useRef<HTMLTableElement>(null);
  // Plain useState (not useReducer) on purpose: handlers run the pure
  // reducer themselves so they can interpret `next.effects` synchronously
  // — imperative .focus() is only ever called inside event handlers, never
  // in effects keyed on the roving coordinate (React Compiler constraint).
  const [gridState, setGridState] = useState(() => {
    // A form with no question yet opens on writing the first one.
    const [only] = sections;
    return sections.length === 1 && only.totalFieldCount === 0 && !isFiltering
      ? gridReducer(initialGridState, {
          type: 'click',
          coord: {rowId: ghostRowId(only.id), column: columns[0]},
          cellKind: 'ghost',
          rows: rowShapes,
        })
      : initialGridState;
  });
  const [focusWithin, setFocusWithin] = useState(false);
  const focus: CellFocus = {
    coord: resolveFocusCoord(gridState.focus, rowShapes, columns, rowIdRemaps),
    within: focusWithin,
  };

  const isSelected = (kind: 'field' | 'section', id: string) =>
    selection?.kind === kind && selection.id === id;

  /** Interpret `activateControl` for the columns native activation cannot
   * cover (see INTERPRETED_CONTROL_COLUMNS). */
  const activateControlCell = (coord: CellCoord) => {
    const field = findField(sections, coord.rowId);
    if (!field) return;
    if (coord.column === 'required') onToggleRequired(field, !field.isRequired);
    else if (coord.column === 'sparkle') onDeepLink(field, 'ai');
    else if (coord.column === 'options') onDeepLink(field, 'options');
  };

  /** Once a move settles — either way — the row's DOM node may have been
   * re-parented (success: the awaited refetch; failure: the order overlay
   * retiring) and focus fell to body — nudge it back onto `target` via
   * setTimeout, which runs after React's scheduled commit (still
   * handler-originated, never an effect). Skips the nudge when the user
   * moved focus elsewhere meanwhile. Shared by the ⌘⇧ chord and the row
   * menu's Move up/down (T7). */
  const refocusAfterMove = (record: {settled: Promise<boolean>}, target: CellCoord) => {
    void record.settled.then(() => {
      setTimeout(() => {
        const table = tableRef.current;
        const active = document.activeElement;
        if (!table) return;
        if (active && active !== document.body && !table.contains(active)) return;
        const el =
          findFocusTarget(table, target) ??
          table.querySelector<HTMLElement>('[tabindex="0"]');
        el?.focus();
      }, 0);
    });
  };

  /** Row-menu Move up/down (T7, panel decision 5): the visible,
   * single-pointer counterpart of the chord — same boundary-aware slot,
   * same chokepoint. Radix refocuses the ⋯ trigger on menu close, so the
   * nudge targets the row's actions cell. */
  const moveFieldStep = (field: GridField, delta: 1 | -1) => {
    const slot = nextMoveSlot(rowShapes, field.id, delta);
    if (!slot) return;
    const record = onMoveField?.(field, slot.toSectionId, slot.toIndex);
    if (record) refocusAfterMove(record, {rowId: field.id, column: 'actions'});
  };
  const moveStepDisabled = (fieldId: string, delta: 1 | -1) =>
    !onMoveField ||
    isFiltering ||
    (pendingRowIds?.has(fieldId) ?? false) ||
    nextMoveSlot(rowShapes, fieldId, delta) === null;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTableElement>) => {
    if (event.defaultPrevented) return; // e.g. Radix trigger opened on ArrowDown
    const target = event.target as HTMLElement;
    // Text editors own their keys; the required CHECKBOX is an input too,
    // but not a text editor — its Enter/arrows still route to the model.
    if (target.closest('input:not([type="checkbox"]), textarea, [contenteditable="true"]')) {
      return;
    }
    const holder = target.closest<HTMLElement>('[data-cell-row]');
    if (!holder) return; // portal content (open menus) is not a cell
    const coord = coordFromTarget(holder, gridState.focus, columns);
    const cellKind = cellKindAt(coord, rowShapes);
    const printable = isPrintableKey(event) || event.key === 'Dead';
    const opensEditor =
      (cellKind === 'text' || cellKind === 'ghost') &&
      (event.key === 'Enter' || event.key === 'F2' || printable);
    const activatesControl =
      cellKind === 'control' &&
      (event.key === 'Enter' || event.key === 'F2') &&
      interpretsActivation(coord, rowShapes);
    if (!ROVING_KEYS.has(event.key) && !opensEditor && !activatesControl) return;
    let state = gridState;
    if (!state.focus || state.focus.rowId !== coord.rowId || state.focus.column !== coord.column) {
      state = gridReducer(state, {type: 'focusSync', coord});
    }
    const next = gridReducer(state, {
      type: 'key',
      key: event.key,
      printable,
      composing: event.nativeEvent.isComposing,
      // B-6 move chord: ⌘ and Ctrl fold into one `meta` (Ctrl⇧ is the
      // equal-citizen fallback where the OS claims ⌘⇧-arrows). Arrows
      // pass the ROVING_KEYS gate below regardless — carrying the
      // modifiers is what routes the chord to the model's move branch
      // (which runs BEFORE its rove switch) instead of a plain rove.
      meta: event.metaKey || event.ctrlKey,
      shift: event.shiftKey,
      filtering: isFiltering,
      cellKind,
      rows: rowShapes,
      columns,
    });
    for (const effect of next.effects) {
      if (effect.kind === 'escalateEsc') {
        // The central Esc dispatcher: rung 1 (cancelEdit) resolves in the
        // editor itself; rungs 2-3 are the panel's. stopPropagation keeps
        // the panel's own listener from double-firing.
        event.stopPropagation();
        onEscapeEscalate();
      }
      if (effect.kind === 'activateControl') {
        // Task 5: toggle the required checkbox / deep-link ✨ and Options.
        // preventDefault stops the native Enter-click on button cells so
        // the activation fires exactly once.
        event.preventDefault();
        activateControlCell(effect.coord);
      }
      if (effect.kind === 'moveRow' && !pendingRowIds?.has(effect.fieldRowId)) {
        // B-6 T3: pending rows have no server id yet — the chord no-ops.
        // The Arrow branch below preventDefaults either way (a consumed
        // chord must never scroll). The model keeps the SAME coordinate;
        // refocusAfterMove nudges DOM focus back once the write settles.
        const moved = findField(sections, effect.fieldRowId);
        const record = moved
          ? onMoveField?.(moved, effect.toSectionId, effect.toIndex)
          : null;
        if (record) {
          refocusAfterMove(record, {rowId: effect.fieldRowId, column: coord.column});
        }
      }
      // 'exitGrid' (Tab): deliberately NOT preventDefault-ed — the grid has
      // one tab stop, so native Tab already leaves it (APG).
      // 'commit' / 'cancelEdit' surface via the editor's own handlers.
    }
    if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      if (
        next.focus &&
        (next.focus.rowId !== coord.rowId || next.focus.column !== coord.column)
      ) {
        findFocusTarget(tableRef.current, next.focus)?.focus();
      }
    }
    if (opensEditor && next.mode === 'edit') {
      // The editor mounts with the seed — the typed character must not
      // ALSO land natively, and Enter/Space must not click the button
      // (on a ghost row, Enter would otherwise ALSO fire its button).
      event.preventDefault();
    }
    setGridState(next);
  };

  // Grid-level focusin: the roving coordinate follows focus wherever it
  // lands (mouse click on an inner control, Radix menu close refocusing
  // its trigger, the rename input's autoFocus).
  const handleFocusIn = (event: React.FocusEvent<HTMLTableElement>) => {
    setFocusWithin(true);
    const holder = (event.target as HTMLElement).closest<HTMLElement>('[data-cell-row]');
    if (!holder) return;
    const coord = coordFromTarget(holder, gridState.focus, columns);
    const next = gridReducer(gridState, {type: 'focusSync', coord});
    if (next !== gridState) setGridState(next);
  };

  const handleFocusOut = (event: React.FocusEvent<HTMLTableElement>) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (!nextTarget || !event.currentTarget.contains(nextTarget)) {
      setFocusWithin(false);
    }
  };

  // Clicking a cell with no interactive content (type/required/AI) must
  // still focus it — some engines (Safari) never focus a tabindex'd td by
  // themselves. Inner controls keep their native mousedown focus.
  const handleMouseDown = (event: React.MouseEvent<HTMLTableElement>) => {
    const target = event.target as HTMLElement;
    const holder = target.closest<HTMLElement>('[data-cell-row]');
    // Second click on the already-focused text cell edits (the model's
    // second-click transition). Detected at MOUSEDOWN time: by the click
    // event this gesture's own focusin has already synced the coordinate,
    // which would make every first click look like a second one.
    if (holder && document.activeElement === holder && gridState.mode === 'focus') {
      const coord = coordFromTarget(holder, gridState.focus, columns);
      if (cellKindAt(coord, rowShapes) === 'text') {
        event.preventDefault();
        setGridState(
          gridReducer(gridState, {
            type: 'click',
            coord,
            cellKind: 'text',
            rows: rowShapes,
          }),
        );
        return;
      }
    }
    if (target.closest('button, input, textarea, a, [contenteditable="true"]')) return;
    if (!(holder instanceof HTMLTableCellElement)) return;
    event.preventDefault();
    holder.focus();
  };

  /** The target may not exist until React flushes the state just set (the
   * editor unmounts, the cell's control remounts) — a microtask runs after
   * that flush. Still handler-originated: never an effect. */
  const focusCellSoon = (coord: CellCoord) => {
    queueMicrotask(() => findFocusTarget(tableRef.current, coord)?.focus());
  };

  /** What a commit effect writes to: a field's text cell, or a ghost row
   * drafting a NEW field. ONE interpreter for both — the model decides
   * when a commit happens; the target decides what it means. */
  type CommitTarget =
    | {kind: 'field'; field: GridField; column: TextCellColumn}
    | {kind: 'ghost'; sectionId: string};

  const handleEditorCommit = (
    target: CommitTarget,
    draft: string,
    via: CommitVia,
  ) => {
    const next =
      via === 'enter'
        ? gridReducer(gridState, {
            type: 'key',
            key: 'Enter',
            cellKind: target.kind === 'ghost' ? 'ghost' : 'text',
            rows: rowShapes,
            columns,
          })
        : gridReducer(gridState, {type: 'blurCommit'});
    let refused = false;
    for (const effect of next.effects) {
      if (effect.kind !== 'commit') continue;
      const value = draft.trim();
      if (target.kind === 'field') {
        const current = target.column === 'label' ? target.field.label : target.field.key;
        // A no-change (or emptied) draft is a revert, never a write.
        if (value !== '' && value !== current) {
          refused = onCommitField(target.field, target.column, value) === false;
        }
      } else if (value !== '') {
        // Ghost commit: the panel enqueues the optimistic insert; the
        // chain keeps this editor mounted (a never-typed blur is a
        // discard — the empty value never reaches here as a write).
        onInsertField(target.sectionId, value);
      }
    }
    if (refused) {
      // The panel refused the write (invalid key): stay in edit mode —
      // the mounted editor keeps the draft for an in-place fix.
      return;
    }
    // The editor is gone because the grid moved on: where it is now stands.
    if (via === 'gone') return;
    setGridState(next);
    // On Enter the commit owns where focus goes (down — or back onto the
    // reopened ghost editor); on blur the world already moved it —
    // stealing it back would fight the user.
    if (via === 'enter' && next.focus) focusCellSoon(next.focus);
  };

  const handleEditorCancel = () => {
    const next = gridReducer(gridState, {
      type: 'key',
      key: 'Escape',
      cellKind: 'text',
      rows: rowShapes,
      columns,
    });
    setGridState(next);
    // Esc keeps focus ON the cell: refocus its control once it remounts.
    if (next.focus) focusCellSoon(next.focus);
  };

  /** `＋ ▾` New-field and ghost-button clicks land here: open the
   * section's ghost editor (expanding a collapsed section first — the
   * editor mounts with autoFocus once the ghost row renders). */
  const openGhostEditor = (sectionId: string) => {
    if (collapsed.has(sectionId)) onToggleCollapse(sectionId);
    setGridState(
      gridReducer(gridState, {
        type: 'click',
        coord: {rowId: ghostRowId(sectionId), column: columns[0]},
        cellKind: 'ghost',
        rows: rowShapes,
      }),
    );
  };

  /** The ghost editor reports the empty↔non-empty flip so the model can
   * tell "Enter chains" from "Enter exits" (`setGhostDraftEmpty`). */
  const handleGhostDraftEmpty = (empty: boolean) => {
    const next = gridReducer(gridState, {type: 'setGhostDraftEmpty', empty});
    if (next !== gridState) setGridState(next);
  };

  /** Editor wiring for a section's ghost row (any column — the ghost
   * cell spans them all). */
  const ghostEditorFor = (sectionId: string) => {
    const rowId = ghostRowId(sectionId);
    return {
      editing:
        gridState.mode === 'edit' && focus.coord?.rowId === rowId
          ? {seed: gridState.editSeed}
          : null,
      onCommit: (draft: string, via: CommitVia) =>
        handleEditorCommit({kind: 'ghost', sectionId}, draft, via),
      onCancel: handleEditorCancel,
      onDraftEmptyChange: handleGhostDraftEmpty,
    };
  };

  // One SortableContext PER SECTION (B-6 T6): items mirror the rendered rows.
  const renderFields = (fields: GridField[], indent: string) => (
    <SortableContext items={fields} strategy={verticalListSortingStrategy}>
      {fields.map((field) => {
        const editing =
          gridState.mode === 'edit' &&
          focus.coord?.rowId === field.id &&
          (focus.coord.column === 'label' || focus.coord.column === 'key')
            ? {
                column: focus.coord.column as TextCellColumn,
                seed: gridState.editSeed,
              }
            : null;
        return (
          <FieldRow
            // The same row once it has its real id: a text typed in it meanwhile stays.
            key={rowIdRemaps ? clientKeyOf(rowIdRemaps, field.id) : field.id}
            field={field}
            indent={indent}
            selected={isSelected('field', field.id)}
            focus={focus}
            editing={editing}
            onSelect={() => onSelect({kind: 'field', id: field.id})}
            onDelete={() => onDeleteField(field)}
            deleteDisabled={pendingRowIds?.has(field.id) ?? false}
            dragLocked={isFiltering ? 'filtering' : pendingRowIds?.has(field.id) ? 'pending' : null}
            move={{
              upDisabled: moveStepDisabled(field.id, -1),
              downDisabled: moveStepDisabled(field.id, 1),
              // Filter-independent (the combobox rule): a pick lands at
              // the destination's END, so only pending rows disable it.
              toSectionDisabled:
                !onOpenMoveDialog || (pendingRowIds?.has(field.id) ?? false),
              onStep: (delta) => moveFieldStep(field, delta),
              onToSection: () => onOpenMoveDialog?.(field),
            }}
            onEditorCommit={(column, draft, via) =>
              handleEditorCommit({kind: 'field', field, column}, draft, via)
            }
            onEditorCancel={handleEditorCancel}
            onToggleRequired={(isRequired) => onToggleRequired(field, isRequired)}
            onChangeType={(fieldType) => onChangeType(field, fieldType)}
            onDeepLink={(group) => onDeepLink(field, group)}
            showKeyColumn={showKeyColumn}
            showOptionsColumn={showOptionsColumn}
            unsaved={unsavedRowIds?.has(field.id) ?? false}
          />
        );
      })}
    </SortableContext>
  );

  /** One section and its whole subtree, mirroring `buildRowShapes` row for
   * row — the roving model's vertical axis is derived from that function,
   * so a row rendered here but not shaped there desyncs focus silently. */
  const renderSection = (section: GridSection): ReactNode => {
    const isCollapsed = collapsed.has(section.id);
    const headerIndent = rung(HEADER_INDENT, section.depth);
    // A section whose fields describe ONE ENTRY sits an entry's width in;
    // a plain root section's fields sit one hair in.
    const fieldIndent =
      section.repeats || section.depth > 0
        ? rung(FIELD_INDENT, section.depth)
        : ROOT_FIELD_INDENT;
    return (
      <Fragment key={section.id}>
        <SectionHeaderRow
          section={section}
          columnCount={columnCount}
          indent={headerIndent}
          collapsed={isCollapsed}
          selected={isSelected('section', section.id)}
          focus={focus}
          spanCols={spanCols}
          onToggle={() => onToggleCollapse(section.id)}
          onSelect={() => onSelect({kind: 'section', id: section.id})}
          onNewField={() => openGhostEditor(section.id)}
          newFieldDisabled={isFiltering}
          actions={sectionActions}
          unsaved={unsavedRowIds?.has(section.id) ?? false}
        />
        {!isCollapsed && (
          <>
            {renderFields(section.fields, fieldIndent)}
            {!isFiltering && (
              <>
              {refused?.questions
                .filter(({sectionId}) => sectionId === section.id)
                .map((question) => (
                  <RefusedQuestionRow
                    key={question.clientKey}
                    question={question}
                    columnCount={columnCount}
                    indent={fieldIndent}
                    onChange={(label) => refused.onChange({...question, label})}
                    onRetry={() => refused.onRetry(question)}
                    onDrop={() => refused.onDrop(question)}
                  />
                ))}
              <GhostRow
                rowId={ghostRowId(section.id)}
                columnCount={columnCount}
                indent={fieldIndent}
                label={t('extraction', 'gridNewField')}
                focus={focus}
                onClick={() => openGhostEditor(section.id)}
                editor={ghostEditorFor(section.id)}
                testId={`template-grid-add-field-${section.id}`}
              />
              </>
            )}
            {section.children.map((child) => renderSection(child))}
            {/* B-8 D9: each REPEATING section closes with a dialog-opening
                ghost (no inline editor — gridRowShapes mirrors it as
                inlineEditor: false). Unlocked from "is a group" in trees
                B5b: a repeating section with no children yet needs this
                row to get its first one. */}
            {!isFiltering && section.repeats && (
              <GhostRow
                rowId={groupChildGhostRowId(section.id)}
                columnCount={columnCount}
                indent={rung(HEADER_INDENT, section.depth + 1)}
                label={t('templateConfig', 'newPerGroupSection').replace(
                  '{{noun}}',
                  section.entryNoun,
                )}
                focus={focus}
                onClick={() => sectionActions.onAddPerGroupSection(section)}
                testId={`template-grid-add-child-section-${section.id}`}
              />
            )}
          </>
        )}
      </Fragment>
    );
  };

  return (
    <table
      ref={tableRef}
      role="grid"
      aria-label={t('extraction', 'gridAria')}
      className="w-full table-fixed border-collapse text-[13px]"
      onKeyDown={handleKeyDown}
      onFocus={handleFocusIn}
      onBlur={handleFocusOut}
      onMouseDown={handleMouseDown}
    >
      <thead>
        <tr className="h-[28px] border-b border-border/50 text-[11px] uppercase tracking-[0.04em] text-muted-foreground">
          <th className="w-3.5" />
          <th className="px-2 text-left font-semibold">{t('extraction', 'gridColLabel')}</th>
          {showKeyColumn && (
            <th className="px-2 text-left font-semibold">{t('extraction', 'gridColKey')}</th>
          )}
          <th className="w-[110px] px-2 text-left font-semibold">
            {t('extraction', 'gridColType')}
          </th>
          {showOptionsColumn && (
            <th className="px-2 text-left font-semibold">
              {t('extraction', 'gridColOptions')}
            </th>
          )}
          <th className="w-10 px-2 text-left font-semibold">
            {t('extraction', 'gridColRequired')}
          </th>
          <th className={AI_CELL} aria-label={t('extraction', 'gridColAi')} />
          <th className={ACTIONS_CELL} aria-label={t('extraction', 'gridRowActions')} />
        </tr>
      </thead>

      {sections.map((section) => (
        <tbody
          key={section.id}
          // A repeating group is ONE bounded block: a single accent rule on
          // its left edge, never interior verticals (mock v3 polish). The
          // rule is drawn once, on the root's tbody, so a nested group does
          // not stack a second one inside the first.
          className={cn(
            section.repeats &&
              '[&>tr>td:first-child]:border-l-2 [&>tr>td:first-child]:border-l-primary',
          )}
        >
          {renderSection(section)}
        </tbody>
      ))}

      {!isFiltering && (
        <tbody>
          {/* B-8 D12: this menu (and the whole editor) is extraction-only
              by construction — TemplateConfigEditor mounts solely from
              ExtractionInterface.tsx, whose template list is filtered
              `kind: 'extraction'` (:136). QA never sees it; do not thread
              `kind` down here. */}
          <AddSectionMenuRow
            columnCount={columnCount}
            focus={focus}
            onAddSection={onAddSection}
            onAddGroup={onAddGroup}
          />
        </tbody>
      )}
    </table>
  );
}
