import {useState} from 'react';

import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';

import {useTypedCell, type CommitVia} from './useTypedCell';

/**
 * Inline editor for a text cell — the compiler-safe recipe (plan Global
 * Constraints): `autoFocus` + `onFocus` select() for focus-then-edit, the
 * draft seeded from the typed key for typing-replaces, zero refs/effects
 * for focus. Mounted only while the model is in edit mode on this cell,
 * so `useState` re-seeds per edit session. Height-capped like the h-6
 * rename input to preserve the 30px rows.
 */
export function TextCellEditor({
  value,
  seed,
  ariaLabel,
  onCommit,
  onCancel,
}: {
  value: string;
  /** The key that opened the editor and replaces `value`; null when it opens on `value`. */
  seed: string | null;
  ariaLabel: string;
  onCommit: (draft: string, via: CommitVia) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(seed ?? value);
  const {onBlur, settle} = useTypedCell(draft.trim() !== value, (via) => onCommit(draft, via));
  return (
    <Input
      value={draft}
      autoFocus
      aria-label={ariaLabel}
      onFocus={(event) => {
        // Coming back to a text already typed does not put it up for replacing.
        if (draft === value) event.currentTarget.select();
      }}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          settle();
          onCommit(draft, 'enter');
        }
        if (event.key === 'Escape') {
          // Rung 1 belongs to the editor: without stopPropagation the
          // panel's Esc listener would also clear the search/selection.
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

/**
 * Inline rename editor for a section header (Task 6) — the same
 * compiler-safe recipe as TextCellEditor (mount-scoped draft,
 * `autoFocus`, zero refs/effects), kept separate because the rename
 * target is a colSpan cell: it stays in the roving order under the
 * section row's span columns. The row decides what a commit/cancel
 * means; the editor only reports them.
 */
export function SectionRenameEditor({
  initialValue,
  rowId,
  spanCols,
  tabIndex,
  onCommit,
  onCancel,
}: {
  initialValue: string;
  rowId: string;
  spanCols: string;
  tabIndex: 0 | -1;
  onCommit: (draft: string, via: CommitVia) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialValue);
  const {onBlur, settle} = useTypedCell(draft.trim() !== initialValue, (via) => onCommit(draft, via));
  return (
    <Input
      value={draft}
      autoFocus
      aria-label={t('extraction', 'gridRenameSectionAria')}
      data-cell-row={rowId}
      data-cell-cols={spanCols}
      tabIndex={tabIndex}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          settle();
          onCommit(draft, 'enter');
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
      className="h-6 max-w-[220px] text-[13px]"
    />
  );
}
