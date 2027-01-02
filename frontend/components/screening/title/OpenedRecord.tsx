/**
 * One record opened by its address: Look again, a record of the list, or settling one of To resolve,
 * in either phase. `recordMode` says what it offers. "Keep Exclude" writes nothing and goes back,
 * unless the note was changed, or the AI's reason to look again was served: then it is stored once more; at full text the same reason picked again does the same. Another answer,
 * or that note, waits for its save, then goes back too, or in To resolve on to the next record. Only the phase of the address is read, and it never changes while the record
 * is open: the same article may get a record in the other one.
 *
 * What was not stored stays on screen, with its note, why, and Retry, whether the queue still holds
 * it (`failed`) or gave it up (`tried`): only the person drops an answer. A record that is not in the
 * list, or may not be opened, goes back with one sentence.
 */
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';

import {Button} from '@/components/ui/button';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useNewRefusal} from '@/hooks/screening/useAnswerQueue';
import {useRecordAi} from '@/hooks/screening/useRecordAi';
import {useAiDifferences} from '@/hooks/screening/useScreeningAi';
import {useRecordTerms} from '@/hooks/screening/useRecordTerms';
import {useScreeningAssignment} from '@/hooks/screening/useScreeningAssignment';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {useOwnRedirect} from '@/hooks/useOwnRedirect';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {criterionOfAi} from '@/lib/screening/aiDecides';
import {count, unfitText} from '@/lib/screening/aiView';
import type {RuledOn} from '@/lib/screening/answerQueueTypes';
import {holdUnsavedAnswer} from '@/lib/screening/answerQueues';
import {LEFT_FULL_TEXT} from '@/lib/screening/errors';
import {hasFullTextStep} from '@/lib/screening/home';
import {readPdfFilter} from '@/lib/screening/pdfFilter';
import type {ScreeningView, Show} from '@/lib/screening/place';
import {listedReasons} from '@/lib/screening/reasons';
import {isDoorOf, recordMode, recordStatus} from '@/lib/screening/recordMode';
import {secondLookRows} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import {cn} from '@/lib/utils';
import type {ScreeningPhase} from '@/services/screeningService';

import {AiDecided} from '../ai/AiDecided';
import {useFullText} from '../fulltext/useFullText';
import {RecordStatusChip} from '../RecordStatusChip';
import type {Answer} from './AnswerMark';
import {LastInBar} from './LastInBar';
import {YourAnswer} from './LastRecord';
import {LastSettled} from './LastSettled';
import {RecordFrame, useRecordScreen, type RecordScreenProps} from './RecordFrame';
import {RECORD_GONE} from './RecordGone';
import {useOpenRecord} from './RecordRows';
import {useLeavesIncluded} from './useLeavesIncluded';
import {NotesGiven, ReasonsGiven, reasonsInUse, SettleAnswers, SettledAs, SettleNotes, whyReasonsDiffer} from './SettleAnswers';

function backLabel(view: ScreeningView, phase: ScreeningPhase): string {
  if (view === 'queue') return t('screeningRead', 'backToReading');
  if (view === 'second_look') return t('navigation', 'tabSecondLook');
  return phase === 'full_text' ? t('screeningLists', 'fullText') : t('navigation', 'tabTitleAbstract');
}

/** An answer the queue did not keep. */
interface Tried {
  decision: Answer;
  /** Of an Exclude at full text. */
  exclusionReason: string | null;
  /** What it was a ruling on; null for an answer of mine. */
  on: RuledOn | null;
  /** The answer of mine that it kept, through the door To resolve opens. */
  confirms?: string;
  /** Null when it was not sent, because another one had to be saved first. */
  error: unknown;
}

interface OpenedRecordProps extends RecordScreenProps {
  articleId: string;
  /** Where Back goes. */
  view: ScreeningView;
  /** What the list it was opened from shows; null for what it shows by itself. */
  show: Show | null;
}

export function OpenedRecord({articleId, view, show, ...props}: OpenedRecordProps) {
  const {projectId, config} = props;
  const screen = useRecordScreen(props, articleId);
  const {phase, queue, state, records, go, lastShown} = screen;
  const isFullText = phase === 'full_text';
  const [searchParams] = useSearchParams();
  const {failed} = state;
  const refusal = useNewRefusal(state);
  const row = records.data?.rows.find((candidate) => candidate.article_id === articleId);
  const id = row?.assignment_id ?? null;
  const record = useScreeningAssignment(id);
  const read = id !== null && record.data?.id === id ? record.data : null;
  const terms = useRecordTerms({projectId, criteria: screen.criteria, read});
  const inSecondLook = view === 'second_look';
  const titleList = useScreeningRecords(projectId, 'title_abstract', true);
  const textList = useScreeningRecords(projectId, 'full_text', isFullText || (inSecondLook && hasFullTextStep(config)));
  const openRow = useOpenRecord(projectId, 'second_look');

  /** An answer given here is on its way, or stored: the page leaves, so nothing more is asked about the record. */
  const [isGiven, setGiven] = useState(false);
  const ai = useRecordAi({
    projectId,
    config,
    hasMatch: screen.hasMatch,
    read: isGiven ? null : read,
    terms,
    criteria: screen.criteriaPlace,
    headingRef: screen.headingRef,
  });
  const differences = useAiDifferences(projectId, screen.hasMatch && inSecondLook);
  const difference = differences.data?.find((one) => one.assignment_id === id);
  const settle = [difference?.settle, ai.settle].find((door) => door && read && isDoorOf(door, read));

  /** Grows when an answer was not saved: Retry takes the focus, and the quiet starts again. */
  const [turn, setTurn] = useState(0);
  const [tried, setTried] = useState<Tried | null>(null);
  useEffect(() => (tried ? holdUnsavedAnswer() : undefined), [tried]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const back = (options?: {replace: boolean; state?: unknown}) => {
    if (view === 'queue') go(phase, {read: '1'}, options);
    else if (view === 'list') {
      const pdf = readPdfFilter(searchParams);
      go(phase, {...(show && {show}), ...(pdf && {pdf})}, options);
    } else go(view, {}, options);
  };
  useSetHeaderBack({label: backLabel(view, phase), onBack: () => back()});

  const refused = record.error instanceof ApiError && (record.error.status === 403 || record.error.status === 404);
  const gone = refused || (records.data !== undefined && !row && !records.isFetching);
  useOwnRedirect(gone, () => {
    // Refused because it left: that says why it is not there.
    const isLeft = tried?.error instanceof ApiError && tried.error.code === LEFT_FULL_TEXT;
    back({replace: true, state: {...RECORD_GONE, why: isLeft && refusal ? refusal : undefined}});
  });

  /** Where a stored answer leads. */
  const [onward, setOnward] = useState<(() => void) | null>(null);
  useOwnRedirect(onward !== null, () => onward?.());

  const {hasPdf, titleAnswer, onAddPdf, addPdfRef, dialog} = useFullText({
    projectId,
    isFullText,
    articleId,
    rows: records.data?.rows,
    canAdd: config.can_review,
    headingRef: screen.headingRef,
  });
  const mode = read && recordMode(read, config, isFullText ? {hasPdf} : undefined, settle);
  /** Keep is stored, not only gone back from. */
  const keepIsStored = (mode?.is === 'change' && mode.confirms !== undefined) || (mode?.is === 'settle' && mode.on.door === true);
  const stands = mode?.is === 'change' || mode?.is === 'settle' ? mode : null;
  const keep = stands?.keep;
  const keepReason = stands?.reason ?? undefined;
  // What is on its way may be about this very record, so nothing is offered on it meanwhile.
  const saving = state.unsaved && !failed;
  const here = failed !== null && failed.record.id === id;
  const unsaved = here ? (failed.decision as Answer) : tried?.decision;
  const unsavedReason = (here ? failed.exclusionReason : tried?.exclusionReason) ?? undefined;
  const isUnsavedKept = unsaved === keep && unsavedReason === keepReason;
  /** Said and offered again only once the other answer, on its way now, is saved. */
  const waited = saving ? null : tried;
  /** The note of the answer that stands. Of a ruling, the server shows none. */
  const kept = (mode?.is === 'change' && read?.my_decision?.rationale) || '';
  const note = (id && state.notes[id]) ?? kept;
  /** Keep changes nothing: the note is as it was, or was typed for another answer, which is dropped. */
  const onlyKeeps = note.trim() === kept.trim() || (unsaved !== undefined && !isUnsavedKept);

  /** In To resolve the record after this one, as listed now. */
  const looks = secondLookRows(titleList.data?.rows, textList.data?.rows, differences.data);
  const at = looks.findIndex((look) => look.assignment_id === id);
  const next = inSecondLook && at >= 0 ? looks[at + 1] : undefined;

  const isKept = (decision: Answer, reason: string | null) => decision === keep && (reason ?? undefined) === keepReason;

  /** Retry sends what was given, on what was seen `then`; an answer pressed now is given on what shows now. */
  const send = (decision: Answer, exclusionReason: string | null, then?: Tried) => {
    if (!row || !read || !mode) return;
    const {assignment_id, first_author, publication_year, title, queue_rank} = row;
    const ref = {
      id: assignment_id,
      articleId,
      name: recordName(first_author, publication_year, title),
      rank: queue_rank,
      // Whatever list it stands in, this screen brought it.
      order: null,
    };
    const isPlain = isKept(decision, exclusionReason) && onlyKeeps;
    const keeps = isPlain && here && !keepIsStored;
    const given = {decision, exclusionReason, note: keeps ? kept : note};
    let confirms: string | undefined;
    if (then) confirms = then.confirms;
    else if (isPlain && mode.is === 'change') confirms = mode.confirms;
    let on: RuledOn | null = null;
    if (then) on = then.on;
    else if (mode.is === 'settle') on = mode.on;
    // The record takes nothing more: what was not saved is sent as what it was, an answer or a ruling.
    else if (mode.is === 'read_only') on = (here ? failed.on : tried?.on) ?? null;
    setTried(null);
    setGiven(true);
    const stored = on ? queue.rule(ref, {...given, ...on, keeps}) : queue.change(ref, {...given, keeps, confirms});
    void stored.then((isStored) => ended(isStored, {decision, exclusionReason, on, confirms}));
  };

  const ended = (isStored: boolean, sent: Omit<Tried, 'error'>) => {
    if (!mounted.current) return;
    if (isStored) {
      setOnward(() => () => (next ? openRow(next, looks, {replace: true}) : back({replace: true})));
      return;
    }
    setGiven(false);
    setTurn((previous) => previous + 1);
    const now = queue.snapshot();
    if (now.failed?.record.id === id) return;
    const isRefused = now.notice?.kind === 'refused' && now.notice.record.id === id;
    const error = isRefused && now.notice && 'error' in now.notice ? now.notice.error : null;
    // Told of a colleague's ruling, the person has now seen it.
    const told = error instanceof ApiError ? error.details?.ruling : undefined;
    setTried({...sent, on: sent.on && typeof told === 'string' ? {...sent.on, seen: told} : sent.on, error});
    if (isRefused) void record.refetch();
  };

  const retryFailed = () => {
    if (!failed) return;
    const {decision, exclusionReason, on} = failed;
    if (here) setGiven(true);
    void queue.retry().then((isStored) => {
      if (here) ended(isStored, {decision: decision as Answer, exclusionReason, on});
      else if (mounted.current) setTurn((previous) => previous + 1);
    });
  };

  let retry: (() => void) | undefined;
  if (failed?.retry) retry = retryFailed;
  else if (failed && !here) {
    // It is given again on its own page.
    const place: Record<string, string> = failed.kind === 'answer' ? {read: '1'} : {article: failed.record.articleId};
    retry = () => go(phase, place);
  } else if (!failed && waited) retry = () => send(waited.decision, waited.exclusionReason, waited);

  const {ask: askToLeave, question: leaveQuestion} = useLeavesIncluded(state);
  /** Undo takes back my answer to this very record, also once the line names another one that I settled since. */
  const canUndoThis =
    id !== null && (state.given ? state.given.record.id === id : state.undoable?.assignment_id === id);
  const undo = () =>
    void askToLeave(
      canUndoThis ? row : records.data?.rows.find((one) => one.article_id === lastShown?.articleId),
      'undo',
      () =>
        void queue.undo().then((undone) => {
          if (undone && mounted.current) go(phase, {read: '1'});
        }),
    );
  // The bar has no Look again at the record it closes.
  const lookAgain =
    lastShown && lastShown.articleId !== articleId
      ? () => go(phase, {...(view === 'queue' ? {read: '1'} : {}), article: lastShown.articleId})
      : undefined;

  let offered: readonly Answer[] | undefined;
  if (mode?.is === 'read_only') offered = unsaved ? [unsaved] : [];
  else offered = mode?.offered;

  // `U` only where the line names the answer it takes back: here that may be one on another record.
  let undoes = (canUndoThis || lastShown?.undo === true) && !tried;
  if (mode?.is === 'settle') undoes = false;
  else if (mode?.is === 'read_only' || (isFullText && mode?.is === 'change')) undoes = undoes && canUndoThis;

  const given = isFullText && read ? reasonsInUse(read, keepReason, mode?.is === 'settle') : [];
  const {give, waits, asked, ask, pick, cancel, askRef} = useAnswerKeys({
    subject: read !== null && !saving ? turn : null,
    openView: screen.openView,
    offered,
    keep,
    keepReason,
    reasons: isFullText ? listedReasons(read?.exclusion_reasons ?? [], given) : undefined,
    refusal,
    onAnswer: (decision, picked) => {
      const reason = picked ?? null;
      // With a change that failed, Keep takes it back: it may have arrived.
      if (isKept(decision, reason) && onlyKeeps && !here && !keepIsStored) back();
      // Asked first, the reason of an Exclude stays open behind the question.
      else return askToLeave(row, decision, () => send(decision, reason));
      return true;
    },
    // Another view that is open makes room for the question, as Esc does.
    onAsk: () => {
      if (screen.openView !== null) screen.panel.close();
    },
    onRetry: retry,
    onUndo: undoes ? undo : undefined,
    onLookAgain: lookAgain,
    onBack: screen.closeSheet ?? back,
    onCriterion: ai.onCriterion,
    onShowNow: ai.onShowNow,
    onMarks: terms.toggleMarks,
    onKeys: screen.toggleKeys,
    onTerms: screen.toggleTerms,
    onLine: screen.openAtLine,
    scrollBox: isFullText ? screen.scrollBox : undefined,
  });

  let unread;
  if (record.isError && !refused) {
    unread = {text: t('screeningRead', 'recordNotLoaded'), focus: true, onRetry: () => void record.refetch()};
  } else if (records.data === undefined && records.isError) {
    unread = {text: t('screeningHome', 'loadError'), focus: true, onRetry: () => void records.refetch()};
  }

  /** What somebody settled: a new answer here changes it. */
  const ruled = read?.outcome?.kind === 'arbitrated' ? read.outcome : null;
  let settles: ReactNode = null;
  if (read && mode?.is === 'settle') {
    // Agreed without a ruling, at full text the reason that stands is what may change.
    settles =
      isFullText && keep && !ruled ? <YourAnswer agreed answer={keep} reason={keepReason} /> : <SettleAnswers read={read} />;
  }
  const undoThis = canUndoThis && (
    <Button type="button" variant="ghost" size="xs" className="shrink-0" onKeyDown={refuseHeldEnter} onClick={undo}>
      {t('screeningRead', 'undo')}
    </Button>
  );
  let line: ReactNode = (lastShown || screen.isChecking) && (
    <LastInBar
      projectId={projectId}
      config={config}
      isChecking={screen.isChecking}
      last={lastShown}
      hasMatch={screen.hasMatch}
      notice={state.notice}
      hasReason={isFullText}
      onLookAgain={lookAgain}
      onUndo={lastShown?.undo ? undo : undefined}
    />
  );
  if (settles) line = settles;
  // The next one loads: the list does not name the ruling just given, and an older answer would mislead.
  else if (inSecondLook && !read) line = null;
  else if (mode?.is === 'change' && (isFullText || (canUndoThis && !lastShown?.undo))) {
    line = (
      <div className="flex min-w-0 items-center gap-2">
        <YourAnswer answer={mode.keep} reason={keepReason} />
        {undoThis}
      </div>
    );
  } else if (read && row && read.outcome?.kind === 'ai') {
    const criterion = criterionOfAi(row, config);
    line = (
      <div className="flex min-w-0 flex-col text-[13px] leading-5 @[50rem]/answerbar:items-end">
        <AiDecided decision={read.outcome.decision} />
        {criterion && <p className="line-clamp-2 max-w-full wrap-anywhere text-muted-foreground">{criterion}</p>}
        {mode?.is === 'read_only' && mode.sentence && <p>{mode.sentence}</p>}
      </div>
    );
  } else if (read && row && mode?.is === 'read_only') {
    line = (
      <div className="flex min-w-0 items-center gap-2">
        {/* Beside Undo a narrow bar has no room for it: the sentence is what must be read whole. */}
        <span className={cn('shrink-0', canUndoThis && 'sr-only @[35rem]/answerbar:not-sr-only')}>
          <RecordStatusChip
            status={recordStatus(read)}
            arbitrated={read.outcome?.kind === 'arbitrated'}
            held={row.held_as_duplicate}
            selectedElsewhere={row.selected_elsewhere}
          />
        </span>
        {mode.sentence && (
          // The reason comes last: a long one is cut, never the sentence.
          <p className="line-clamp-2 leading-5 wrap-anywhere">
            {isFullText && read.outcome?.exclusion_reason
              ? t('screeningRead', 'closedReason')
                  .replace('{{sentence}}', mode.sentence)
                  .replace('{{reason}}', () => read.outcome!.exclusion_reason!)
              : mode.sentence}
          </p>
        )}
        {undoThis}
      </div>
    );
  }

  // The last record has it in its own line, with Undo; one that I answered before I settled another has not.
  const why = ai.why ?? (difference ? unfitText({kind: 'nothing_against', criteria: difference.unclear}) : null);
  if (why && read && keepIsStored && stands?.keep && (settles || !(canUndoThis && lastShown?.undo))) {
    line = (
      <div className="flex min-w-0 flex-col text-[13px] leading-5 @[50rem]/answerbar:items-end">
        {/* The bar has two lines: the answers stay in To resolve and in the notes. */}
        {settles && ruled ? (
          <SettledAs outcome={ruled} />
        ) : (
          (settles ?? (
            <div className="flex min-w-0 items-center gap-2">
              <YourAnswer answer={stands.keep} />
              {undoThis}
            </div>
          ))
        )}
        <p className="max-w-full truncate text-muted-foreground">{why}</p>
      </div>
    );
  }

  const takesAnswer = mode !== null && offered?.length !== 0;
  // A first answer has Add PDF in the bar, as in the queue.
  const isAddInBar = mode?.is === 'answer';
  // The button keeps the reason that stands: another one that was not saved is not its own.
  const isOtherReason = unsaved === keep && !isUnsavedKept;
  let fullText;
  if (isFullText) {
    let said: string | null = null;
    if (read?.copies_differ) said = t('screening', 'copiesDiffer');
    // The other differences are there to see in the line.
    else if (read && mode?.is === 'settle' && !keep) said = whyReasonsDiffer(read);
    fullText = {
      hasPdf,
      titleAnswer,
      given,
      said,
      addPdf: onAddPdf && !isAddInBar ? {onAddPdf, addPdfRef} : undefined,
    };
  }
  let left: string | undefined;
  if (at >= 0) left = fill(t('screeningLists', 'secondLookMany'), {n: count(looks.length)});
  else if (mode?.is === 'answer' && !inSecondLook) left = fill(t('screeningHome', 'left'), {n: count(state.left)});
  return (
    <>
      <RecordFrame
        screen={screen}
        read={read}
        unread={unread}
        turn={turn}
        terms={terms}
        ai={ai}
        left={left}
        above={inSecondLook && <LastSettled projectId={projectId} config={config} openArticle={articleId} />}
        fullText={fullText}
        question={isFullText ? {asked, isRefused: false, onPick: pick, onCancel: cancel} : undefined}
        note={takesAnswer && id ? {id, text: note, closed: saving} : undefined}
        bar={{
          answers: takesAnswer
            ? {
                onAnswer: give,
                offered,
                keep,
                changes: mode?.is === 'settle' && keep !== undefined,
                unsaved: saving || isOtherReason ? undefined : unsaved,
                onAddPdf: isAddInBar ? onAddPdf : undefined,
                addPdfRef: isAddInBar ? addPdfRef : undefined,
              }
            : undefined,
          onChangeReason: keepReason ? ask : undefined,
          askRef,
          refusal,
          waits: takesAnswer ? waits : null,
          saving,
        }}
        notSaved={
          failed || waited
            ? {
                record: failed && !here ? failed.record.name : undefined,
                error: failed ? failed.error : waited?.error,
                reason: !failed && waited?.error === null ? t('screeningRead', 'otherNotSaved') : undefined,
                onRetry: retry,
              }
            : undefined
        }
        decidesOn={
          <>
            {settles}
            {unsaved && unsavedReason && <YourAnswer answer={unsaved} reason={unsavedReason} />}
          </>
        }
        line={line}
      >
        {read && !isFullText && mode?.is === 'settle' && (
          <>
            {ruled && <ReasonsGiven read={read} />}
            <SettleNotes read={read} />
          </>
        )}
        {read && isFullText && (
          <>
            <ReasonsGiven read={read} />
            {mode?.is === 'settle' && <NotesGiven read={read} />}
          </>
        )}
      </RecordFrame>
      {dialog}
      {leaveQuestion}
    </>
  );
}
