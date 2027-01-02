/**
 * Adding an AI key, for oneself (Settings → Integrations) or for a project (Configuration → AI
 * engine): what a key is, which company to choose, where to get one, and after saving the way back
 * to what needed it. Written for somebody who never had one.
 */
import {useEffect, useId, useRef, useState} from 'react';
import {ExternalLink, Plus} from 'lucide-react';

import {SettingsActions, SettingsRow} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {useAddConnection} from '@/hooks/user/useLlmConnections';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {useWayBack} from '@/hooks/useWayBack';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {AddedKey, ProviderRead} from '@/services/llmConnectionsService';

interface AddAiKeyProps {
  /** Null for a key of one's own. */
  projectId: string | null;
  /** The companies there is no key of yet: a second one would never be used. */
  providers: ProviderRead[];
  /** The company the project's AI runs on; null when no project is in question. */
  projectUses: ProviderRead | null;
  /** Shows the form at once, to somebody who has no key or came for one. */
  open: boolean;
}

interface Saved {
  outcome: 'works' | 'unchecked';
  company: string;
}

const named = (key: 'projectUses' | 'projectUsesAnother' | 'startsWith' | 'get' | 'getHow' | AddedKey, company: string) =>
  t('aiKey', key).replaceAll('{{company}}', () => company);

export function AddAiKey({projectId, providers, projectUses, open}: AddAiKeyProps) {
  // Undefined until the person opens or closes it: till then `open` decides.
  const [asked, setAsked] = useState<boolean>();
  const [saved, setSaved] = useState<Saved | null>(null);
  const way = useWayBack();
  const savedLine = useRef<HTMLParagraphElement>(null);
  // The form that held the focus is gone.
  useEffect(() => {
    if (saved) savedLine.current?.focus();
  }, [saved]);

  const showsForm = asked ?? (open && saved === null);
  return (
    <div className="space-y-2">
      {saved && (
        <div className={cn('flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px]', saved.outcome === 'works' ? 'bg-success/10' : 'bg-muted')}>
          <p ref={savedLine} tabIndex={-1} role="status" className="min-w-0 flex-1 basis-60 text-foreground outline-hidden">
            {named(saved.outcome, saved.company)}
          </p>
          {way && (
            <Button size="sm" onClick={way.goBack}>
              {t('layout', 'backToWork')}
            </Button>
          )}
        </div>
      )}
      {showsForm ? (
        <KeyForm
          projectId={projectId}
          providers={providers}
          projectUses={projectUses}
          onSaved={(next) => {
            setSaved(next);
            setAsked(false);
          }}
          onCancel={() => setAsked(false)}
        />
      ) : (
        providers.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="-ml-2.5"
            onClick={() => {
              setSaved(null);
              setAsked(true);
            }}
          >
            <Plus strokeWidth={1.5} />
            {t('aiKey', 'add')}
          </Button>
        )
      )}
    </div>
  );
}

interface KeyFormProps extends Omit<AddAiKeyProps, 'open'> {
  onSaved: (saved: Saved) => void;
  onCancel: () => void;
}

function KeyForm({projectId, providers, projectUses, onSaved, onCancel}: KeyFormProps) {
  const add = useAddConnection(projectId);
  const [chosen, setChosen] = useState<string>();
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const id = useId();
  // Kept here alone, so every way off the page asks.
  useLeaveGuard([key, name, host].some((text) => text.trim() !== ''), () => false);

  // Whoever does not know which to take gets the one that works here.
  const suggested = projectUses?.id ?? providers.find((provider) => provider.is_default)?.id;
  const spec = providers.find((provider) => provider.id === (chosen ?? suggested));
  const company = spec?.label ?? '';
  const isParser = spec?.id === 'llama_cloud';

  const problem = add.isError
    ? t('aiKey', 'notSaved').replace('{{reason}}', () => add.error.message)
    : add.data === 'refused' || add.data === 'refusedKept'
      ? named(add.data, company)
      : undefined;
  const ready = spec && (key.trim() !== '' || spec.key_optional) && (!spec.needs_host || (host !== '' && name !== ''));

  const submit = () => {
    if (!spec || !ready) return;
    add.mutate(
      {
        provider: spec.id,
        label: spec.needs_host ? name : company,
        api_key: key.trim() || null,
        base_url: spec.needs_host ? host : null,
        allowed_models: [],
      },
      {
        onSuccess: (outcome) => {
          if (outcome === 'works' || outcome === 'unchecked') onSaved({outcome, company});
        },
      },
    );
  };

  return (
    <form
      className="space-y-1"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="max-w-prose space-y-1 pb-2 text-[13px] text-muted-foreground">
        <p>{t('aiKey', 'what')}</p>
        <p>{t('aiKey', projectId === null ? 'whoUsesMine' : 'whoUsesProject')}</p>
      </div>
      <SettingsRow label={t('aiKey', 'company')} htmlFor={`${id}-company`}>
        <div className="space-y-1">
          <Select
            value={spec?.id ?? ''}
            onValueChange={(next) => {
              setChosen(next);
              add.reset();
            }}
          >
            <SelectTrigger id={`${id}-company`} size="sm" aria-describedby={`${id}-which`}>
              <SelectValue placeholder={t('aiKey', 'companyPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {providers.map((provider) => (
                <SelectItem key={provider.id} value={provider.id}>
                  {provider.label} <span className="text-[12px] text-muted-foreground">({provider.description})</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id={`${id}-which`} className="max-w-prose text-[12px] text-muted-foreground">
            {spec && !isParser && <span>{whichCompany(projectUses, spec)} </span>}
            {spec?.global_key_available && !isParser && (
              <span>{t('llmConnections', 'globalKeyNote').replace('{{provider}}', () => company)}</span>
            )}
          </p>
        </div>
      </SettingsRow>
      {spec?.docs_url && (
        <SettingsRow label={t('aiKey', 'getLabel')}>
          <div className="space-y-1">
            <Button asChild variant="outline" size="sm">
              <a href={spec.docs_url} target="_blank" rel="noopener noreferrer">
                {named('get', company)}
                <ExternalLink strokeWidth={1.5} />
              </a>
            </Button>
            <p className="max-w-prose text-[12px] text-muted-foreground">{named('getHow', company)}</p>
          </div>
        </SettingsRow>
      )}
      {spec?.needs_host && (
        <>
          <SettingsRow label={t('llmConnections', 'labelLabel')} htmlFor={`${id}-name`}>
            <Input
              id={`${id}-name`}
              size="sm"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('llmConnections', 'labelPlaceholder')}
              maxLength={80}
            />
          </SettingsRow>
          <SettingsRow label={t('llmConnections', 'hostLabel')} htmlFor={`${id}-host`} hint={t('llmConnections', 'hostHint')}>
            {({describedBy}) => (
              <Input
                id={`${id}-host`}
                size="sm"
                aria-describedby={describedBy}
                value={host}
                onChange={(event) => setHost(event.target.value)}
                placeholder="https://host/v1"
              />
            )}
          </SettingsRow>
        </>
      )}
      <SettingsRow label={t('aiKey', 'key')} htmlFor={`${id}-key`}>
        <Input
          id={`${id}-key`}
          size="sm"
          type="password"
          autoComplete="off"
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder={spec?.key_optional ? t('llmConnections', 'keyOptionalPlaceholder') : t('aiKey', 'keyPlaceholder')}
        />
        {problem && (
          <p id={`${id}-problem`} role="alert" className="mt-1 text-[13px] text-destructive">
            {problem}
          </p>
        )}
      </SettingsRow>
      <SettingsActions>
        <Button type="submit" size="sm" disabled={add.isPending || !ready}>
          {add.isPending ? t('aiKey', 'checking') : t('aiKey', 'save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('common', 'cancel')}
        </Button>
      </SettingsActions>
    </form>
  );
}

/** What the chosen company is good for, here or in any project. */
function whichCompany(projectUses: ProviderRead | null, chosen: ProviderRead): string {
  if (projectUses === null) return chosen.is_default ? named('startsWith', chosen.label) : '';
  if (chosen.id === projectUses.id) return named('projectUses', projectUses.label);
  return named('projectUsesAnother', projectUses.label).replace('{{chosen}}', () => chosen.label);
}
