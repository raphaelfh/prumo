/**
 * Reporting > Audit log is a manager view. The role is read here, in the view
 * the section mounts, so the shell never needs it and a non-manager (reaching
 * the view by a pasted link) falls back to the counts without ever issuing
 * the audit request.
 */
import {AuditLogView} from '@/components/reporting/AuditLogView';
import {PrismaCountsPanel} from '@/components/prisma/PrismaCountsPanel';
import {Skeleton} from '@/components/ui/skeleton';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';

export function AuditGate({projectId}: {projectId: string}) {
  const {isManager, loading} = useProjectMemberRole(projectId);
  if (loading) return <Skeleton aria-hidden="true" className="m-4 h-48" />;
  return isManager ? <AuditLogView projectId={projectId} /> : <PrismaCountsPanel projectId={projectId} />;
}
