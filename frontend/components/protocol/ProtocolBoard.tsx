import {useEffect, useId, useState, type ReactNode} from 'react';
import {toast} from 'sonner';

import {AiLimitWarning} from '@/components/protocol/AiContextPreview';
import {CriteriaPair, type CriterionAt} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {AiMark} from '@/components/protocol/FieldNotes';
import {MoveMenu, moveButtonId} from '@/components/protocol/MoveMenu';
import {applyMove} from '@/hooks/protocol/applyMove';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {t} from '@/lib/copy';
import {CRITERIA_COLUMNS, type ColumnId, type CriteriaColumn} from '@/lib/protocol/criteria';
import {fieldId, fieldLabel, ownerLabel, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

/** An element's description, read here and edited in the document. */
function Description({doc, fieldKey}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey}) {
  const {value, aiDraft} = useProtocolField<string>(doc, fieldKey);
  return (
    <div className="space-y-0.5">
      {aiDraft && <AiMark id={fieldId(fieldKey)} />}
      <p className="min-h-10 whitespace-pre-wrap break-words text-[13px] text-muted-foreground">
        {value.trim() || t('protocolBoard', 'notDescribed')}
      </p>
    </div>
  );
}

/** One element, or the general criteria: its own component, so that a keystroke stays in its column. */
function Column({
  doc,
  column,
  row,
}: {
  doc: ProtocolDocumentApi;
  column: CriteriaColumn;
  row: (at: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) => ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="snap-start space-y-3 border-l border-border/40 px-3 py-3 first:border-l-0">
      <h2 id={headingId} className="flex">
        <ElementLabel slot={column.slot} label={ownerLabel(column.inclusion, doc.ledger.read.labels)} />
      </h2>
      {column.description && <Description doc={doc} fieldKey={column.description} />}
      <CriteriaPair doc={doc} includeKey={column.inclusion} excludeKey={column.exclusion} boardRow={row} />
    </section>
  );
}

/**
 * The criteria by element, one column each, over the same form as the document: what is typed in either
 * is in both. The columns keep a readable width and the pane, never the page, scrolls sideways.
 */
export function ProtocolBoard({doc}: {doc: ProtocolDocumentApi}) {
  const {can_edit: canEdit, labels, preview} = doc.ledger.read;
  // What the last move said, and what takes the focus after it. A new object each time.
  const [after, setAfter] = useState<{id: number; message: string; focusId?: string} | null>(null);
  useEffect(() => {
    const focusId = after?.focusId;
    if (!focusId) return;
    // A frame later: the effect runs while the menu that moved is still open, and holds the focus in.
    const frame = requestAnimationFrame(() => document.getElementById(focusId)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [after]);

  const move = (from: ProtocolFieldKey, index: number, to: ColumnId): boolean => {
    const result = applyMove(doc, from, index, to);
    if (!result) return false;
    if ('already' in result) {
      toast.info(fillCopy(t('protocolBoard', 'alreadyThere'), {text: result.text, label: fieldLabel(result.already, labels)}));
      return false;
    }
    setAfter((last) => ({
      id: (last?.id ?? 0) + 1,
      message: fillCopy(t('protocolBoard', 'moved'), {text: result.text, label: fieldLabel(result.to, labels)}),
      focusId: moveButtonId(result.to, result.index),
    }));
    return true;
  };

  const row = ({fieldKey, index, text, name}: CriterionAt, field: (beforeRemove: ReactNode) => ReactNode) =>
    field(
      canEdit && (
        <div className="absolute right-7 top-1 flex [@media(pointer:coarse)]:right-12 [@media(pointer:coarse)]:top-0">
          <MoveMenu
            doc={doc}
            from={fieldKey}
            index={index}
            name={name}
            disabled={!text.trim()}
            onMove={(to) => move(fieldKey, index, to)}
          />
        </div>
      ),
    );

  return (
    <div className="@container/board flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="px-4 pt-3 empty:hidden">
        <AiLimitWarning preview={preview} />
      </div>
      {/* Explicit aria-live: the menu that hides the rest of the page while it closes leaves this one. */}
      <p role="status" aria-live="polite" className="sr-only">
        {/* Keyed: the same sentence twice is still a change to announce. */}
        <span key={after?.id}>{after?.message}</span>
      </p>
      <div
        role="region"
        tabIndex={0}
        aria-label={t('protocolBoard', 'boardLabel')}
        className="relative min-h-0 flex-1 snap-x snap-proximity overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @[42rem]/board:snap-none"
      >
        <div className="grid min-h-full grid-flow-col auto-cols-[min(18rem,82%)] px-1 @[42rem]/board:auto-cols-[minmax(17rem,1fr)]">
          {CRITERIA_COLUMNS.map((column) => (
            <Column key={column.id} doc={doc} column={column} row={row} />
          ))}
        </div>
      </div>
    </div>
  );
}
