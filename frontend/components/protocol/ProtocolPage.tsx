import {useCallback, useEffect, useRef, useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {ProtocolHeaderActions} from '@/components/protocol/ProtocolHeaderActions';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {ProtocolSearchView} from '@/components/protocol/search/ProtocolSearchView';
import {RunFormSkeleton} from '@/components/runs/RunScreenSkeleton';
import {useProtocolDocument, useProtocolRead} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact, useSectionsLeft, useStarting} from '@/hooks/protocol/useProtocolFacts';
import {useStrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {leaveDecision} from '@/lib/protocol/leaveDecision';
import {viewOf} from '@/lib/protocol/view';
import {useProtocolOutline} from '@/stores/protocolOutline';

interface ProtocolPageProps {
  projectId: string;
  projectName: string;
}

/** Tells the sidebar what is left in each section; on the start box nothing is counted. */
function useReportLeft(doc: ReturnType<typeof useProtocolDocument>): void {
  const starting = useStarting(doc);
  const left = useSectionsLeft(doc);
  const key = Object.values(left).join(',');
  useEffect(() => {
    useProtocolOutline.setState({left: starting ? null : left});
    // `left` is a new object every render: its numbers decide.
  }, [starting, key]);
  useEffect(() => () => useProtocolOutline.setState({left: null}), []);
}

function LoadedProtocol({projectId, projectName, initial}: ProtocolPageProps & {initial: ProtocolRead}) {
  const doc = useProtocolDocument(projectId, initial);
  useReportLeft(doc);
  const {pathname} = useLocation();
  const [searchParams] = useSearchParams();
  const onSearch = viewOf(searchParams) === 'search';
  // Read on the first visit to the Search view; from then on the view stays, hidden while another is shown.
  const [visited, setVisited] = useState(onSearch);
  if (onSearch && !visited) setVisited(true);
  const draft = useStrategyDraft(projectId, visited, onSearch);
  // How many boxes of the strategy hold a text that cannot be saved yet.
  const [unfinished, setUnfinished] = useState(0);
  const onUnfinished = useCallback((change: 1 | -1) => setUnfinished((count) => count + change), []);

  // The latest press of *Record amendment* in Search: the header has the dialog.
  const [amendAsked, setAmendAsked] = useState<{opener: HTMLElement} | null>(null);

  const wasOnSearch = useRef(onSearch);
  useEffect(() => {
    if (wasOnSearch.current === onSearch) return;
    wasOnSearch.current = onSearch;
    if (!onSearch) draft.flush();
  });

  // The page's one guard: a second `useLeaveGuard` would overwrite it. Another view of this page (a
  // section, the board, Search, a version dialog) keeps everything. Text in the start box is not
  // guarded here: it outlives this page, so the guard reads its store.
  const unsaved = {
    protocol: useProtocolFact(doc, isDirty),
    strategy: visited && draft.unsaved,
    strategySentOnLeave: draft.sentOnLeave,
    halfTyped: unfinished > 0,
  };
  const leavingTo = (to: string | null) => {
    if (to === null) return leaveDecision(unsaved, 'out');
    const target = new URL(to, window.location.origin);
    const inside = target.pathname === pathname && resolveProjectSection(target.searchParams) === 'protocol';
    return leaveDecision(unsaved, inside ? 'inside' : 'elsewhere');
  };
  useLeaveGuard(
    leavingTo(null).asks,
    (to) => !leavingTo(to).asks,
    (to) => {
      if (leavingTo(to).dropsStrategy) draft.abandon();
    },
  );

  // In Search a reviewer edits the strategy, and who only reads is told so by the view.
  const readerNote = !onSearch
    ? t('protocol', 'readOnlyNote')
    : draft.page?.can_review
      ? t('protocolSearch', 'reviewerNote')
      : null;

  return (
    <div className="@container/view flex h-full flex-col bg-background">
      <ProtocolHeaderActions
        doc={doc}
        projectName={projectName}
        saveIsSecond={onSearch && draft.document !== null && doc.ledger.read.can_edit}
        amendAsked={amendAsked}
      />
      <ProtocolNotices doc={doc} readerNote={readerNote} />
      <div className="flex min-h-0 flex-1 flex-col">
        <ProtocolBody doc={doc} />
        {visited && (
          <ProtocolSearchView
            doc={doc}
            draft={draft}
            visible={onSearch}
            onUnfinished={onUnfinished}
            onAmend={(opener) => setAmendAsked({opener})}
          />
        )}
      </div>
    </div>
  );
}

/** The read's three states, then the document. Mount it with `key={projectId}`: one page, one project. */
export function ProtocolPage({projectId, projectName}: ProtocolPageProps) {
  const read = useProtocolRead(projectId);
  if (read.data) return <LoadedProtocol projectId={projectId} projectName={projectName} initial={read.data} />;
  if (read.isError) {
    return (
      <div className="flex h-full items-center justify-center">
        <ErrorState message={t('protocol', 'loadFailed')} onRetry={() => void read.refetch()} />
      </div>
    );
  }
  return (
    <div className="p-4">
      <RunFormSkeleton label={t('common', 'loading')} />
    </div>
  );
}
