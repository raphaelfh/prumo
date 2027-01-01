/**
 * "Connect AI agent": how to connect the agent the person has, whether it worked, and what to ask
 * first. Claude connects by signing in, and prumo sees that connection: the dialog speaks of the
 * access it was given, under the name the app gave itself, and checks again when the person comes
 * back. The other agents send an access token, which is made in Settings. Every link opens a new
 * tab, so none can lose protocol text that is not saved.
 */
import {Check, ChevronRight, Info} from 'lucide-react';
import {useRef, useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {COARSE_HIT} from '@/components/ui/touch';
import {CopyBlock} from '@/components/user/CopyBlock';
import {clientName, McpClientPicker, McpClientSnippet} from '@/components/user/McpClientSnippetSelector';
import {focusConnectControl} from '@/hooks/protocol/headerFocus';
import {useIsPhone} from '@/hooks/use-mobile';
import {useMyOAuthConnections} from '@/hooks/user/useOAuthConnections';
import {t} from '@/lib/copy';
import {INTEGRATIONS_HREF} from '@/lib/routes';
import {formatCalendarDate} from '@/lib/format-date';
import {addConnectorUrl, CLAUDE_CONNECTORS_URL, connectionAccess, requestText, type ConnectionAccess} from '@/lib/mcp/agentConnection';
import {TOKEN_CLIENT_IDS, TOKEN_PLACEHOLDER, type ClientId} from '@/lib/mcp/clientSnippets';
import {mcpServerUrl} from '@/lib/mcp/serverUrl';
import {relativeTime} from '@/lib/relative-time';
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';

interface Project {
  id: string;
  name: string;
}

/** Claude first: it needs no token, and works on the web and on a phone. */
const AGENTS: readonly ClientId[] = ['claude-ai', ...TOKEN_CLIENT_IDS];

const NEW_TAB = {target: '_blank', rel: 'noopener noreferrer'};
const TEXT_LINK = 'rounded-xs font-medium text-foreground underline underline-offset-2 outline-hidden focus-visible:outline-2 focus-visible:outline-ring';

const Step = ({title, children}: {title: string; children: ReactNode}) => (
  <li className="space-y-2">
    <p className="font-medium text-foreground">{title}</p>
    {children}
  </li>
);

const PhoneLine = () => <p className="text-muted-foreground">{t('connectedApps', 'claudePhone')}</p>;

const DisclosureTrigger = ({children}: {children: ReactNode}) => (
  <CollapsibleTrigger
    className={`group relative flex items-center gap-1 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}
  >
    <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
    {children}
  </CollapsibleTrigger>
);

/** The exceptions to the one button: by hand, a plan where an owner adds it, a phone. */
function OtherWays({serverUrl, isPhone}: {serverUrl: string; isPhone: boolean}) {
  return (
    // Claude reaches only an https address: with any other the link leads nowhere, so this starts open.
    <Collapsible defaultOpen={!serverUrl.startsWith('https://')} className="space-y-2">
      <DisclosureTrigger>{t('connectedApps', 'claudeOtherWays')}</DisclosureTrigger>
      <CollapsibleContent className="space-y-2">
        <p className="text-muted-foreground">{t('connectedApps', 'claudeByHand')}</p>
        <CopyBlock label={t('connectedApps', 'claudeAddress')} code={serverUrl} copyAriaLabel={t('connectedApps', 'claudeCopyAddress')} />
        <p className="text-muted-foreground">
          {t('connectedApps', 'claudeTeam')}{' '}
          <a className={TEXT_LINK} href={addConnectorUrl(serverUrl, true)} {...NEW_TAB}>
            {t('connectedApps', 'claudeTeamLink')}
          </a>
        </p>
        {!isPhone && <PhoneLine />}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ClaudeSteps() {
  const serverUrl = mcpServerUrl();
  const isPhone = useIsPhone();
  return (
    <ol className="list-decimal space-y-4 pl-5">
      <Step title={t('connectedApps', 'claudeStepAdd')}>
        <p className="text-muted-foreground">{t('connectedApps', 'claudeStepAddBody')}</p>
        {/* Opening Claude here is not the way on a phone, so that comes before the button. */}
        {isPhone && <PhoneLine />}
        <Button asChild size="sm">
          <a href={addConnectorUrl(serverUrl, false)} {...NEW_TAB}>
            {t('connectedApps', 'claudeOpen')}
          </a>
        </Button>
        <OtherWays serverUrl={serverUrl} isPhone={isPhone} />
      </Step>
      <Step title={t('connectedApps', 'claudeStepAllow')}>
        <p className="text-muted-foreground">{t('connectedApps', 'claudeStepAllowBody')}</p>
      </Step>
      <Step title={t('connectedApps', 'agentStepBack')}>
        <p className="text-muted-foreground">{t('connectedApps', 'agentStepBackBody')}</p>
      </Step>
    </ol>
  );
}

function TokenSteps({agent}: {agent: ClientId}) {
  return (
    <ol className="list-decimal space-y-4 pl-5">
      <Step title={t('connectedApps', 'tokenStepCreate')}>
        <p className="text-muted-foreground">{t('connectedApps', 'tokenStepCreateBody')}</p>
        <Button asChild size="sm">
          <a href={INTEGRATIONS_HREF} {...NEW_TAB}>
            {t('connectedApps', 'tokenOpen')}
          </a>
        </Button>
      </Step>
      <Step title={t('connectedApps', 'tokenStepAdd').replace('{{agent}}', clientName(agent))}>
        <p className="text-muted-foreground">{t('connectedApps', 'tokenStepAddBody').replace('{{placeholder}}', TOKEN_PLACEHOLDER)}</p>
        <McpClientSnippet client={agent} token={TOKEN_PLACEHOLDER} />
      </Step>
      <Step title={t('connectedApps', 'tokenStepAsk')}>
        <p className="text-muted-foreground">{t('connectedApps', 'tokenStepAskBody')}</p>
      </Step>
    </ol>
  );
}

interface AgentChoice {
  agent: ClientId;
  onAgent: (agent: ClientId) => void;
}

function SetUp({agent, onAgent}: AgentChoice) {
  return (
    <div className="space-y-4">
      <McpClientPicker clients={AGENTS} value={agent} onChange={onAgent} />
      {agent === 'claude-ai' ? <ClaudeSteps /> : <TokenSteps agent={agent} />}
    </div>
  );
}

/** When the connection was allowed, when it ends and when it was last used. */
function since(connection: OAuthConnectionRead): string {
  const dates = t('connectedApps', 'agentSince')
    .replace('{{from}}', formatCalendarDate(connection.created_at))
    .replace('{{to}}', formatCalendarDate(connection.expires_at));
  const used = connection.last_used_at
    ? t('connectedApps', 'lastUsed').replace('{{when}}', relativeTime(connection.last_used_at, undefined, formatCalendarDate))
    : t('connectedApps', 'neverUsed');
  return `${dates} ${used}`;
}

/** The app's own name is its text, so it goes in by a replacement function. */
const named = (template: string, connection: OAuthConnectionRead): string =>
  template.replace('{{name}}', () => connection.client_name);

function statusLine(checking: boolean, failed: boolean, access: ConnectionAccess | null): string {
  if (checking) return t('connectedApps', 'agentChecking');
  if (failed || !access) return t('connectedApps', 'agentCheckFailed');
  if (access.kind === 'none') return t('connectedApps', 'agentNone');
  return named(t('connectedApps', access.kind === 'edit' ? 'agentEdit' : 'agentRead'), access.connection);
}

/** How many of the other connections get a line of their own before a count. */
const OTHERS_SHOWN = 2;

/**
 * A line for each other connection. When the newest of all can only read, its line says how to let
 * it edit: it is likely the app just connected without the box, behind an older one that edits.
 */
function OtherConnections({shown, others}: {shown: OAuthConnectionRead; others: OAuthConnectionRead[]}) {
  const rest = others.length - OTHERS_SHOWN;
  return (
    <>
      {others.slice(0, OTHERS_SHOWN).map((other, index) => {
        const reads = other.scope !== 'read_write';
        const newest = index === 0 && Date.parse(other.created_at) > Date.parse(shown.created_at);
        return (
          <p key={other.id} className="break-words text-muted-foreground">
            {named(t('connectedApps', reads ? 'agentRead' : 'agentEdit'), other)}
            {reads && newest && ` ${named(t('connectedApps', 'claudeReadFix'), other)}`}
          </p>
        );
      })}
      {rest > 0 && <p className="text-muted-foreground">{t('connectedApps', 'agentMore').replace('{{n}}', String(rest))}</p>}
    </>
  );
}

/** The set-up again, for a connection that is not the agent the person means to use. */
function ConnectAgain(choice: AgentChoice) {
  return (
    <Collapsible className="space-y-4">
      <DisclosureTrigger>{t('connectedApps', 'agentAgain')}</DisclosureTrigger>
      <CollapsibleContent>
        <SetUp {...choice} />
      </CollapsibleContent>
    </Collapsible>
  );
}

const REQUESTS = {
  missing: {label: 'agentAskMissingLabel', text: 'agentAskMissing'},
  draft: {label: 'agentAskDraftLabel', text: 'agentAskDraft'},
} as const;

function FirstRequests({project, canEdit}: {project: Project; canEdit: boolean}) {
  const requests = canEdit ? [REQUESTS.missing, REQUESTS.draft] : [REQUESTS.missing];
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-foreground">{t('connectedApps', 'agentRequestsHeading')}</h3>
      {requests.map((request) => {
        const label = t('connectedApps', request.label);
        return (
          <CopyBlock
            key={request.text}
            prose
            label={label}
            code={requestText(t('connectedApps', request.text), project)}
            copyAriaLabel={t('connectedApps', 'agentCopyRequest').replace('{{label}}', label)}
          />
        );
      })}
    </section>
  );
}

function ConnectAgentBody({project}: {project: Project}) {
  const [agent, setAgent] = useState<ClientId>('claude-ai');
  const {data, dataUpdatedAt, isError, isFetched, isFetching, refetch} = useMyOAuthConnections({live: true});
  // When the first answer shown here was read: a later one is a check, and says so even if nothing changed.
  const [firstReadAt, setFirstReadAt] = useState(dataUpdatedAt);
  if (firstReadAt === 0 && dataUpdatedAt !== 0) setFirstReadAt(dataUpdatedAt);
  const known = data ? connectionAccess(data) : null;
  // What a failed check leaves behind is not said again: it may no longer be true.
  const access = isError ? null : known;
  const connected = access && access.kind !== 'none' ? access : null;
  // A later check that fails or repeats keeps the steps: the person may be in the middle of them.
  const showSteps = known ? known.kind === 'none' : isFetched;
  // A failed check that runs again also reads "Checking…", so that a second failure is news.
  const checking = isFetching && (!data || isError);
  const checkedAgain = !isFetching && !isError && firstReadAt !== 0 && dataUpdatedAt !== firstReadAt;
  // prumo checks sign-ins only: while the steps shown are a token's, an empty check says nothing about it.
  const tokenAgent = agent !== 'claude-ai';
  const byToken = showSteps && tokenAgent;
  const Icon = connected?.kind === 'edit' ? Check : connected ? Info : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('connectedApps', 'agentTitle')}</DialogTitle>
        <DialogDescription>{t('connectedApps', 'agentDescription')}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-5 text-[13px]">
        {showSteps && <SetUp agent={agent} onAgent={setAgent} />}
        {!byToken && <section className="space-y-2">
          <h3 className="font-medium text-foreground">{t('connectedApps', 'agentStatusHeading')}</h3>
          <p role="status" className="flex items-start gap-2 text-foreground">
            {Icon && <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />}
            <span className="min-w-0 break-words">
              {statusLine(checking, isError, access)}
              {checkedAgain && ` ${t('connectedApps', 'agentCheckedNow')}`}
            </span>
          </p>
          {connected && <p className="text-muted-foreground">{since(connected.connection)}</p>}
          {connected?.kind === 'edit' && <OtherConnections shown={connected.connection} others={connected.others} />}
          {connected?.kind === 'read' && (
            <>
              <p className="break-words text-foreground">{named(t('connectedApps', 'claudeReadFix'), connected.connection)}</p>
              <Button asChild size="sm" variant="outline">
                <a href={CLAUDE_CONNECTORS_URL} {...NEW_TAB}>
                  {t('connectedApps', 'claudeReadFixLink')}
                </a>
              </Button>
            </>
          )}
          {/* aria-disabled, not disabled: a disabled button would drop the focus it holds. */}
          <div>
            <Button type="button" variant="outline" size="sm" aria-disabled={isFetching} onClick={() => !isFetching && void refetch()}>
              {t('connectedApps', isFetching && data ? 'agentChecking' : 'agentCheck')}
            </Button>
          </div>
        </section>}
        {(connected || tokenAgent) && <FirstRequests project={project} canEdit={tokenAgent || connected?.kind === 'edit'} />}
        {/* Also after a later check failed: the connection may be what broke. */}
        {known && known.kind !== 'none' && <ConnectAgain agent={agent} onAgent={setAgent} />}
        <div className="space-y-2 text-muted-foreground">
          <p>{t('connectedApps', 'agentWrites')}</p>
          {!byToken && <p>{t('connectedApps', 'agentScope')}</p>}
          <p>
            {t('connectedApps', 'agentManage')}{' '}
            <a className={TEXT_LINK} href={INTEGRATIONS_HREF} {...NEW_TAB}>
              {t('connectedApps', 'agentManageLink')}
            </a>
            .
          </p>
        </div>
      </DialogBody>
    </>
  );
}

/** The first control changes with the check, so the dialog itself takes focus on open. */
function focusDialog(event: Event) {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

interface ConnectAgentDialogProps {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

export function ConnectAgentDialog({project, open, onOpenChange, onCloseAutoFocus}: ConnectAgentDialogProps) {
  // The dialog has no trigger of its own, so it remembers what held the focus: a caller that
  // names no other place (by preventing the default) gets the focus back there, or on the
  // header's control when nothing held it.
  const opener = useRef<Element | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        onOpenAutoFocus={(event) => {
          opener.current = document.activeElement;
          focusDialog(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          // The body as opener means nothing held the focus: Safari, on a click, or a page loaded open.
          const from = opener.current;
          if (from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus();
          else focusConnectControl();
        }}>
        <ConnectAgentBody project={project} />
      </DialogContent>
    </Dialog>
  );
}
