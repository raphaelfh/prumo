import {useEffect} from 'react';
import {useLocation} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {ProtocolHeaderActions} from '@/components/protocol/ProtocolHeaderActions';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {RunFormSkeleton} from '@/components/runs/RunScreenSkeleton';
import {useProtocolDocument, useProtocolRead} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, isStarting, useProtocolFact, useSectionsLeft} from '@/hooks/protocol/useProtocolFacts';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {useProtocolOutline} from '@/stores/protocolOutline';

interface ProtocolPageProps {
  projectId: string;
  projectName: string;
}

/** Tells the sidebar what is left in each section; on the start box nothing is counted. */
function useReportLeft(doc: ReturnType<typeof useProtocolDocument>): void {
  const starting = useProtocolFact(doc, isStarting) && doc.ledger.read.can_edit;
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
  const location = useLocation();
  // Another view of this page (a section, a version dialog) keeps the edits; anything else asks first.
  // Text in the start box is not guarded here: it outlives this page, so the guard reads its store.
  const dirty = useProtocolFact(doc, isDirty);
  useLeaveGuard(dirty, (to) => {
    const target = new URL(to, window.location.origin);
    return target.pathname === location.pathname && resolveProjectSection(target.searchParams) === 'protocol';
  });

  return (
    <div className="@container/view flex h-full flex-col bg-background">
      <ProtocolHeaderActions doc={doc} projectName={projectName} />
      <ProtocolNotices doc={doc} />
      <div className="flex min-h-0 flex-1 flex-col">
        <ProtocolBody doc={doc} />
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
