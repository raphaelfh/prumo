/**
 * The save of the strategy to the protocol, held above the pane that asks for it, with the question it
 * can end in. The server refuses a text typed by hand and any value the request has not seen; dates and
 * languages typed by hand it would overwrite, so the page asks about those first. One that ends while
 * the view is hidden, or its page gone, as anything but saved is told by a message that leads back.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SearchSaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {strategyQueryOptions} from '@/hooks/search/useStrategyRead';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import type {ProtocolClash} from '@/lib/protocol/fields';
import {handTypedLimits, sameSearch, SEARCH_KEYS, type HandTyped} from '@/lib/protocol/searchSave';
import {searchViewLink} from '@/lib/protocol/view';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';
import {accountNow, forThisAccount, useStartTextStore} from '@/stores/protocolStartText';

export type SaveQuestion =
  /** Hand-typed dates and languages, asked before anything is sent. */
  | {kind: 'limits'; base: number; limits: HandTyped[]}
  /** `limits`: the same rows, beside the text. `canAppend`: false once adding the query was refused. */
  | {kind: 'typed'; base: number; clashes: ProtocolClash[]; limits: HandTyped[]; canAppend: boolean}
  | {kind: 'clash'; base: number; clashes: ProtocolClash[]};

/** One request, and what a repeat of it carries along. */
interface Attempt {
  strategy: StrategyRead;
  placement: 'replace' | 'append' | null;
  base: number;
  /** Every stored value shown so far, the newest of each field. */
  keep: ProtocolClash[];
  /** The hand-typed limits the person agreed to replace. */
  limits: HandTyped[];
}

export interface SaveSearch {
  save(): void;
  question: SaveQuestion | null;
  /** The strategy the question is about, which is not always the one on screen by now. */
  askedFor: StrategyRead | null;
  answer(placement: 'replace' | 'append'): void;
  dismiss(): void;
  /** Who changed the strategy, while that is said. */
  changedBy: string | null;
  /** This save is on its way. */
  running: boolean;
  outcome: 'saved' | 'failed' | null;
}

const withNewest = (shown: ProtocolClash[], clashes: ProtocolClash[]): ProtocolClash[] => [
  ...new Map([...shown, ...clashes].map((clash) => [clash.key, clash])).values(),
];

const toastId = (projectId: string) => `search-save-${projectId}`;

/** Names no query, field value or concept: it is read anywhere in the app. */
function tellLeft(projectId: string, kind: SearchSaveOutcome['kind'], openSearch: () => void): void {
  const why = kind === 'typed' || kind === 'clash' ? 'leftChoose' : kind === 'invalid' ? 'leftRefused' : 'saveFailed';
  const id = toastId(projectId);
  const account = accountNow();
  // It goes with the account it was told to.
  const stop = useStartTextStore.subscribe((now) => {
    if (now.account === account) return;
    stop();
    toast.dismiss(id);
  });
  toast.error(t('protocolSearch', 'leftNotSaved'), {
    id,
    description: t('protocolSearch', why),
    duration: Infinity,
    onDismiss: () => stop(),
    action: {
      label: t('protocolSearch', 'openSearch'),
      onClick: (event) => {
        // The page there may ask first: the message goes once Search is open.
        event.preventDefault();
        openSearch();
      },
    },
  });
}

/** `query`: what the protocol holds, compared with this strategy. Until it is read nothing is saved. */
export function useSaveSearch(
  doc: ProtocolDocumentApi,
  draft: StrategyDraft,
  query: ProtocolQueryRead | undefined,
  visible: boolean,
): SaveSearch {
  const {projectId} = doc;
  const queryClient = useQueryClient();
  const guardedNavigate = useGuardedNavigate();
  // An error elsewhere on the page is not of this save.
  const goToFirstError = useGoToFirstError(doc, SEARCH_KEYS);
  const [running, setRunning] = useState(false);
  const [ended, setEnded] = useState<{outcome: 'saved' | 'failed'; version: number} | null>(null);
  const [asked, setAsked] = useState<{question: SaveQuestion; attempt: Attempt} | null>(null);
  const [changedBy, setChangedBy] = useState<string | null>(null);
  const inFlight = useRef(false);
  // What a save that ends finds: the view as it is then, not as it was at the press.
  const now = useRef({visible, goToFirstError});
  useEffect(() => {
    now.current = {visible, goToFirstError};
  });
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  useEffect(() => {
    // On screen again: the message that led here is answered.
    if (visible) toast.dismiss(toastId(projectId));
  }, [visible, projectId]);

  const version = draft.saved?.row_version;
  // The strategy was edited: what was saved is no longer what is on screen.
  if (ended?.outcome === 'saved' && (draft.unsaved || version !== ended.version)) setEnded(null);

  const end = (outcome: SearchSaveOutcome, attempt: Attempt, changer: string) => {
    const {kind} = outcome;
    const {strategy, limits, placement} = attempt;
    const sent = strategy.row_version;
    if (kind === 'saved') return setEnded({outcome: 'saved', version: sent});
    const seen = now.current.visible && !gone.current;
    if (!seen) tellLeft(projectId, kind, () => guardedNavigate(searchViewLink(projectId)));
    if (kind === 'typed' || kind === 'clash') {
      const {base, clashes} = outcome;
      const question: SaveQuestion =
        kind === 'typed' ? {kind, base, clashes, limits, canAppend: placement !== 'append'} : {kind, base, clashes};
      return setAsked({question, attempt: {...attempt, base, keep: withNewest(attempt.keep, clashes)}});
    }
    if (kind === 'strategyChanged') return setChangedBy(changer);
    // The field says what is wrong with it.
    const atField = seen && kind === 'invalid' && now.current.goToFirstError();
    if (!atField) setEnded({outcome: 'failed', version: sent});
  };

  /** The strategy as the server has it now, which puts it on screen too. Null when it could not be read. */
  const readStrategy = () =>
    forThisAccount(
      // Without `staleTime` the cache would answer with the one that was refused.
      queryClient.fetchQuery({...strategyQueryOptions(queryClient, projectId), staleTime: 0}).then(
        (page) => page.strategy,
        () => null,
      ),
    );
  const request = ({strategy, placement, base, keep}: Attempt) =>
    forThisAccount(doc.saveSearch({strategyVersion: strategy.row_version, placement, base, keep}));

  /** Sends, and once more by itself when the strategy changed in nothing that is written. */
  const transmit = async (first: Attempt): Promise<void> => {
    let attempt = first;
    let outcome = await request(attempt);
    let newest: StrategyRead | null = null;
    if (outcome.kind === 'strategyChanged' && !gone.current) {
      newest = await readStrategy();
      if (newest && !gone.current && sameSearch(attempt.strategy, newest)) {
        attempt = {...attempt, strategy: newest};
        outcome = await request(attempt);
        if (outcome.kind === 'strategyChanged' && !gone.current) newest = await readStrategy();
      }
      if (outcome.kind === 'strategyChanged' && !newest) outcome = {kind: 'failed'};
    }
    release();
    end(outcome, attempt, newest?.updated_by_name ?? t('strategy', 'conflictSomeone'));
  };
  const release = () => {
    inFlight.current = false;
    setRunning(false);
  };
  const send = (attempt: Attempt) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    setEnded(null);
    setChangedBy(null);
    setAsked(null);
    toast.dismiss(toastId(projectId));
    // It rejects when the account changed: nobody is there to be told.
    void transmit(attempt).catch(release);
  };

  const save = () => {
    const strategy = draft.saved;
    if (inFlight.current || !query || !strategy) return;
    const base = doc.ledger.read.base_version;
    const limits = handTypedLimits(doc.ledger.read, strategy, query.written);
    const attempt: Attempt = {strategy, placement: null, base, keep: [], limits};
    if (limits.length > 0) setAsked({question: {kind: 'limits', base, limits}, attempt});
    else send(attempt);
  };

  return {
    save,
    running,
    question: asked?.question ?? null,
    askedFor: asked?.attempt.strategy ?? null,
    answer(placement) {
      // After a clash the placement chosen before goes along.
      if (asked) send(asked.question.kind === 'typed' ? {...asked.attempt, placement} : asked.attempt);
    },
    dismiss: () => setAsked(null),
    changedBy,
    outcome: ended?.outcome ?? null,
  };
}
