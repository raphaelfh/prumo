import {useQuery, useQueryClient, type UseQueryResult} from '@tanstack/react-query';
import {useEffect, useRef, useState, type Dispatch, type SetStateAction} from 'react';
import {useForm, type UseFormReturn} from 'react-hook-form';
import {toast} from 'sonner';

import {useAuth} from '@/contexts/AuthContext';
import {invalidateProtocol} from '@/hooks/protocol/invalidateProtocol';
import {useFinishedDraft} from '@/hooks/protocol/useProtocolDraft';
import {openClashKeys} from '@/hooks/protocol/useProtocolFacts';
import type {ClearedQueries} from '@/lib/protocol/databaseQueries';
import {isNoConnection} from '@/lib/error-utils';
import {t} from '@/lib/copy';
import {
  fieldLabel,
  fieldsOf,
  PROTOCOL_FIELDS,
  readValue,
  sameValue,
  type Edits,
  type ProtocolClash,
  type ProtocolDocument,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {
  adopt,
  editsIn,
  holdsDraftBack,
  isUnstarted,
  keep,
  needsNewBase,
  newLedger,
  nowInTwo,
  rebase,
  refuse,
  saveBody,
  settle,
  type Ledger,
} from '@/lib/protocol/ledger';
import {protocolResolver, QUESTION_LIMIT} from '@/lib/protocol/rules';
import {filledBy, limitsHeld, SEARCH_KEYS, searchEdits, type Placement} from '@/lib/protocol/searchSave';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {
  clashesOf,
  confirmReviewType,
  conflictOf,
  fetchProtocol,
  fieldErrorsOf,
  isStale,
  markProtocol,
  restoreProtocolVersion,
  saveProtocol,
  saveSearchToProtocol,
  searchRefusalOf,
  type ProtocolMarkRequest,
} from '@/services/protocolService';
import type {StrategyRead} from '@/services/strategyService';
import {
  AccountChanged,
  clearStartText,
  forgetArrival,
  forThisAccount,
  startTextOf,
  takeArrival,
} from '@/stores/protocolStartText';

const whyFailed = (error: unknown, failure: string): string =>
  isNoConnection(error) ? t('protocolFields', 'noConnection') : failure;

/** A criterion the page put back into a list, said where it happens (see the ledger). */
function tellPutBack(putBack: {key: ProtocolFieldKey; text: string}[], labels: Record<string, string>): void {
  for (const {key, text} of putBack) {
    const side = t('protocolFields', PROTOCOL_FIELDS[key].label);
    toast.info(fillCopy(t('protocolBoard', 'putBack'), {text, side, label: fieldLabel(key, labels)}));
  }
}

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

export function useProtocolRead(projectId: string, enabled = true): UseQueryResult<ProtocolRead, Error> {
  return useQuery<ProtocolRead, Error>({...readOptions(projectId), refetchOnMount: 'always', enabled});
}

/** `busy`: another operation was in flight, nothing was sent. */
export type SaveOutcome = 'saved' | 'clash' | 'invalid' | 'failed' | 'busy';

/** `base` is what a repeat must speak for: of `typed`, the base this request carried; of `clash`, the refusal's. */
export type SearchSaveOutcome =
  /** `base`: the protocol as it was stored. */
  | {kind: 'saved'; base: number}
  | {kind: 'typed' | 'clash'; base: number; clashes: ProtocolClash[]}
  | {kind: 'strategyChanged' | 'invalid' | 'failed' | 'busy'};

interface SearchSaveAsk {
  strategy: StrategyRead;
  placement: Placement;
  /** The protocol read this save speaks for. */
  base: number;
  /** Stored values the person saw and replaces. */
  keep: ProtocolClash[];
}

/** A rejection answers `value`; a change of account is passed on. */
const unlessAccountChanged =
  <T,>(value: T) =>
  (error: unknown): T => {
    if (error instanceof AccountChanged) throw error;
    return value;
  };

/** `refused`: the server answered 409; nothing was recorded, and the page says why. */
type MarkOutcome = 'marked' | 'refused' | 'failed' | 'busy';

/** What a refused step on the marks says, by the server's code; any other code is "no longer possible". */
const markRefusal = (code: string): string => {
  if (code === 'PROTOCOL_CHANGED') return t('protocolFinal', 'changed');
  if (code === 'SCREENING_BEGUN') return t('protocolFinal', 'begun');
  return t('protocolFinal', 'notPossible');
};

export interface ProtocolDocumentApi {
  projectId: string;
  form: UseFormReturn<ProtocolDocument, {read: ProtocolRead}>;
  ledger: Ledger;
  /** A save, Keep mine, Load latest or restore is in flight; the page disables its buttons on it. */
  saving: boolean;
  /** The save note: it lives here, one place, for the life of the project's page. The save dialog reads and writes it. */
  note: string;
  setNote(note: string): void;
  /** The queries cleared by hand and not stored since. Here, as the note is: the tabs come and go with their section. */
  cleared: ClearedQueries;
  setCleared: Dispatch<SetStateAction<ClearedQueries>>;
  validate(): Promise<boolean>;
  save(note: string): Promise<SaveOutcome>;
  /** The strategy into the protocol, with the edits of its section only. It toasts nothing, and asks nothing on the page. */
  saveSearch(ask: SearchSaveAsk): Promise<SearchSaveOutcome>;
  keepMine(): Promise<SaveOutcome | 'kept'>;
  loadLatest(): Promise<boolean>;
  discard(): void;
  start(question: string): void;
  /** "Fill it in myself": the held text becomes the review question. Too long for it, the text stays held and the notice offers it. */
  startByHand(): void;
  /** Back to the start box, asked for while nothing is written or typed outside the section Searches. */
  backToStart(): void;
  /** `shownBase`: the `base_version` of the read the person saw when asking; the server refuses if anything is newer. */
  restore(number: number, shownBase: number): Promise<'restored' | 'stale' | 'failed' | 'busy'>;
  /** Records the saved review type as chosen. `changed`: somebody changed it meanwhile, and theirs shows. */
  confirmType(): Promise<'confirmed' | 'changed' | 'failed' | 'busy'>;
  /** A step on the marks. `seen`: the `base_version` and `marks.last` of the read on screen at the click. */
  mark(
    step: Pick<ProtocolMarkRequest, 'kind' | 'reason'>,
    seen: {base: number; last: number | null},
  ): Promise<MarkOutcome>;
}

/**
 * The one state of the page, mounted once the read exists, and with `key={projectId}`: the form and
 * the ledger belong to one project and are never reused for another.
 *
 * The form holds the text; the ledger (changes on load, save, refusal and choice, never on a
 * keystroke) holds the read it stands on. One operation runs at a time: save, Keep mine, Load latest,
 * restore, confirm and mark share one guard, set before the first await. While one runs no background read is
 * taken; a newer one is taken when it ends, or when the edits become empty. A finished AI draft is
 * taken over unsaved edits too, when all of them are of the section Searches.
 */
export function useProtocolDocument(projectId: string, initial: ProtocolRead): ProtocolDocumentApi {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id;
  const [ledger, setLedger] = useState<Ledger>(() => newLedger(initial));
  const [saving, setSaving] = useState(false);
  // Cleared by any stored save (Keep mine included) and by Discard; a refusal or a failure keeps it.
  const [note, setNote] = useState('');
  const [cleared, setCleared] = useState<ClearedQueries>(new Map());
  // The ledger a handler sees is always the latest one, also right after it set a new one.
  const latest = useRef(ledger);
  const busy = useRef(false);

  const form = useForm<ProtocolDocument, {read: ProtocolRead}>({
    defaultValues: initial.document,
    mode: 'onTouched',
    resolver: protocolResolver,
    context: {read: ledger.read},
  });

  const edits = (sent?: Edits): Edits => editsIn(form.getValues(), latest.current, sent);
  const commit = (next: Ledger) => {
    latest.current = next;
    setLedger(next);
  };
  const documentKey = protocolKeys.document(projectId);

  const finished = useFinishedDraft(projectId);
  // A handler that began before the draft ended must see that it did.
  const finishedNow = useRef(finished);

  /** The start box shows over unsaved edits of Searches: a draft started there lands, and they stay edits or clash. */
  const draftLands = (newest: ProtocolRead, edited: Edits): boolean => {
    const drafted = finishedNow.current ?? 0;
    return (
      drafted > (latest.current.read.version ?? 0) &&
      (newest.version ?? 0) >= drafted &&
      Object.keys(edited).length > 0 &&
      !holdsDraftBack(edited, latest.current)
    );
  };

  // A newer read (an agent's write, a colleague's save) reaches the form only when nothing is edited
  // (but see `draftLands`) and no operation is in flight; it is looked at again when either stops being true.
  const adoptNewest = () => {
    if (busy.current) return;
    const newest = queryClient.getQueryData<ProtocolRead>(documentKey);
    if (!newest || newest === latest.current.read) return;
    const edited = edits();
    const next = adopt(latest.current, newest, edited);
    if (next !== latest.current) {
      // Before the reset, whose change asks for this again.
      latest.current = next;
      form.reset(next.read.document);
      setLedger(next);
    } else if (draftLands(newest, edited)) {
      const settled = settle(latest.current, edited, newest, {});
      latest.current = settled.ledger;
      form.reset(settled.values);
      setLedger(settled.ledger);
    }
  };
  const {data} = useQuery<ProtocolRead, Error>({...readOptions(projectId), refetchOnMount: false});
  useEffect(() => {
    finishedNow.current = finished;
    if (data) adoptNewest();
  }, [data, finished, adoptNewest]);
  useEffect(
    // Once every field has heard of the change: one that hears of it after a reset would show the text before it.
    () => form.subscribe({formState: {values: true}, callback: () => queueMicrotask(adoptNewest)}),
    [form, adoptNewest],
  );

  /**
   * One operation at a time. A rejection inside it (a malformed answer, say) is a failure like any
   * other: the guard is released and the operation's own message shown.
   */
  const exclusive = async <T,>(
    busyAs: T,
    failedAs: T,
    /** What a rejection says, in the operation's own words. */
    failure: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    if (busy.current) return busyAs;
    busy.current = true;
    setSaving(true);
    const result = await operation().catch((error: unknown) => {
      if (!(error instanceof AccountChanged)) toast.error(whyFailed(error, failure));
      return failedAs;
    });
    busy.current = false;
    setSaving(false);
    adoptNewest();
    return result;
  };

  /**
   * The one rule for what the cache holds: an older read never replaces a newer one; an equal base
   * does replace (the same version can carry fresher derived parts). Returns the read the cache holds.
   */
  const keepNewest = (read: ProtocolRead): ProtocolRead => {
    const cached = queryClient.getQueryData<ProtocolRead>(documentKey);
    if (cached && cached.base_version > read.base_version) return cached;
    queryClient.setQueryData(documentKey, read);
    return read;
  };

  /**
   * A write answered: the read it returned becomes the base; edits typed meanwhile survive or clash.
   * `computed`: values the server worked out for that write. They were not on the page: a text typed
   * in one of those fields is an edit over them.
   */
  const land = async (read: ProtocolRead, sent: Edits, computed: Edits = {}): Promise<void> => {
    await forThisAccount(queryClient.cancelQueries({queryKey: documentKey}));
    if (read.base_version < latest.current.read.base_version) return;
    // A newer read that reached the cache meanwhile stays: it is adopted when the operation ends.
    keepNewest(read);
    const settled = settle(latest.current, edits(sent), read, {...sent, ...computed});
    form.reset(settled.values);
    commit(settled.ledger);
    tellPutBack(settled.putBack, read.labels);
    // The other views refetch in the background: the save is done without waiting for them.
    void invalidateProtocol(queryClient, projectId, userId);
  };

  /** The stored protocol now, never an older one than the page shows. Null when it could not be read; rejects without a connection. */
  const fetchFresh = async (): Promise<ProtocolRead | null> => {
    const result = await forThisAccount(fetchProtocol(projectId));
    if (!result.ok && isNoConnection(result.error)) throw result.error;
    if (!result.ok || result.data.base_version < latest.current.read.base_version) return null;
    // A background read asked before this one can answer after it, with the same base and an older mark.
    await forThisAccount(queryClient.cancelQueries({queryKey: documentKey}));
    return keepNewest(result.data);
  };

  /** `asked` is Load latest's alone: theirs for every waiting clash. A refused write leaves them waiting. */
  const reload = async (asked?: Edits): Promise<boolean> => {
    const read = await fetchFresh().catch(unlessAccountChanged(null));
    if (!read) return false;
    const rebased = asked ? rebase(latest.current, edits(), read, {asked}) : settle(latest.current, edits(), read, {});
    const shown = structuredClone(form.getValues());
    form.reset(rebased.values);
    commit(rebased.ledger);
    tellPutBack(rebased.putBack, read.labels);
    // A list of theirs taken can leave a criterion both where it was and where it was moved to.
    for (const {text, keys} of nowInTwo(shown, rebased.values)) {
      const labels = keys.map((key) => fieldLabel(key, read.labels)).join(' and ');
      toast.info(fillCopy(t('protocolBoard', 'inTwo'), {text, labels}));
    }
    return true;
  };

  /** A save was stored: only what was cleared after it began is still remembered. */
  const forgetCleared = () => setCleared((now) => new Map([...now].filter(([id, one]) => cleared.get(id) !== one)));

  /** The newer read `sent` must be measured from, when it needs one (`needsNewBase`). */
  const newerBase = async (sent: Edits): Promise<ProtocolRead | 'notNeeded' | 'unread'> => {
    if (!needsNewBase(latest.current, form.getValues(), sent)) return 'notNeeded';
    return (await fetchFresh()) ?? 'unread';
  };

  const transmit = async (note: string): Promise<SaveOutcome> => {
    let sent = edits();
    if (openClashKeys(sent, latest.current) !== '') return 'clash';
    if (!(await form.trigger())) return 'invalid';
    // The page takes the newer read first, keeping its values, and saves from there.
    const read = await newerBase(sent);
    if (read === 'unread') {
      toast.error(t('protocolFields', 'saveFailed'));
      return 'failed';
    }
    if (read !== 'notNeeded') {
      const rebased = rebase(latest.current, edits(), read);
      form.reset(rebased.values);
      // The note waits for the save that is stored: a clash the page found must not lose it.
      commit(rebased.ledger.clashes.length > 0 ? {...rebased.ledger, refused: {note}} : rebased.ledger);
      tellPutBack(rebased.putBack, read.labels);
      if (rebased.ledger.clashes.length > 0) return 'clash';
      sent = edits();
      // Nothing is left to store: a criterion came back to the list that stores it.
      if (Object.keys(sent).length === 0) {
        setNote('');
        if (rebased.putBack.length === 0) toast.success(t('protocol', 'saveNothing'));
        return 'saved';
      }
    }
    const ledgerSent = latest.current;
    const result = await forThisAccount(saveProtocol(projectId, saveBody(ledgerSent, sent, note)));
    if (result.ok) {
      setNote('');
      await land(result.data, sent);
      forgetCleared();
      if (result.data.version !== null) toast.success(fillCopy(t('protocol', 'savedAs'), {n: result.data.version}));
      return 'saved';
    }
    const clashes = clashesOf(result.error);
    if (clashes && clashes.length > 0) {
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
    toast.error(whyFailed(result.error, t('protocolFields', 'saveFailed')));
    return 'failed';
  };

  const save = (note: string) => exclusive<SaveOutcome>('busy', 'failed', t('protocolFields', 'saveFailed'), () => transmit(note));

  const transmitSearch = async (ask: SearchSaveAsk): Promise<SearchSaveOutcome> => {
    if (!(await form.trigger(SEARCH_KEYS))) return {kind: 'invalid'};
    const {strategy} = ask;
    const {mode} = strategy.document;
    let sent = searchEdits(edits(), mode);
    let base = ask.base;
    const chosen = new Map(ask.keep.map((clash) => [clash.key, clash]));
    const kept = latest.current.kept.filter(({key}) => (SEARCH_KEYS as string[]).includes(key) && !chosen.has(key));
    let keep = [...kept, ...ask.keep];

    // As for the page's own save, but the page is not touched: what clashes is the answer of this save.
    const before = latest.current.read;
    const read = base === before.base_version ? await newerBase(sent) : 'notNeeded';
    if (read === 'unread') return {kind: 'failed'};
    if (read !== 'notNeeded') {
      const rebased = rebase(latest.current, searchEdits(edits(), mode), read);
      // The server will take the newer read for seen, and what it fills in by itself was not.
      const moved = filledBy(mode)
        .filter((key) => !sameValue(readValue(before.document, key), readValue(read.document, key), key))
        .map((key) => ({key, current: readValue(read.document, key)}));
      const clashes = [...rebased.ledger.clashes.filter(({key}) => !moved.some((one) => one.key === key)), ...moved];
      if (clashes.length > 0) return {kind: 'clash', base: read.base_version, clashes};
      sent = searchEdits(editsIn(rebased.values, rebased.ledger), mode);
      base = read.base_version;
      keep = [];
    }

    const result = await forThisAccount(
      saveSearchToProtocol(projectId, {
        base_version: base,
        fields: fieldsOf(sent),
        note: null,
        keep,
        strategy_version: strategy.row_version,
        placement: ask.placement,
      }),
    );
    if (result.ok) {
      const filled: ProtocolFieldKey[] = ['search_strategy', ...limitsHeld(result.data, strategy)];
      const computed: Edits = Object.fromEntries(filled.map((key) => [key, readValue(result.data.document, key)]));
      await land(result.data, sent, computed);
      forgetCleared();
      // A save that only froze the strategy changed neither number the comparison is kept by.
      void queryClient.invalidateQueries({queryKey: protocolKeys.searchQueries(projectId)});
      return {kind: 'saved', base: result.data.base_version};
    }
    const refusal = searchRefusalOf(result.error);
    if (refusal?.code === 'STRATEGY_CHANGED') return {kind: 'strategyChanged'};
    if (refusal) {
      // A page with no edits takes the newer read; one that could not be read leaves the refusal as it is.
      await fetchFresh().catch(unlessAccountChanged(null));
      const {clashes} = refusal;
      return refusal.code === 'FIELD_CLASH' ? {kind: 'clash', base: refusal.base, clashes} : {kind: 'typed', base, clashes};
    }
    let placed = false;
    for (const {key, message} of fieldErrorsOf(result.error) ?? []) {
      if (!key) continue;
      form.setError(key, {type: 'server', message});
      placed = true;
    }
    return {kind: placed ? 'invalid' : 'failed'};
  };

  const saveSearch = (ask: SearchSaveAsk) =>
    exclusive<SearchSaveOutcome>({kind: 'busy'}, {kind: 'failed'}, t('protocolSearch', 'saveFailed'), async () => {
      // Who asked says how it ended: a rejection here would be a toast.
      const outcome = await transmitSearch(ask).catch(unlessAccountChanged<SearchSaveOutcome>({kind: 'failed'}));
      if (outcome.kind === 'failed') {
        // It can have been stored, or refused for a role that is gone: the page reads what is so now.
        void queryClient.invalidateQueries({queryKey: documentKey});
        void queryClient.invalidateQueries({queryKey: protocolKeys.searchQueries(projectId)});
      }
      return outcome;
    });

  const keepMine = () =>
    exclusive<SaveOutcome | 'kept'>('busy', 'failed', t('protocolFields', 'saveFailed'), async () => {
      const refused = latest.current.refused;
      commit(keep(latest.current));
      // A clash the page found itself only settles the choice: nobody pressed Save for that text.
      return refused ? transmit(refused.note) : 'kept';
    });

  const loadLatest = () =>
    exclusive(false, false, t('protocolFields', 'loadLatestFailed'), async () => {
      const loaded = await reload(edits());
      if (!loaded) toast.error(t('protocolFields', 'loadLatestFailed'));
      return loaded;
    });

  const restore = (number: number, shownBase: number) =>
    exclusive<'restored' | 'stale' | 'failed' | 'busy'>('busy', 'failed', t('protocolFields', 'restoreFailed'), async () => {
      const result = await forThisAccount(restoreProtocolVersion(projectId, number, shownBase));
      if (result.ok) {
        await land(result.data, {});
        forgetCleared();
        return 'restored';
      }
      if (isStale(result.error)) {
        if (!(await reload())) toast.error(t('protocolFields', 'restoreReloadFailed'));
        return 'stale';
      }
      toast.error(t('protocolFields', 'restoreFailed'));
      return 'failed';
    });

  const confirmType = () =>
    exclusive<'confirmed' | 'changed' | 'failed' | 'busy'>('busy', 'failed', t('protocolFields', 'confirmFailed'), async () => {
      // The saved type, never the typed one: it is what the person saw beside the button.
      const seen = latest.current.read.document.review_type;
      const result = seen ? await forThisAccount(confirmReviewType(projectId, seen)) : null;
      if (!result?.ok) {
        toast.error(t('protocolFields', 'confirmFailed'));
        return 'failed';
      }
      await land(result.data, {});
      if (result.data.document.review_type !== seen) {
        toast.info(t('protocolFrames', 'typeChanged'));
        return 'changed';
      }
      toast.success(t('protocolFrames', 'confirmed'));
      return 'confirmed';
    });

  const mark: ProtocolDocumentApi['mark'] = (step, seen) =>
    exclusive<MarkOutcome>('busy', 'failed', t('protocolFinal', 'failed'), async () => {
      const body = {...step, base_version: seen.base, last_mark: seen.last};
      const result = await forThisAccount(markProtocol(projectId, body));
      // "Try another question" depends on the mark, and a mark usually adds no version to tell by.
      const readDraftAgain = () => void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
      if (result.ok) {
        readDraftAgain();
        await land(result.data, {});
        return 'marked';
      }
      const code = conflictOf(result.error);
      if (code === null) {
        toast.error(t('protocolFinal', 'failed'));
        return 'failed';
      }
      readDraftAgain();
      // A reload that rejects is one that failed: the refusal stands.
      const loaded = await reload().catch(unlessAccountChanged(false));
      toast.error(loaded ? markRefusal(code) : t('protocolFinal', 'reloadFailed'));
      return 'refused';
    });

  const discard = () => {
    if (busy.current) return;
    setNote('');
    setCleared(new Map());
    const settled: Ledger = {...latest.current, clashes: [], kept: [], refused: null};
    const newest = queryClient.getQueryData<ProtocolRead>(documentKey);
    const next = newest ? adopt(settled, newest, {}) : settled;
    form.reset(next.read.document);
    commit(next);
  };

  /** Back to the start box. Only the caller knows that nothing is written outside Searches: see ProtocolBody. */
  const backToStart = () => commit({...latest.current, started: false});

  const start = (question: string) => {
    // Opened by hand: a draft still waiting to start by itself has been turned down.
    forgetArrival();
    commit({...latest.current, started: true});
    if (question.trim()) form.setValue('protocol_metadata.review_question' satisfies ProtocolFieldKey, question);
  };

  const startByHand = () => {
    const text = startTextOf(projectId);
    if (text.length > QUESTION_LIMIT) return start('');
    clearStartText(projectId);
    start(text);
  };

  // Something is written now: a note still waiting for the first draft read has nothing to start.
  const unstarted = isUnstarted(ledger.read);
  useEffect(() => {
    if (!unstarted) forgetArrival();
  }, [unstarted]);

  // Arrived to fill it in by hand. After `useForm`: react-hook-form finishes mounting in effects of
  // its own, which must run first.
  useEffect(() => {
    // Nothing to open: the note goes too, or the start box would send the text when it next shows.
    if (!isUnstarted(initial) || !initial.can_edit) forgetArrival();
    else if (takeArrival(projectId, 'hand')) startByHand();
    // On mount only.
  }, []);

  return {
    projectId,
    form,
    ledger,
    saving,
    note,
    setNote,
    cleared,
    setCleared,
    validate: () => form.trigger(),
    save,
    saveSearch,
    keepMine,
    loadLatest,
    discard,
    start,
    startByHand,
    backToStart,
    restore,
    confirmType,
    mark,
  };
}
