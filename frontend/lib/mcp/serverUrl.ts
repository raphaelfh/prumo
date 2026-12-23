import {getApiBaseUrl} from '@/integrations/api/client';

/** The address of prumo's MCP server: what a person gives their AI app. */
export function mcpServerUrl(): string {
  return `${getApiBaseUrl()}/mcp`;
}
