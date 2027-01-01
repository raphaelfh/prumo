/**
 * What an import choice does: open that import dialog, except Zotero that is
 * not configured, which goes to the integrations settings. The Articles toolbar,
 * the empty project and the Overview's new-project state share this routing.
 */
import type {ImportMethod} from '@/components/articles/ImportMenu';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {useZoteroIntegration} from '@/hooks/useZoteroIntegration';

export function useImportSelect(onOpenImport: (method: ImportMethod) => void): (method: ImportMethod) => void {
  const go = useGuardedNavigate();
  const {isConfigured} = useZoteroIntegration();
  return (method) =>
    method === 'zotero' && !isConfigured ? go('/settings?tab=integrations') : onOpenImport(method);
}
