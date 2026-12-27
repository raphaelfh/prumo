/** The search strategy as a view of the protocol page. Once seen it stays mounted, hidden, so a switch loses no typed text. */
import {StrategyView} from '@/components/search/strategy/StrategyView';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';

const QUESTION: ProtocolFieldKey = 'protocol_metadata.review_question';

interface ProtocolSearchViewProps {
  doc: ProtocolDocumentApi;
  draft: StrategyDraft;
  visible: boolean;
  onUnfinished: OnUnfinished;
}

export function ProtocolSearchView({doc, draft, visible, onUnfinished}: ProtocolSearchViewProps) {
  const goTo = useGoToField();
  // As it is typed now, saved or not.
  const fromQuestion = useProtocolFact(
    doc,
    (edits, {read}) => String(edits[QUESTION] ?? readValue(read.document, QUESTION)).trim() !== '',
  );
  return (
    // It scrolls by itself, and the results pane measures its own height from it.
    <div hidden={!visible} className="min-h-0 flex-1 overflow-y-auto [container-type:size]">
      <StrategyView
        projectId={doc.projectId}
        draft={draft}
        visible={visible}
        fromQuestion={fromQuestion}
        onWrite={doc.ledger.read.can_edit ? () => goTo('search_strategy') : undefined}
        onUnfinished={onUnfinished}
      />
    </div>
  );
}
