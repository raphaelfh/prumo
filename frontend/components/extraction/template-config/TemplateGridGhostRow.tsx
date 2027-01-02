import {useState} from 'react';
import {ChevronDown, FolderPlus, Plus, X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {RefusedQuestion} from '@/stores/templateSaves';

import {ringClass, rovingTabIndex, type CellFocus} from './gridCellFocus';
import {ADD_SECTION_ROW_ID} from './gridRowShapes';
import {useTypedCell, type CommitVia} from './useTypedCell';

/**
 * Inline editor for a ghost row — the Enter-chain's input. Unlike
 * TextCellEditor it SURVIVES its own Enter-commit (the chain reopens the
 * same ghost, so the component clears its draft instead of unmounting)
 * and reports the empty↔non-empty flip so the model can distinguish
 * "Enter commits the next field" from "Enter exits the chain". Same
 * compiler-safe recipe: `autoFocus`, draft seeded from the typed key,
 * zero refs/effects.
 */
function GhostCellEditor({
  rowId,
  seed,
  onCommit,
  onCancel,
  onDraftEmptyChange,
}: {
  rowId: string;
  seed: string | null;
  onCommit: (draft: string, via: CommitVia) => void;
  onCancel: () => void;
  onDraftEmptyChange: (empty: boolean) => void;
}) {
  const [draft, setDraft] = useState(seed ?? '');
  const {onBlur, settle} = useTypedCell(draft.trim() !== '', (via) => onCommit(draft, via));
  return (
    <Input
      value={draft}
      autoFocus
      aria-label={t('extraction', 'gridNewFieldAria')}
      placeholder={t('extraction', 'gridNewFieldPlaceholder')}
      data-cell-row={rowId}
      data-cell-cols="*"
      onChange={(event) => {
        const value = event.target.value;
        const wasEmpty = draft.trim() === '';
        const isEmpty = value.trim() === '';
        setDraft(value);
        if (wasEmpty !== isEmpty) onDraftEmptyChange(isEmpty);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          settle();
          onCommit(draft, 'enter');
          // The chain reopens this SAME editor — start the next field
          // empty. (On an exit the editor unmounts; the set is inert.)
          setDraft('');
        }
        if (event.key === 'Escape') {
          // Rung 1 belongs to the editor (see TextCellEditor).
          event.preventDefault();
          event.stopPropagation();
          settle();
          onCancel();
        }
      }}
      onBlur={onBlur}
      className="h-6 text-[13px]"
    />
  );
}

export function GhostRow({
  rowId,
  columnCount,
  indent,
  label,
  focus,
  onClick,
  editor,
  testId,
}: {
  rowId: string;
  columnCount: number;
  indent: string;
  label: string;
  focus: CellFocus;
  onClick: () => void;
  /** Inline-editing support (field ghosts only). Dialog-opening ghosts —
   * the per-group "New section for each model" row — omit it and keep their
   * button: AddSectionDialog is the PERMANENT create surface for
   * sections (inline section creation was dropped in the B-8 plan). */
  editor?: {
    editing: {seed: string | null} | null;
    onCommit: (draft: string, via: CommitVia) => void;
    onCancel: () => void;
    onDraftEmptyChange: (empty: boolean) => void;
  };
  testId: string;
}) {
  return (
    <tr className="h-[30px] border-b border-border/50">
      <td role="gridcell" />
      <td
        role="gridcell"
        colSpan={columnCount - 1}
        className={cn('px-2', indent, !editor?.editing && ringClass(focus, rowId, '*'))}
      >
        {editor?.editing ? (
          <GhostCellEditor
            rowId={rowId}
            seed={editor.editing.seed}
            onCommit={editor.onCommit}
            onCancel={editor.onCancel}
            onDraftEmptyChange={editor.onDraftEmptyChange}
          />
        ) : (
          <button
            type="button"
            data-testid={testId}
            data-cell-row={rowId}
            data-cell-cols="*"
            tabIndex={rovingTabIndex(focus, rowId, '*')}
            onClick={onClick}
            className="inline-flex h-6 items-center gap-1 rounded italic text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="size-3" aria-hidden />
            {label}
          </button>
        )}
      </td>
    </tr>
  );
}

/** A question that was not added: its text stays in the field, with the reason, to change or send again. */
export function RefusedQuestionRow({
  question,
  columnCount,
  indent,
  onChange,
  onRetry,
  onDrop,
}: {
  question: RefusedQuestion;
  columnCount: number;
  indent: string;
  onChange: (label: string) => void;
  onRetry: () => void;
  onDrop: () => void;
}) {
  const {label, reason} = question;
  return (
    <tr
      className="border-b border-border/50 bg-destructive/5"
      data-refused-question={question.clientKey}
      // Nothing takes the row away while it is typed in (`useFieldSaves`): told that it was left.
      onBlur={() => onChange(label)}
      // The grid's own keys do not hear what is typed here.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <td role="gridcell" />
      <td role="gridcell" colSpan={columnCount - 1} className={cn('space-y-1 px-2 py-1', indent)}>
        <div className="flex items-center gap-1.5">
          <Input
            value={label}
            aria-label={t('extraction', 'gridNewFieldAria')}
            aria-invalid
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && label.trim()) onRetry();
            }}
            className="h-6 min-w-0 flex-1 text-[13px]"
          />
          <Button type="button" variant="outline" size="xs" disabled={!label.trim()} onClick={onRetry}>
            {t('templateConfig', 'changeTryAgain')}
          </Button>
          <IconButton
            label={t('templateConfig', 'questionDrop')}
            icon={<X className="size-3.5" aria-hidden />}
            onClick={onDrop}
          />
        </div>
        <p role="alert" className="text-[12px] text-destructive">
          {reason}
        </p>
      </td>
    </tr>
  );
}

/**
 * The template-level add row as a `＋▾` menu (B-8 D8/D12): "New section"
 * opens AddSectionDialog in root mode; "Add repeating group…" opens it
 * in group mode. Both stay enabled unconditionally — 0069 dropped the
 * one-container partial-unique indexes, so a template may hold as many
 * root groups as it likes. Both are dialog-opening items: they fire on
 * select directly, no editor-focus claim. The trigger keeps the ghost
 * row's look and its roving-focus coordinates.
 */
export function AddSectionMenuRow({
  columnCount,
  focus,
  onAddSection,
  onAddGroup,
}: {
  columnCount: number;
  focus: CellFocus;
  onAddSection: () => void;
  onAddGroup: () => void;
}) {
  return (
    <tr className="h-[30px] border-b border-border/50">
      <td role="gridcell" />
      <td
        role="gridcell"
        colSpan={columnCount - 1}
        className={cn('px-2 pl-2', ringClass(focus, ADD_SECTION_ROW_ID, '*'))}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="template-grid-add-section"
              data-cell-row={ADD_SECTION_ROW_ID}
              data-cell-cols="*"
              tabIndex={rovingTabIndex(focus, ADD_SECTION_ROW_ID, '*')}
              className="inline-flex h-6 items-center gap-1 rounded italic text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="size-3" aria-hidden />
              {t('templateConfig', 'addSectionMenu')}
              <ChevronDown className="size-2.5" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={onAddSection}>
              <Plus className="mr-2 size-3.5" aria-hidden />
              {t('extraction', 'gridNewSection')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onAddGroup}>
              <FolderPlus className="mr-2 size-3.5" aria-hidden />
              {t('templateConfig', 'addRepeatingGroup')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    </tr>
  );
}
