/**
 * Me → Settings → Integrations → AI keys (spec §5): what most people come to
 * this page for, so it leads it. Every connection the viewer owns — hosted
 * keys and custom hosts — in one list, then the form of `AddAiKey`, open at
 * once for somebody who has none. Renders one SettingsGroup as its root.
 */
import {Loader2, RefreshCw, Trash2} from 'lucide-react';
import {toast} from 'sonner';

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
import {AddAiKey} from '@/components/ai/AddAiKey';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {SettingsGroup} from '@/components/settings';
import {useLlmEngine} from '@/hooks/extraction/useLlmEngine';
import {
  useDeleteMyConnection,
  useMyConnections,
  useProviders,
  useVerifyMyConnection,
} from '@/hooks/user/useLlmConnections';
import {useWayBack} from '@/hooks/useWayBack';
import {t} from '@/lib/copy';
import type {LlmConnectionRead, ProviderRead} from '@/services/llmConnectionsService';

const STATUS_COPY = {
  unverified: 'statusUnverified',
  ok: 'statusOk',
  failed: 'statusFailed',
} as const;

/**
 * A failed mutation shows the server's own detail (the 422 host/SSRF text,
 * the provider's rejection) next to the generic line — a bare "Failed to …"
 * leaves the user with nothing to act on.
 */
function errorToast(key: 'removeError' | 'verifyError', error: Error) {
  const generic = t('llmConnections', key);
  toast.error(
    error.message === ''
      ? generic
      : t('llmConnections', 'errorDetail').replace('{{error}}', generic).replace('{{reason}}', error.message),
  );
}

function ConnectionRow({row, provider}: {row: LlmConnectionRead; provider: ProviderRead | undefined}) {
  const verify = useVerifyMyConnection();
  const remove = useDeleteMyConnection();
  const name = provider?.label ?? row.provider;
  const onVerify = () =>
    verify.mutate(row.id, {
      onSuccess: (r) =>
        r.validation_status === 'ok'
          ? toast.success(t('llmConnections', 'verifySuccess'))
          : toast.error(
              t('llmConnections', r.error === 'unauthorized' ? 'verifyRefused' : 'verifyFailed').replace('{{company}}', () => name),
            ),
      onError: (error) => errorToast('verifyError', error),
    });
  const onRemove = () =>
    remove.mutate(row.id, {
      onSuccess: () => toast.success(t('llmConnections', 'removeSuccess')),
      onError: (error) => errorToast('removeError', error),
    });
  return (
    <li className="flex items-center gap-3 rounded-md px-2 py-1 text-[13px] hover:bg-muted/60">
      <span className="font-medium">{row.label}</span>
      {row.label !== name && <span className="text-muted-foreground">{name}</span>}
      {row.base_url && <Badge variant="outline">{t('llmConnections', 'hostTag')}</Badge>}
      <Badge variant={row.validation_status === 'ok' ? 'default' : 'secondary'}>
        {t('llmConnections', STATUS_COPY[row.validation_status])}
      </Badge>
      <div className="ml-auto flex items-center gap-1">
        <IconButton
          label={t('llmConnections', 'verifyAria')}
          onClick={onVerify}
          disabled={verify.isPending}
          icon={verify.isPending ? <Loader2 className="animate-spin" strokeWidth={1.5} /> : <RefreshCw strokeWidth={1.5} />}
        />
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <IconButton
              label={t('llmConnections', 'removeAria')}
              icon={<Trash2 strokeWidth={1.5} />}
            />
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('llmConnections', 'removeTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('llmConnections', 'removeDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('llmConnections', 'cancelButton')}</AlertDialogCancel>
              <AlertDialogAction onClick={onRemove}>{t('llmConnections', 'removeConfirm')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </li>
  );
}

export function AiConnectionsSection() {
  const connections = useMyConnections();
  const providers = useProviders();
  // Either read failing leaves the form without its companies; one
  // error line owns both, and its retry refetches both.
  const hasError = connections.isError || providers.isError;
  const retryBoth = () => { void connections.refetch(); void providers.refetch(); };
  const mine = (providers.data ?? []).filter((p) => p.scopes.includes('user'));
  // The project the person came from says which company to take.
  const engine = useLlmEngine(useWayBack()?.projectId);
  const projectUses = mine.find((p) => p.id === engine.data?.effective.provider && !p.needs_host) ?? null;
  const keyed = new Set((connections.data ?? []).map((row) => row.provider));
  const paysDrafts = providers.data?.find((p) => p.draft_key_available && !p.global_key_available);
  const hasNone = connections.data?.length === 0;
  return (
    <SettingsGroup title={t('aiKey', hasNone ? 'add' : 'mineTitle')}>
      {connections.isPending && (
        <ul className="space-y-1" aria-label={t('llmConnections', 'listLoading')}>
          <li><Skeleton className="h-8 w-full" /></li><li><Skeleton className="h-8 w-full" /></li>
        </ul>
      )}
      {hasError && (
        <p className="flex items-center gap-2 text-[13px] text-destructive">
          {t('llmConnections', 'listLoadError')}
          <Button size="sm" variant="ghost" onClick={retryBoth}>{t('llmConnections', 'retry')}</Button>
        </p>
      )}
      {!hasError && connections.data && connections.data.length > 0 && (
        <ul role="list">
          {connections.data.map((row) => (
            <ConnectionRow key={row.id} row={row} provider={providers.data?.find((p) => p.id === row.provider)} />
          ))}
        </ul>
      )}
      {/* Not while the engine loads: the company would change under the key being pasted. */}
      {!hasError && connections.data && providers.data && !engine.isLoading && (
        <AddAiKey
          projectId={null}
          providers={mine.filter((p) => p.needs_host || !keyed.has(p.id))}
          projectUses={projectUses}
          open={hasNone}
        />
      )}
      {paysDrafts && (
        <p className="text-[13px] text-muted-foreground">
          {t('llmConnections', 'draftKeyNote').replace('{{provider}}', paysDrafts.label)}
        </p>
      )}
    </SettingsGroup>
  );
}
