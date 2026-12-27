/**
 * The save of the strategy to the protocol, held above the pane that asks for it, with the question it
 * can end in. The server refuses a text typed by hand and any value the request has not seen; dates and
 * languages typed by hand it would overwrite, so the page asks about those first. One that ends while
 * the view is hidden, or its page gone, as anything but saved is told by a message that leads back.
 */
import {hashKey, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SearchSaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {strategyQueryOptions} from '@/hooks/search/useStrategyRead';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {readValue, sameValue, type Edits, type FieldValue, type ProtocolClash} from '@/lib/protocol/fields';
import {editsIn} from '@/lib/protocol/ledger';
import {
  blockingEdit,
  handTypedLimits,
  sameSearch,
  SEARCH_KEYS,
  searchEdits,
  type HandTyped,
  type Placement,
  type SaveOff,
} from '@/lib/protocol/searchSave';
import {searchViewLink} from '@/lib/protocol/view';
import {sameDocument, type StrategyDocument} from '@/lib/search/strategyDocument';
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
  /** What changed under the save, while that is said: the strategy, `by` somebody or (null) the person themselves, or their edits. */
  changed: {by: string | null} | 'edits' | null;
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
  const [ended, setEnded] = useState<
    | {outcome: 'saved'; version: number; base: number}
    /** `document`: what was on screen as it was said, which can be newer than what was sent. */
    | {outcome: 'failed'; document: StrategyDocument | null}
    | null
  >(null);
  const [asked, setAsked] = useState<{question: SaveQuestion; attempt: Attempt} | null>(null);
  const [changed, setChanged] = useState<SaveSearch['changed']>(null);
  /** The page had edits of the search since *youEdited* was said. */
  const [editsSeen, setEditsSeen] = useState(false);
  const inFlight = useRef(false);
  /** The page's own edits of the search part. */
  const pageEdits = (strategy: StrategyRead) =>
    searchEdits(editsIn(doc.form.getValues(), doc.ledger), strategy.document.mode);
  /** They are no longer those of the attempt, or a field the strategy fills has one now. */
  const editsMoved = ({strategy, edits}: Attempt) =>
    hashKey([pageEdits(strategy)]) !== hashKey([edits]) ||
    blockingEdit(editsIn(doc.form.getValues(), doc.ledger), strategy.document.mode) !== null;
  // What a save that ends finds: the page as it is then, not as it was at the press.
  const {document} = draft;
  const now = useRef({visible, goToFirstError, document, editsMoved});
  useEffect(() => {
    now.current = {visible, goToFirstError, document, editsMoved};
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
  // "Saved" is of the strategy and the protocol that were saved. A failure stays until the next change of what was on screen then.
  const savedMoved = ended?.outcome === 'saved' && (draft.unsaved || version !== ended.version || base > ended.base);
  const same = (one: StrategyDocument | null) => one === document || (one !== null && document !== null && sameDocument(one, document));
  if (savedMoved || (ended?.outcome === 'failed' && !same(ended.document))) setEnded(null);

  // It asks to check the edits: gone or stored, there is nothing to check. Not before there were any: taking one back is an edit too.
  const mode = draft.saved?.document.mode;
  const hasEdits = useProtocolFact(
    doc,
    (edits) => Object.keys(searchEdits(edits, mode)).length > 0 || blockingEdit(edits, mode) !== null,
  );
  if (editsSeen !== (changed === 'edits' && (editsSeen || hasEdits))) setEditsSeen(!editsSeen);
  else if (editsSeen && !hasEdits) setChanged(null);

  const end = (outcome: SearchSaveOutcome, attempt: Attempt, change: SaveSearch['changed']) => {
    const {kind} = outcome;
    const {strategy, placement} = attempt;
    if (kind === 'saved') return setEnded({outcome: 'saved', version: strategy.row_version, base: outcome.base});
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
    if (kind === 'strategyChanged') return setChanged(change);
    // The field says what is wrong with it.
    const atField = seen && kind === 'invalid' && now.current.goToFirstError();
    if (!atField) setEnded({outcome: 'failed', document: now.current.document});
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

  /** Sends, and once more by itself when neither what the strategy writes nor the page's edits have changed. */
  const transmit = async (first: Attempt): Promise<void> => {
    let attempt = first;
    let outcome = await request(attempt);
    let newest: StrategyRead | null = null;
    let edited = false;
    if (outcome.kind === 'strategyChanged' && !gone.current) {
      newest = await readStrategy();
      const same = newest !== null && !gone.current && sameSearch(attempt.strategy, newest);
      // The repeat would carry edits that were not there when the person pressed or answered.
      edited = same && now.current.editsMoved(attempt);
      if (newest && same && !edited) {
        attempt = {...attempt, strategy: newest};
        outcome = await request(attempt);
        if (outcome.kind === 'strategyChanged' && !gone.current) newest = await readStrategy();
      }
      if (outcome.kind === 'strategyChanged' && !newest) outcome = {kind: 'failed'};
    }
    release();
    const own = newest !== null && newest.row_version === strategySessionOf(projectId).own;
    const by = own ? null : (newest?.updated_by_name ?? t('strategy', 'conflictSomeone'));
    end(outcome, attempt, edited ? 'edits' : {by});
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
