/**
 * Postiz-style client picker (spec §4.5): a chip row of AI clients, the
 * selected client's one-line instruction, and its config snippet with a
 * Copy button. Reused by the permanent "Connect an AI agent" card (the
 * placeholder token, every client) and by the token reveal dialog (the real
 * secret, token clients only).
 */
import {useState} from 'react';

import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {CopyBlock} from '@/components/user/CopyBlock';
import {buildClientSnippet, type ClientId} from '@/lib/mcp/clientSnippets';
import {mcpServerUrl} from '@/lib/mcp/serverUrl';
import {t} from '@/lib/copy';
import type {personalAccessTokens} from '@/lib/copy/personalAccessTokens';

type CopyKey = keyof typeof personalAccessTokens;

const INSTRUCTION_KEY: Record<ClientId, CopyKey> = {
  'claude-code': 'instructionClaudeCode',
  'claude-ai': 'instructionClaudeAi',
  cursor: 'instructionCursor',
  vscode: 'instructionVsCode',
  'gemini-cli': 'instructionGeminiCli',
  codex: 'instructionCodex',
  windsurf: 'instructionWindsurf',
};

const CHIP_KEY: Record<ClientId, CopyKey> = {
  'claude-code': 'chipClaudeCode',
  'claude-ai': 'chipClaudeAi',
  cursor: 'chipCursor',
  vscode: 'chipVsCode',
  'gemini-cli': 'chipGeminiCli',
  codex: 'chipCodex',
  windsurf: 'chipWindsurf',
};

export const clientName = (client: ClientId): string => t('personalAccessTokens', CHIP_KEY[client]);

/** The chip row alone, for a caller that shows more than the snippet for the chosen client. */
export function McpClientPicker({clients, value, onChange}: {clients: readonly ClientId[]; value: ClientId; onChange: (client: ClientId) => void}) {
  return (
    <ToggleGroup type="single" className="flex-wrap justify-start" aria-label={t('personalAccessTokens', 'clientPickerAria')} value={value} onValueChange={(v) => v && onChange(v as ClientId)}>
      {clients.map((id) => (
        <ToggleGroupItem key={id} value={id} className="whitespace-nowrap">
          {clientName(id)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Where the client keeps its config, and the config to paste there. */
export function McpClientSnippet({client, token}: {client: ClientId; token: string}) {
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-muted-foreground">{t('personalAccessTokens', INSTRUCTION_KEY[client])}</p>
      <CopyBlock label={clientName(client)} code={buildClientSnippet(client, {url: mcpServerUrl(), token})} />
    </div>
  );
}

export function McpClientSnippetSelector({token, clients}: {token: string; clients: readonly ClientId[]}) {
  const [client, setClient] = useState<ClientId>('claude-code');
  return (
    <div className="space-y-2">
      <McpClientPicker clients={clients} value={client} onChange={setClient} />
      <McpClientSnippet client={client} token={token} />
    </div>
  );
}
