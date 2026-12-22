import {useLocation} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {ProtocolHeaderActions} from '@/components/protocol/ProtocolHeaderActions';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {RunFormSkeleton} from '@/components/runs/RunScreenSkeleton';
import {useProtocolDocument, useProtocolRead} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useStartText} from '@/stores/protocolStartText';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {resolveProjectSection} from '@/lib/projectSection';
import type {ProtocolRead} from '@/lib/protocol/fields';

interface ProtocolPageProps {
  projectId: string;
  projectName: string;
}

function LoadedProtocol({projectId, projectName, initial}: ProtocolPageProps & {initial: ProtocolRead}) {
  const doc = useProtocolDocument(projectId, initial);
  const location = useLocation();
  // Another view of this page (a section, a version dialog) keeps the edits; anything else asks first.
  // Text in the start box is kept in a store, so moving inside the app loses nothing and asks nothing.
  // It would be lost by a closing or reloading tab and by signing out: those ask, through the same guard.
  const typedStart = useStartText(projectId) !== '';
  const dirty = useProtocolFact(doc, isDirty);
  useLeaveGuard(dirty || typedStart, (to) => {
    if (!dirty) return true;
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
