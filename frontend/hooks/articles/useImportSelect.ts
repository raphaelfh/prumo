/**
 * What an import choice does: open that import dialog, except Zotero that is
 * not connected, which goes to the integrations settings. The Articles toolbar,
 * the empty project and the Overview's new-project state share this routing.
 */
import {useLocation, useNavigate} from 'react-router';

import type {ImportMethod} from '@/components/articles/ImportMenu';
import {useZoteroIntegration} from '@/hooks/useZoteroIntegration';
import {ZOTERO_SETTINGS, zoteroImportFrom} from '@/lib/zoteroLinks';

export function useImportSelect(onOpenImport: (method: ImportMethod) => void): (method: ImportMethod) => void {
  const navigate = useNavigate();
  const location = useLocation();
  // Only a read that found none goes to the settings: while it runs or when it failed, the dialog tells.
  const {data: integration} = useZoteroIntegration();
  return (method) =>
    method === 'zotero' && integration === null
      ? navigate(ZOTERO_SETTINGS, {state: zoteroImportFrom(location)})
      : onOpenImport(method);
}
