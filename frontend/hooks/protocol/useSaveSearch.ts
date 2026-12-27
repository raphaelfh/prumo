/**
 * The save of the strategy to the protocol, held above the pane that asks for it, with the question it
 * can end in. The server refuses a text typed by hand and any value the request has not seen; dates and
 * languages typed by hand it would overwrite, so the page asks about those first. One that ends while
 * the view is hidden, or its page gone, as anything but saved is told by a message that leads back.
 */
import {hashKey, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SearchSaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {strategyQueryOptions} from '@/hooks/search/useStrategyRead';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {readValue, sameValue, type Edits, type FieldValue, type ProtocolClash} from '@/lib/protocol/fields';
import {editsIn} from '@/lib/protocol/ledger';
import {
  handTypedLimits,
  sameSearch,
  SEARCH_KEYS,
  searchEdits,
  type HandTyped,
  type Placement,
  type SaveOff,
} from '@/lib/protocol/searchSave';
import {searchViewLink} from '@/lib/protocol/view';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';
import {accountNow, forThisAccount, useStartTextStore} from '@/stores/protocolStartText';
import {strategySessionOf} from '@/stores/strategyDrafts';

export type SaveQuestion =
  /** Hand-typed dates and languages, asked before anything is sent. */
  | {kind: 'limits'; base: number; limits: HandTyped[]}
  /** `limits`: the same rows, beside the text. `canAppend`: false once adding the query was refused. */
  | {kind: 'typed'; base: number; clashes: ProtocolClash[]; limits: HandTyped[]; canAppend: boolean}
  /** `placement`: what was chosen before for a text typed by hand. */
  | {kind: 'clash'; base: number; clashes: ProtocolClash[]; placement: Placement};

/** One request, and what a repeat of it carries along. */
interface Attempt {
  strategy: StrategyRead;
  placement: Placement;
  base: number;
  /** Every stored value shown so far, the newest of each field. */
  keep: ProtocolClash[];
  /** The hand-typed limits the person agreed to replace. */
  limits: HandTyped[];
  /** The page's edits of the search part when it was sent, or asked about. */
  edits: Edits;
}

export interface SaveSearch {
  save(): void;
  question: SaveQuestion | null;
  /** The strategy the question is about, which is not always the one on screen by now. */
  askedFor: StrategyRead | null;
  answer(placement: 'replace' | 'append'): void;
  dismiss(): void;
  /** Who changed the strategy, while that is said. `by` null: the person themselves. */
  changed: {by: string | null} | null;
  /** This save is on its way. */
  running: boolean;
  outcome: 'saved' | 'failed' | null;
}

const withNewest = (shown: ProtocolClash[], clashes: ProtocolClash[]): ProtocolClash[] => [
  ...new Map([...shown, ...clashes].map((clash) => [clash.key, clash])).values(),
];

/** The limits agreed to, with what the protocol was last seen to hold there. */
const withSeen = (limits: HandTyped[], keep: ProtocolClash[]): HandTyped[] =>
  limits.map((limit) => {
    const seen = keep.find(({key}) => key === limit.key);
    return seen ? {...limit, stored: String(seen.current ?? '')} : limit;
  });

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

/** `written`: what the save the protocol holds wrote in dates and languages. `off`: why nothing can be saved now. */
export function useSaveSearch(
  doc: ProtocolDocumentApi,
  draft: StrategyDraft,
  {written, off}: {written: ProtocolQueryRead['written'] | undefined; off: SaveOff | ''},
  visible: boolean,
): SaveSearch {
  const {projectId} = doc;
  const queryClient = useQueryClient();
  const guardedNavigate = useGuardedNavigate();
  // An error elsewhere on the page is not of this save.
  const goToFirstError = useGoToFirstError(doc, SEARCH_KEYS);
  const [running, setRunning] = useState(false);
  const [ended, setEnded] = useState<{outcome: 'saved'; version: number; base: number} | {outcome: 'failed'; version: number} | null>(null);
  const [asked, setAsked] = useState<{question: SaveQuestion; attempt: Attempt} | null>(null);
  const [changed, setChanged] = useState<SaveSearch['changed']>(null);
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
  const base = doc.ledger.read.base_version;
  // Said of a strategy that is no longer the one on screen, or of a protocol that has changed since.
  const strategyMoved = ended !== null && (draft.unsaved || version !== ended.version);
  if (strategyMoved || (ended?.outcome === 'saved' && base > ended.base)) setEnded(null);

  const pageEdits = (strategy: StrategyRead) =>
    searchEdits(editsIn(doc.form.getValues(), doc.ledger), strategy.document.mode);

  const end = (outcome: SearchSaveOutcome, attempt: Attempt, changer: string | null) => {
    const {kind} = outcome;
    const {strategy, placement} = attempt;
    const sent = strategy.row_version;
    if (kind === 'saved') return setEnded({outcome: 'saved', version: sent, base: outcome.base});
    const seen = now.current.visible && !gone.current;
    if (!seen) tellLeft(projectId, kind, () => guardedNavigate(searchViewLink(projectId)));
    if (kind === 'typed' || kind === 'clash') {
      const {base, clashes} = outcome;
      const keep = withNewest(attempt.keep, clashes);
      const limits = withSeen(attempt.limits, keep);
      const question: SaveQuestion =
        kind === 'typed'
          ? {kind, base, clashes, limits, canAppend: placement !== 'append'}
          : {kind, base, clashes, placement};
      return setAsked({question, attempt: {...attempt, base, keep, limits}});
    }
    if (kind === 'strategyChanged') return setChanged({by: changer});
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
    forThisAccount(doc.saveSearch({strategy, placement, base, keep}));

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
    const own = newest !== null && newest.row_version === strategySessionOf(projectId).own;
    end(outcome, attempt, own ? null : (newest?.updated_by_name ?? t('strategy', 'conflictSomeone')));
  };
  const release = () => {
    inFlight.current = false;
    setRunning(false);
  };
  /** What was said of the save before this one. */
  const forgetLast = () => {
    setEnded(null);
    setChanged(null);
  };
  const send = (attempt: Attempt) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    forgetLast();
    setAsked(null);
    toast.dismiss(toastId(projectId));
    // It rejects when the account changed: nobody is there to be told.
    void transmit(attempt).catch(release);
  };

  /** From the read the page stands on. `agreed`: limits typed by hand the person already chose to replace. */
  const begin = (strategy: StrategyRead, placement: Placement, agreed: HandTyped[]) => {
    const limits = handTypedLimits(doc.ledger.read, strategy, written);
    const attempt: Attempt = {strategy, placement, base, keep: [], limits, edits: pageEdits(strategy)};
    const isAgreed = ({key, stored}: HandTyped) => agreed.some((one) => one.key === key && one.stored === stored);
    if (limits.every(isAgreed)) return send(attempt);
    forgetLast();
    setAsked({question: {kind: 'limits', base, limits}, attempt});
  };
  const save = () => {
    if (!inFlight.current && off === '' && draft.saved) begin(draft.saved, null, []);
  };

  const answer = (choice: 'replace' | 'append') => {
    if (!asked) return;
    // The read that a refusal itself starts holds nothing up: the request names the protocol it speaks for.
    if (off !== '' && off !== 'same' && off !== 'reading') return setAsked(null);
    const {question, attempt} = asked;
    // After a clash the placement chosen before goes along.
    const placement = question.kind === 'typed' ? choice : attempt.placement;
    if (hashKey([pageEdits(attempt.strategy)]) === hashKey([attempt.edits])) return send({...attempt, placement});
    // The page was edited meanwhile. What was shown is not all that would be written over: the save starts
    // again, so that the server names every field that moved. The choice about the text holds for that text only.
    const shown = attempt.keep.find(({key}) => key === 'search_strategy');
    const text = readValue(doc.ledger.read.document, 'search_strategy');
    const sameText = shown !== undefined && sameValue(shown.current as FieldValue, text, 'search_strategy');
    begin(attempt.strategy, sameText ? placement : null, attempt.limits);
  };

  return {
    save,
    running,
    question: asked?.question ?? null,
    askedFor: asked?.attempt.strategy ?? null,
    answer,
    dismiss: () => setAsked(null),
    changed,
    outcome: ended?.outcome ?? null,
  };
}
