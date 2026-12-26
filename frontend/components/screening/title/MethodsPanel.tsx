/** The panel's Methods view: Reporting's own draft text, which loads and fails inside the panel. */
import {MethodsView} from '@/components/reporting/MethodsView';

export function MethodsPanel({projectId}: {projectId: string}) {
  return <MethodsView projectId={projectId} />;
}
