/**
 * What prumo knows about the viewer's own Claude connection, and the links and
 * first requests of "Connect my Claude". It reads the OAuth connections only,
 * so it can say what access was given, never which product holds it.
 */
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';

export type ConnectionAccess = {kind: 'none'} | {kind: 'read' | 'edit'; connection: OAuthConnectionRead};

/** The one connection to speak about: active only, editing before reading, then the newest. */
export function connectionAccess(rows: readonly OAuthConnectionRead[]): ConnectionAccess {
  const active = rows
    .filter((row) => row.status === 'active')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const editing = active.find((row) => row.scope === 'read_write');
  if (editing) return {kind: 'edit', connection: editing};
  return active.length > 0 ? {kind: 'read', connection: active[0]} : {kind: 'none'};
}

export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors/yours';

/** Claude's documented link to "Add custom connector", filled in. An owner uses the organization's page. */
export function addConnectorUrl(serverUrl: string, forOwner: boolean): string {
  const page = forOwner ? 'https://claude.ai/admin-settings/connectors' : 'https://claude.ai/customize/connectors';
  const params = new URLSearchParams({modal: 'add-custom-connector', connectorName: 'prumo', connectorUrl: serverUrl});
  return `${page}?${params.toString()}`;
}

/**
 * Fills a request with the project's name and id. The name is someone's text: it
 * stays on one line, cannot close the quotes around it, and both placeholders
 * are filled in one pass so nothing inside the name is filled again.
 */
export function requestText(template: string, project: {id: string; name: string}): string {
  const name = project.name.replace(/\s+/g, ' ').trim().replace(/"/g, "'");
  return template.replace(/\{\{(name|id)\}\}/g, (_, key: string) => (key === 'name' ? name : project.id));
}
