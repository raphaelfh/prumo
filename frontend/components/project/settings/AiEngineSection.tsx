/**
 * Project → Configuration → AI engine (spec 2026-09-13 §4.3): the project
 * DEFAULT (a catalogue pair), its mode and the lock as rows, then Shared keys —
 * the project's hosted-provider keys, every provider with "project" in its
 * scopes, llama_cloud included, each tagged by what it serves — then the AI
 * agents policy (`AiAgentsPolicyGroup`).
 * When the AI cannot run, the page opens with the reason and, for a manager,
 * the form for the missing key. Each group's read loads and fails
 * independently of the others', inside its own group.
 */
import {Trash2} from 'lucide-react';
import {toast} from 'sonner';

import {AddAiKey} from '@/components/ai/AddAiKey';
import {EngineProblem} from '@/components/ai/EngineProblem';
import {AiAgentsPolicyGroup} from '@/components/project/settings/AiAgentsPolicyGroup';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {useLlmEngine, useSetLlmEngine} from '@/hooks/extraction/useLlmEngine';
import {useDeleteProjectConnection, useProjectConnections} from '@/hooks/project/useProjectConnections';
import {useProviders} from '@/hooks/user/useLlmConnections';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {useShowWayBack} from '@/hooks/useWayBack';
import {engineProblemOf} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import type {ProviderRead} from '@/services/llmConnectionsService';
import type {LlmEngineRead} from '@/services/llmEngineService';

const SERVES_COPY = {llm: 'servesLlm', parsing: 'servesParsing'} as const;
// `/me/providers` does not carry `serves` (spec §4 field list); `llama_cloud`
// is the registry's only parsing provider (registry §1).
const servesOf = (provider: ProviderRead | undefined) => (provider?.id === 'llama_cloud' ? 'parsing' : 'llm');

function EngineCard({
  projectId,
  read,
  isManager,
  providers,
}: {
  projectId: string;
  read: LlmEngineRead;
  isManager: boolean;
  providers: ProviderRead[];
}) {
  const save = useSetLlmEngine(projectId);
  const label = (p: string, m: string) =>
    read.catalog.find((e) => e.provider === p && e.model === m)?.label ?? `${p}:${m}`;
  const write = (
    patch: Partial<{provider: string; model: string; mode: 'fast' | 'verified'; user_choice_allowed: boolean}>,
  ) =>
    save.mutate(
      {
        provider: read.default.provider,
        model: read.default.model,
        mode: read.default.mode,
        user_choice_allowed: read.default.user_choice_allowed,
        ...patch,
      },
      {
        onSuccess: () => toast.success(t('llmConnections', 'defaultSaveSuccess')),
        onError: () => toast.error(t('llmConnections', 'defaultSaveError')),
      },
    );
  const current = `${read.default.provider}:${read.default.model}`;
  return (
    <>
      <SettingsRow
        label={t('llmConnections', 'defaultLabel')}
        htmlFor={isManager ? 'engine-default' : undefined}
        hint={t('llmConnections', 'cardDescription')}
      >
        {({describedBy}) =>
          isManager ? (
            <Select
              value={current}
              onValueChange={(v) => {
                const [provider, model] = v.split(':');
                write({provider, model});
              }}
            >
              <SelectTrigger id="engine-default" size="sm" aria-describedby={describedBy}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {read.catalog.map((e) => (
                  <SelectItem key={e.canonical} value={e.canonical}>
                    {e.label}{' '}
                    <span className="text-[12px] text-muted-foreground">
                      ({providers.find((p) => p.id === e.provider)?.label ?? e.provider})
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="flex items-center gap-2 px-2 text-[13px]">
              {label(read.default.provider, read.default.model)}
              {!read.default.user_choice_allowed && (
                <Badge variant="secondary">{t('llmConnections', 'lockedBadge')}</Badge>
              )}
            </div>
          )
        }
      </SettingsRow>
      <SettingsRow label={t('llmConnections', 'modeLabel')} htmlFor={isManager ? 'engine-mode' : undefined}>
        {isManager ? (
          <Select value={read.default.mode} onValueChange={(v) => write({mode: v as 'fast' | 'verified'})}>
            <SelectTrigger id="engine-mode" size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="fast">{t('llmConnections', 'modeFast')}</SelectItem>
              <SelectItem value="verified">{t('llmConnections', 'modeVerified')}</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <span className="px-2 text-[13px]">
            {read.default.mode === 'verified' ? t('llmConnections', 'modeVerified') : t('llmConnections', 'modeFast')}
          </span>
        )}
      </SettingsRow>
      {isManager && (
        <SettingsRow label={t('llmConnections', 'lockLabel')} htmlFor="engine-lock" hint={t('llmConnections', 'lockHint')}>
          {({describedBy}) => (
            <Switch
              id="engine-lock"
              checked={!read.default.user_choice_allowed}
              disabled={save.isPending}
              onCheckedChange={(checked) => write({user_choice_allowed: !checked})}
              aria-describedby={describedBy}
            />
          )}
        </SettingsRow>
      )}
    </>
  );
}

function SharedKeys({projectId, providers, engine}: {projectId: string; providers: ProviderRead[]; engine: LlmEngineRead | undefined}) {
  const connections = useProjectConnections(projectId);
  const remove = useDeleteProjectConnection(projectId);
  const options = providers.filter((p) => p.scopes.includes('project'));
  const keyed = new Set((connections.data ?? []).map((row) => row.provider));
  return (
    <>
      {connections.isPending && (
        <>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </>
      )}
      {connections.isError && (
        <p className="flex items-center gap-2 text-[13px] text-destructive">
          {t('llmConnections', 'sharedLoadError')}
          <Button size="sm" variant="ghost" onClick={() => void connections.refetch()}>
            {t('llmConnections', 'retry')}
          </Button>
        </p>
      )}
      {connections.data && connections.data.length > 0 && (
        <ul role="list" aria-label={t('aiKey', 'projectTitle')}>
          {connections.data.map((row) => {
            const spec = providers.find((p) => p.id === row.provider);
            return (
              <li key={row.id} className="flex items-center gap-2 rounded-md px-2 py-1 text-[13px] hover:bg-muted/60">
                <span className="truncate font-medium">{row.label}</span>
                {row.label !== spec?.label && <span className="text-muted-foreground">{spec?.label ?? row.provider}</span>}
                <Badge variant="outline">{t('llmConnections', SERVES_COPY[servesOf(spec)])}</Badge>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <IconButton
                      label={t('llmConnections', 'sharedRemoveAria')}
                      className="ml-auto"
                      icon={<Trash2 strokeWidth={1.5} />}
                    />
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('llmConnections', 'sharedRemoveTitle')}</AlertDialogTitle>
                      <AlertDialogDescription>{t('llmConnections', 'sharedRemoveDescription')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('llmConnections', 'cancelButton')}</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() =>
                          remove.mutate(row.id, {
                            onSuccess: () => toast.success(t('llmConnections', 'sharedRemoveSuccess')),
                            onError: () => toast.error(t('llmConnections', 'sharedRemoveError')),
                          })
                        }
                      >
                        {t('llmConnections', 'removeConfirm')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            );
          })}
        </ul>
      )}
      {/* Not before the engine is known: it says which company to take, and whether the form opens. */}
      {connections.data && providers.length > 0 && engine && (
        <AddAiKey
          projectId={projectId}
          providers={options.filter((p) => !keyed.has(p.id))}
          projectUses={providers.find((p) => p.id === engine.default.provider) ?? null}
          open={engineProblemOf(engine) === 'MISSING_API_KEY'}
        />
      )}
    </>
  );
}

export function AiEngineSection({projectId}: {projectId: string}) {
  const {isManager} = useProjectMemberRole(projectId);
  const engine = useLlmEngine(projectId);
  const providers = useProviders();
  const problem = engineProblemOf(engine.data);
  const providerRows = providers.data ?? [];
  useShowWayBack();
  return (
    <SettingsPage>
      <SettingsGroup>
        {engine.isPending && (
          <>
            <Skeleton className="h-8 w-full" data-testid="ai-engine-skeleton" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </>
        )}
        {engine.isError && (
          <p className="flex items-center gap-2 text-[13px] text-destructive">
            {t('llmConnections', 'cardLoadError')}
            <Button size="sm" variant="ghost" onClick={() => void engine.refetch()}>
              {t('llmConnections', 'retry')}
            </Button>
          </p>
        )}
        {problem && (
          <div className="pb-3 text-[13px]">
            <EngineProblem problem={problem} projectId={projectId} onProjectPage />
          </div>
        )}
        {engine.data && (
          <EngineCard projectId={projectId} read={engine.data} isManager={isManager} providers={providerRows} />
        )}
      </SettingsGroup>
      {isManager && (
        <SettingsGroup title={t('aiKey', 'projectTitle')} hint={t('llmConnections', 'sharedDescription')}>
          <SharedKeys projectId={projectId} providers={providerRows} engine={engine.data} />
        </SettingsGroup>
      )}
      <AiAgentsPolicyGroup projectId={projectId} isManager={isManager} />
    </SettingsPage>
  );
}
