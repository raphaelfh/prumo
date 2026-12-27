/** Under the document's search strategy: whether the protocol holds the working strategy, and the way to it. */
import {useNavigate} from 'react-router';

import {LINE_LINK} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import {useStrategyRead} from '@/hooks/search/useStrategyRead';
import {t} from '@/lib/copy';
import {searchState} from '@/lib/protocol/searchState';
import {searchViewLink} from '@/lib/protocol/view';

export function StrategyFieldLine({doc}: {doc: ProtocolDocumentApi}) {
  const navigate = useNavigate();
  const {document: working, saved, loadError} = useStrategyRead(doc.projectId, true);
  // Without a strategy there is nothing to compare, and nothing is asked.
  const strategy = working && !loadError ? saved : null;
  const {data: read, isError} = useProtocolQuery(doc, strategy?.row_version ?? null, strategy !== null);
  // What is saved on both sides, never the text of the field: a note around the query changes nothing.
  const state = strategy && read && !isError ? searchState(read, strategy.query_text) : 'none';
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
      {state !== 'none' && <p>{t('protocolSearch', state === 'same' ? 'sameWorking' : 'differentWorking')}</p>}
      <Button
        variant="link"
        size="xs"
        className={LINE_LINK}
        // Another view of this page, which keeps every edit. This button goes with the document: the view takes the focus.
        onClick={() => void navigate(searchViewLink(doc.projectId), {state: {goToField: 'search_strategy'}})}
      >
        {t('protocolSearch', 'openSearch')}
      </Button>
    </div>
  );
}
