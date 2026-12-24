/**
 * What prumo knows about the viewer's own AI agent connection, and the links and
 * first requests of "Connect AI agent". It reads the OAuth connections only,
 * so it can say what access was given, never which product holds it.
 */
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';

export type ConnectionAccess =
  | {kind: 'none'}
  | {kind: 'read' | 'edit'; connection: OAuthConnectionRead; others: OAuthConnectionRead[]};

/** The one connection to speak about (active only, editing before reading, then the newest) and the other active ones, newest first. */
export function connectionAccess(rows: readonly OAuthConnectionRead[]): ConnectionAccess {
  const active = rows
    .filter((row) => row.status === 'active')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const editing = active.find((row) => row.scope === 'read_write');
  const connection = editing ?? active.at(0);
  if (!connection) return {kind: 'none'};
  return {kind: editing ? 'edit' : 'read', connection, others: active.filter((row) => row !== connection)};
}

export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors/yours';

/** Claude's documented link to "Add custom connector", filled in. An owner uses the organization's page. */
export function addConnectorUrl(serverUrl: string, forOwner: boolean): string {
  const page = forOwner ? 'https://claude.ai/admin-settings/connectors' : 'https://claude.ai/customize/connectors';
  const params = new URLSearchParams({modal: 'add-custom-connector', connectorName: 'prumo', connectorUrl: serverUrl});
  return `${page}?${params.toString()}`;
}

const NAME_LIMIT = 120;

/**
 * The name is someone's text, pasted into another app: nothing unseen, one line,
 * no double quote of any shape, and short. The id beside it says which project.
 */
function quotableName(name: string): string {
  const clean = name
    .replace(/(?!\s)[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/["\u00AB\u00BB\u201C-\u201F\uFF02]/g, "'");
  return Array.from(clean).slice(0, NAME_LIMIT).join('').trimEnd();
}

/** Fills both placeholders in one pass, so nothing inside the name is filled again. */
export function requestText(template: string, project: {id: string; name: string}): string {
  const name = quotableName(project.name);
  return template.replace(/\{\{(name|id)\}\}/g, (_, key: string) => (key === 'name' ? name : project.id));
}
