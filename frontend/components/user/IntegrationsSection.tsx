/**
 * Settings → Integrations: one settings page whose body is the AI connections
 * group, the Zotero group, the personal access tokens group, the connected
 * (OAuth) apps group, and the permanent "Connect an AI agent (MCP)" card
 * (spec 2026-09-13 borderless density pass § 4.3; spec §4.5). Each child
 * returns its own SettingsGroup as its root, so the body holds groups only
 * and draws one hairline between them — five groups now.
 */

import {useLocation} from 'react-router';

import {SettingsPage} from '@/components/settings';
import {AiConnectionsSection} from '@/components/user/AiConnectionsSection';
import {ZoteroIntegrationSection} from '@/components/project/settings/ZoteroIntegrationSection';
import {PersonalAccessTokensGroup} from '@/components/user/PersonalAccessTokensGroup';
import {ConnectedAppsGroup} from '@/components/user/ConnectedAppsGroup';
import {McpClientConfigCard} from '@/components/user/McpClientConfigCard';
import {t} from '@/lib/copy';
import {zoteroImportOrigin} from '@/lib/zoteroLinks';

export function IntegrationsSection() {
  // Who came to connect Zotero finds it first, not below the other groups.
  const importFrom = zoteroImportOrigin(useLocation().state);
  return (
    <SettingsPage intro={t('user', 'tabIntegrationsDesc')}>
      {importFrom && <ZoteroIntegrationSection importFrom={importFrom}/>}
      <AiConnectionsSection/>
      {!importFrom && <ZoteroIntegrationSection/>}
      <PersonalAccessTokensGroup/>
      <ConnectedAppsGroup/>
      <McpClientConfigCard/>
    </SettingsPage>
  );
}
