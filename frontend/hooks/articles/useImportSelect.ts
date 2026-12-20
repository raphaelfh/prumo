/**
 * What an import choice does: open that import dialog, except Zotero that is
 * not configured, which goes to the integrations settings. The Articles toolbar,
 * the empty project and the Overview's new-project state share this routing.
 */
import {useNavigate} from 'react-router';

import type {ImportMethod} from '@/components/articles/ImportMenu';
import {useZoteroIntegration} from '@/hooks/useZoteroIntegration';

export function useImportSelect(onOpenImport: (method: ImportMethod) => void): (method: ImportMethod) => void {
  const navigate = useNavigate();
  const {isConfigured} = useZoteroIntegration();
  return (method) =>
    method === 'zotero' && !isConfigured ? navigate('/settings?tab=integrations') : onOpenImport(method);
}
