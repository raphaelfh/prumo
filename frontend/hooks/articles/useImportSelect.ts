/**
 * What an import choice does: open that import dialog, except Zotero that is
 * not connected, which goes to the integrations settings. The Articles toolbar,
 * the empty project and the Overview's new-project state share this routing.
 */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useReturnState} from '@/hooks/useWayBack';
import {useZoteroIntegration} from '@/hooks/useZoteroIntegration';
import {INTEGRATIONS_HREF} from '@/lib/routes';

export function useImportSelect(onOpenImport: (method: ImportMethod) => void): (method: ImportMethod) => void {
  const go = useGuardedNavigate();
  const state = useReturnState('zoteroImport');
  // Only a read that found none goes to the settings: while it runs or when it failed, the dialog tells.
  const {data: integration} = useZoteroIntegration();
  return (method) =>
    method === 'zotero' && integration === null ? go(INTEGRATIONS_HREF, {state}) : onOpenImport(method);
}
