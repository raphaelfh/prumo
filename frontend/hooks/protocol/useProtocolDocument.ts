import {useQuery, useQueryClient, type UseQueryResult} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {useForm, type UseFormReturn} from 'react-hook-form';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {invalidateProtocol} from '@/hooks/protocol/invalidateProtocol';
import {openClashKeys} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {
  editsOf,
  type Edits,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {adopt, keep, newLedger, rebase, refuse, saveBody, settle, type Ledger} from '@/lib/protocol/ledger';
import {protocolResolver} from '@/lib/protocol/rules';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {
  clashesOf,
  fetchProtocol,
  fieldErrorsOf,
  isStale,
  restoreProtocolVersion,
  saveProtocol,
} from '@/services/protocolService';

async function readProtocol(projectId: string): Promise<ProtocolRead> {
  const result = await fetchProtocol(projectId);
  if (!result.ok) throw result.error;
  return result.data;
}

/** Always read again when the page opens or the tab comes back: an agent's write must appear. */
const readOptions = (projectId: string) => ({
  queryKey: protocolKeys.document(projectId),
  queryFn: () => readProtocol(projectId),
  staleTime: 0,
  refetchOnWindowFocus: true,
});

export function useProtocolRead(projectId: string): UseQueryResult<ProtocolRead, Error> {
  return useQuery<ProtocolRead, Error>({...readOptions(projectId), refetchOnMount: 'always'});
}

export type SaveOutcome = 'saved' | 'clash' | 'invalid' | 'failed';

export interface ProtocolDocumentApi {
  projectId: string;
  form: UseFormReturn<ProtocolDocument, {read: ProtocolRead}>;
  ledger: Ledger;
  saving: boolean;
  validate(): Promise<boolean>;
  save(note: string): Promise<SaveOutcome>;
  keepMine(): Promise<SaveOutcome | 'kept'>;
  loadLatest(): Promise<boolean>;
  discard(): void;
  start(question: string): void;
  restore(number: number): Promise<'restored' | 'stale' | 'failed'>;
}

/**
 * The one state of the page, mounted once the read exists. The form holds the text; the ledger
 * (changes on load, save, refusal and choice, never on a keystroke) holds the read it stands on.
 */
export function useProtocolDocument(projectId: string, initial: ProtocolRead): ProtocolDocumentApi {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id;
  const [ledger, setLedger] = useState<Ledger>(() => newLedger(initial));
  const [saving, setSaving] = useState(false);
  // The ledger a handler sees is always the latest one, also right after it set a new one.
  const latest = useRef(ledger);
  const busy = useRef(false);

  const form = useForm<ProtocolDocument, {read: ProtocolRead}>({
    defaultValues: initial.document,
    mode: 'onTouched',
    resolver: protocolResolver,
    context: {read: ledger.read},
  });

  const edits = (): Edits => editsOf(form.getValues(), latest.current.read);
  const commit = (next: Ledger) => {
    latest.current = next;
    setLedger(next);
  };

  // A newer read (an agent's write, a colleague's save) reaches the form only when nothing is edited.
  const {data} = useQuery<ProtocolRead, Error>({...readOptions(projectId), refetchOnMount: false});
  useEffect(() => {
    if (!data || data === latest.current.read) return;
    const next = adopt(latest.current, data, editsOf(form.getValues(), latest.current.read));
    if (next === latest.current) return;
    form.reset(next.read.document);
    latest.current = next;
    setLedger(next);
  }, [data, form]);

  /** A write answered: the read it returned becomes the base, edits typed meanwhile survive or clash. */
  const land = async (read: ProtocolRead, sent: Edits): Promise<void> => {
    await queryClient.cancelQueries({queryKey: protocolKeys.document(projectId)});
    queryClient.setQueryData(protocolKeys.document(projectId), read);
    const settled = settle(latest.current, edits(), read, sent);
    form.reset(settled.values);
    commit(settled.ledger);
    await invalidateProtocol(queryClient, projectId, userId);
  };

  const loadLatest = async (): Promise<boolean> => {
    await queryClient.cancelQueries({queryKey: protocolKeys.document(projectId)});
    const read = await queryClient.fetchQuery(readOptions(projectId)).catch(() => null);
    if (!read) return false;
    const rebased = rebase(latest.current, edits(), read);
    form.reset(rebased.values);
    commit(rebased.ledger);
    return true;
  };

  const send = async (note: string): Promise<SaveOutcome> => {
    if (busy.current) return 'failed';
    if (openClashKeys(edits(), latest.current) !== '') return 'clash';
    const sent = edits();
    if (!(await form.trigger())) return 'invalid';
    busy.current = true;
    setSaving(true);
    const result = await saveProtocol(projectId, saveBody(latest.current, sent, note));
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      await land(result.data, sent);
      return 'saved';
    }
    const clashes = clashesOf(result.error);
    if (clashes) {
      commit(refuse(latest.current, clashes, note));
      return 'clash';
    }
    const problems = fieldErrorsOf(result.error);
    if (problems) {
      for (const {key, message} of problems) {
        if (key) form.setError(key, {type: 'server', message});
      }
      const unplaced = problems.find(({key}) => !key);
      if (problems.length === 0 || unplaced) toast.error(unplaced?.message || t('protocolFields', 'saveFailed'));
      return 'invalid';
    }
    toast.error(t('protocolFields', 'saveFailed'));
    return 'failed';
  };

  const restore = async (number: number): Promise<'restored' | 'stale' | 'failed'> => {
    if (busy.current) return 'failed';
    busy.current = true;
    setSaving(true);
    const result = await restoreProtocolVersion(projectId, number, latest.current.read.base_version);
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      await land(result.data, {});
      return 'restored';
    }
    if (isStale(result.error)) {
      await loadLatest();
      return 'stale';
    }
    toast.error(t('protocolFields', 'restoreFailed'));
    return 'failed';
  };

  const keepMine = async (): Promise<SaveOutcome | 'kept'> => {
    const refused = latest.current.refused;
    commit(keep(latest.current));
    // A clash the page found itself only settles the choice: nobody pressed Save for that text.
    return refused ? send(refused.note) : 'kept';
  };

  const discard = () => {
    const cleared: Ledger = {...latest.current, clashes: [], kept: [], refused: null};
    const newest = queryClient.getQueryData<ProtocolRead>(protocolKeys.document(projectId));
    const next = newest ? adopt(cleared, newest, {}) : cleared;
    form.reset(next.read.document);
    commit(next);
  };

  const start = (question: string) => {
    commit({...latest.current, started: true});
    if (question.trim()) form.setValue('protocol_metadata.review_question' satisfies ProtocolFieldKey, question);
  };

  return {
    projectId,
    form,
    ledger,
    saving,
    validate: () => form.trigger(),
    save: send,
    keepMine,
    loadLatest,
    discard,
    start,
    restore,
  };
}
