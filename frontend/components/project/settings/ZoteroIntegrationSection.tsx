/**
 * Zotero integration (Settings → Integrations): one settings group. Saved
 * credentials read "Connected" only once Zotero accepted them; refused ones
 * bring the form back with what is wrong. Somebody who came from a project to
 * import sees why they are here, and the way back.
 */

import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {Link} from 'react-router';
import {CheckCircle2, CircleHelp, ExternalLink, Loader2, Unlink} from 'lucide-react';
import {toast} from 'sonner';
import {SettingsActions, SettingsGroup, SettingsRow} from '@/components/settings';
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
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Skeleton} from '@/components/ui/skeleton';
import {
  useDisconnectZotero,
  useSaveZoteroCredentials,
  useZoteroConnection,
  useZoteroIntegration,
} from '@/hooks/useZoteroIntegration';
import {t} from '@/lib/copy';
import {OPEN_ZOTERO_IMPORT} from '@/lib/zoteroLinks';
import type {ZoteroConnection, ZoteroIntegration} from '@/types/zotero';

const maskUserId = (userId: string) =>
  userId.length <= 6 ? userId : `${userId.slice(0, 3)}...${userId.slice(-3)}`;

/** What the person can put right in the form; null when Zotero said yes, or said nothing. */
function problemToFix(connection: ZoteroConnection | undefined, integration: ZoteroIntegration): string | null {
  switch (connection?.problem) {
    case 'key_refused':
      return t('project', 'zoteroKeyRefused');
    case 'other_user':
      return t('project', 'zoteroOtherUser');
    case 'no_library_access':
      return integration.library_type === 'group'
        ? t('project', 'zoteroNoGroupAccess')
        : t('project', 'zoteroNoLibraryAccess');
    default:
      return null;
  }
}

/** `importFrom`: the address of the page somebody left to connect Zotero, if they did. */
export function ZoteroIntegrationSection({importFrom = null}: {importFrom?: string | null}) {
  const {data: integration, isPending, isError, isFetching, refetch} = useZoteroIntegration();
  const connection = useZoteroConnection(Boolean(integration));
  const [saved, setSaved] = useState(false);
  const status = useRef<HTMLDivElement>(null);

  // An answer from before a check that failed says nothing about the key of today.
  const answer = connection.isError ? undefined : connection.data;
  const problem = integration ? problemToFix(answer, integration) : null;
  const connected = Boolean(integration && answer?.success && !connection.isFetching);
  const showRows = Boolean(integration && !problem);

  // The form, and the button that was pressed in it, are gone once the key is saved.
  useEffect(() => {
    if (saved && showRows) status.current?.focus();
  }, [saved, showRows]);

  const title = t('user', 'integrationsZoteroTitle');
  const hint = t('user', 'integrationsZoteroDescription');

  if (isPending) {
    return (
      <SettingsGroup title={title} hint={hint}>
        <div role="status" aria-busy="true" aria-label={t('project', 'zoteroLoading')}>
          <Skeleton className="h-8 w-full"/>
        </div>
      </SettingsGroup>
    );
  }

  if (isError) {
    return (
      <SettingsGroup title={title} hint={hint}>
        <p role="alert" className="text-[13px] text-destructive">{t('project', 'zoteroLoadFailed')}</p>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>
          {t('project', 'zoteroTryAgain')}
        </Button>
      </SettingsGroup>
    );
  }

  const checkAgain = (
    <Button variant="ghost" size="sm" disabled={connection.isFetching} onClick={() => void connection.refetch()}>
      {connection.isFetching && <Loader2 className="animate-spin" strokeWidth={1.5}/>}
      {connection.isFetching ? t('project', 'zoteroChecking') : t('project', 'zoteroCheckAgain')}
    </Button>
  );

  return (
    <SettingsGroup title={title} hint={hint}>
      {importFrom && <ImportNotice from={importFrom} ready={connected} needsKey={!showRows}/>}
      {integration && !problem ? (
        <>
          <SettingsRow label={integration.library_type === 'group' ? t('project', 'zoteroGroupId') : t('project', 'zoteroUserId')}>
            <div
              ref={status}
              tabIndex={-1}
              className="flex flex-wrap items-center gap-2 rounded px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="font-mono">{maskUserId(integration.zotero_user_id)}</span>
              <ConnectionBadge checking={connection.isFetching} connection={answer}/>
            </div>
          </SettingsRow>
          <SettingsRow label={t('project', 'zoteroLibraryType')}>
            <span className="px-2 text-[13px]">
              {integration.library_type === 'group' ? t('project', 'zoteroGroupLibrary') : t('project', 'zoteroPersonalLibrary')}
            </span>
          </SettingsRow>
          {!connected && !connection.isFetching && (
            <p role="alert" className="text-[13px] text-foreground">{t('project', 'zoteroNoAnswer')}</p>
          )}
          <SettingsActions>
            {checkAgain}
            <DisconnectButton/>
          </SettingsActions>
        </>
      ) : (
        <>
          {problem && (
            <p key={connection.dataUpdatedAt} role="alert" className="text-[13px] text-destructive">{problem}</p>
          )}
          <CredentialsForm integration={integration} onSaved={() => setSaved(true)}>
            {integration && (
              <>
                {checkAgain}
                <DisconnectButton/>
              </>
            )}
          </CredentialsForm>
        </>
      )}
    </SettingsGroup>
  );
}

function ImportNotice({from, ready, needsKey}: {from: string; ready: boolean; needsKey: boolean}) {
  const words = ready
    ? t('project', 'zoteroImportReady')
    : needsKey
      ? t('project', 'zoteroImportNeedsKey')
      : t('project', 'zoteroImportOnceConnected');
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-muted px-3 py-2">
      <p className="min-w-0 text-[13px] text-foreground">{words}</p>
      {ready ? (
        <Button asChild size="sm">
          <Link to={from} state={OPEN_ZOTERO_IMPORT}>{t('project', 'zoteroGoOnWithImport')}</Link>
        </Button>
      ) : (
        <Button asChild variant="outline" size="sm">
          <Link to={from}>{t('project', 'zoteroBackToProject')}</Link>
        </Button>
      )}
    </div>
  );
}

function ConnectionBadge({checking, connection}: {checking: boolean; connection: ZoteroConnection | undefined}) {
  const words = checking
    ? t('project', 'zoteroChecking')
    : !connection?.success
      ? t('project', 'zoteroNotChecked')
      : connection.user_name
        ? t('project', 'zoteroConnectedAs').replace('{{name}}', connection.user_name)
        : t('project', 'zoteroConnected');
  const Icon = checking ? Loader2 : connection?.success ? CheckCircle2 : CircleHelp;
  return (
    <Badge role="status" variant="outline" className="gap-1 text-[11px] font-normal">
      <Icon className={checking ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} strokeWidth={1.5}/>
      {words}
    </Badge>
  );
}

function DisconnectButton() {
  const disconnect = useDisconnectZotero();
  const remove = () =>
    disconnect.mutate(undefined, {
      onSuccess: () => toast.success(t('extraction', 'zoteroDisconnectSuccess')),
      onError: () => toast.error(t('extraction', 'zoteroDisconnectError')),
    });
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          disabled={disconnect.isPending}
        >
          <Unlink strokeWidth={1.5}/>
          {t('project', 'zoteroDisconnect')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('project', 'zoteroDisconnectTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('project', 'zoteroDisconnectDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={remove}>{t('project', 'zoteroDisconnect')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface CredentialsFormProps {
  /** Saved credentials Zotero refused: the form starts with them, without the key. */
  integration: ZoteroIntegration | null;
  onSaved: () => void;
  children: ReactNode;
}

function CredentialsForm({integration, onSaved, children}: CredentialsFormProps) {
  const save = useSaveZoteroCredentials();
  const [libraryId, setLibraryId] = useState(integration?.zotero_user_id ?? '');
  const [libraryType, setLibraryType] = useState(integration?.library_type ?? 'user');
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const group = libraryType === 'group';
  const incomplete = !libraryId.trim() || !apiKey.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (incomplete || save.isPending) return;
    save.mutate({zoteroUserId: libraryId.trim(), apiKey: apiKey.trim(), libraryType}, {onSuccess: onSaved});
  };

  return (
    <form onSubmit={submit} className="space-y-1">
      <p className="text-[13px] text-muted-foreground">
        {t('project', 'zoteroConfigureDesc')}{' '}
        <a
          href="https://www.zotero.org/settings/keys/new"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-primary hover:underline"
        >
          {t('project', 'zoteroGenerateApiKey')}
          <ExternalLink className="h-3 w-3" strokeWidth={1.5}/>
        </a>
      </p>
      <SettingsRow label={t('project', 'zoteroLibraryTypeLabel')} htmlFor="library-type">
        <Select value={libraryType} onValueChange={(value: 'user' | 'group') => setLibraryType(value)}>
          <SelectTrigger id="library-type" size="sm">
            <SelectValue/>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="user">{t('project', 'zoteroPersonalLibrary')}</SelectItem>
            <SelectItem value="group">{t('project', 'zoteroGroupLibrary')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>
      <SettingsRow
        label={group ? t('project', 'zoteroGroupIDLabel') : t('project', 'zoteroUserIDLabel')}
        htmlFor="zotero-user-id"
        hint={group ? t('project', 'zoteroGroupIDHint') : t('project', 'zoteroUserIDHint')}
      >
        {({describedBy}) => (
          <div className="space-y-1">
            <Input
              id="zotero-user-id"
              size="sm"
              aria-describedby={describedBy}
              placeholder={t('project', 'zoteroUserIDPlaceholder')}
              value={libraryId}
              onChange={(e) => setLibraryId(e.target.value)}
            />
            {!group && (
              <a
                href="https://www.zotero.org/settings/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:underline"
              >
                {t('project', 'zoteroHowToFind')}
                <ExternalLink className="h-3 w-3" strokeWidth={1.5}/>
              </a>
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow label={t('project', 'zoteroApiKeyLabel')} htmlFor="api-key" hint={t('project', 'zoteroApiKeyPermissions')}>
        {({describedBy}) => (
          <div className="flex items-center gap-1">
            <Input
              id="api-key"
              size="sm"
              autoComplete="off"
              aria-describedby={describedBy}
              type={showApiKey ? 'text' : 'password'}
              placeholder="••••••••••••••••••••••••"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowApiKey(!showApiKey)}>
              {showApiKey ? t('project', 'zoteroHide') : t('project', 'zoteroShow')}
            </Button>
          </div>
        )}
      </SettingsRow>
      {save.isError && (
        <p role="alert" className="text-[13px] text-destructive">{t('extraction', 'zoteroCredentialsSaveError')}</p>
      )}
      <SettingsActions>
        <Button type="submit" size="sm" disabled={incomplete || save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" strokeWidth={1.5}/>}
          {save.isPending ? t('project', 'zoteroSaving') : t('project', 'zoteroConnect')}
        </Button>
        {children}
      </SettingsActions>
    </form>
  );
}
