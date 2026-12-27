/**
 * One record opened by its address: Look again, a record of All records, or settling one of Second
 * look. `recordMode` says what it offers. "Keep Exclude" writes nothing and goes back, unless the note
 * was changed. Another answer, or that note, waits for its save, then goes back too, or in Second look
 * on to the next record.
 *
 * What was not stored stays on screen, with its note, why, and Retry, whether the queue still holds
 * it (`failed`) or gave it up (`tried`): only the person drops an answer. A record that is not in the
 * list, or may not be opened, goes back with one sentence.
 */
import {useEffect, useRef, useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useNewRefusal} from '@/hooks/screening/useAnswerQueue';
import {useScreeningAssignment} from '@/hooks/screening/useScreeningAssignment';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {RuledOn} from '@/lib/screening/answerQueue';
import {holdUnsavedAnswer} from '@/lib/screening/answerQueues';
import {hasFullTextStep} from '@/lib/screening/home';
import type {ScreeningView} from '@/lib/screening/place';
import {recordMode, recordStatus} from '@/lib/screening/recordMode';
import {secondLookRows} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import {cn} from '@/lib/utils';

import {RecordStatusChip} from '../RecordStatusChip';
import type {Answer} from './AnswerMark';
import {LastRecord} from './LastRecord';
import {RecordFrame, useRecordScreen, type RecordScreenProps} from './RecordFrame';
import {RECORD_GONE} from './RecordGone';
import {useOpenRecord} from './RecordRows';
import {SettleAnswers, SettleNotes} from './SettleAnswers';

function backLabel(view: ScreeningView): string {
  if (view === 'queue') return t('screeningRead', 'backToReading');
  if (view === 'second_look') return t('navigation', 'tabSecondLook');
  return view === 'all_records' ? t('screeningLists', 'allRecordsTitle') : t('navigation', 'tabTitleAbstract');
}

/** An answer the queue did not keep. */
interface Tried {
  decision: Answer;
  /** What it was a ruling on; null for an answer of mine. */
  on: RuledOn | null;
  /** Null when it was not sent, because another one had to be saved first. */
  error: unknown;
}

interface OpenedRecordProps extends RecordScreenProps {
  articleId: string;
  /** Where Back goes. */
  view: ScreeningView;
}

export function OpenedRecord({articleId, view, ...props}: OpenedRecordProps) {
  const {projectId, config} = props;
  const screen = useRecordScreen(props);
  const {queue, state, records, go, lastShown} = screen;
  const {failed} = state;
  const refusal = useNewRefusal(state);
  const row = records.data?.rows.find((candidate) => candidate.article_id === articleId);
  const id = row?.assignment_id ?? null;
  const record = useScreeningAssignment(id);
  const read = id !== null && record.data?.id === id ? record.data : null;
  const inSecondLook = view === 'second_look';
  const fullText = useScreeningRecords(
    projectId,
    'full_text',
    inSecondLook && hasFullTextStep(config),
  );
  const openRow = useOpenRecord(projectId, 'second_look');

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
    if (view === 'queue') go('title_abstract', {read: '1'}, options);
    else go(view === 'home' ? 'title_abstract' : view, {}, options);
  };
  useSetHeaderBack({label: backLabel(view), onBack: () => back()});

  const refused = record.error instanceof ApiError && (record.error.status === 403 || record.error.status === 404);
  const gone = refused || (records.data !== undefined && !row && !records.isFetching);
  const leaveGone = useRef(() => {});
  useEffect(() => {
    leaveGone.current = () => back({replace: true, state: RECORD_GONE});
  });
  useEffect(() => {
    if (gone) leaveGone.current();
  }, [gone]);

  const mode = read && recordMode(read, config);
  const keep = mode?.is === 'change' || mode?.is === 'settle' ? mode.keep : undefined;
  // What is on its way may be about this very record, so nothing is offered on it meanwhile.
  const saving = state.unsaved && !failed;
  const here = failed !== null && failed.record.id === id;
  const unsaved = here ? (failed.decision as Answer) : tried?.decision;
  /** Said and offered again only once the other answer, on its way now, is saved. */
  const waited = saving ? null : tried;
  /** The note of the answer that stands. Of a ruling, the server shows none. */
  const kept = (mode?.is === 'change' && read?.my_decision?.rationale) || '';
  const note = (id && state.notes[id]) ?? kept;
  /** Keep changes nothing: the note is as it was, or was typed for another answer, which is dropped. */
  const onlyKeeps = note.trim() === kept.trim() || (unsaved !== undefined && unsaved !== keep);

  /** In Second look the record after this one, as listed now. */
  const looks = secondLookRows(records.data?.rows, fullText.data?.rows);
  const at = looks.findIndex((look) => look.assignment_id === id);
  const next = inSecondLook && at >= 0 ? looks[at + 1] : undefined;

  /** Retry sends what was given, on what was seen `then`; an answer pressed now is given on what shows now. */
  const send = (decision: Answer, then?: Tried) => {
    if (!row || !read || !mode) return;
    const {assignment_id, first_author, publication_year, title, queue_rank} = row;
    const ref = {
      id: assignment_id,
      articleId,
      name: recordName(first_author, publication_year, title),
      rank: queue_rank,
    };
    const keeps = decision === keep && onlyKeeps && here;
    const given = {
      decision,
      note: keeps ? kept : note,
      aiSuggestionId: read.ai_suggestion?.id,
    };
    let on: RuledOn | null = null;
    if (then) on = then.on;
    else if (mode.is === 'settle') on = mode.on;
    // The record takes nothing more: what was not saved is sent as what it was, an answer or a ruling.
    else if (mode.is === 'read_only') on = (here ? failed.on : tried?.on) ?? null;
    setTried(null);
    const stored = on ? queue.rule(ref, {...given, ...on, keeps}) : queue.change(ref, {...given, keeps});
    void stored.then((isStored) => ended(isStored, {decision, on}));
  };

  const ended = (isStored: boolean, sent: Omit<Tried, 'error'>) => {
    if (!mounted.current) return;
    if (isStored) {
      if (next) openRow(next, next.phase === 'full_text' ? 'full_text' : 'second_look', {replace: true});
      else back({replace: true});
      return;
    }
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
    const {decision, on} = failed;
    void queue.retry().then((isStored) => {
      if (here) ended(isStored, {decision: decision as Answer, on});
      else if (mounted.current) setTurn((previous) => previous + 1);
    });
  };

  let retry: (() => void) | undefined;
  if (failed?.retry) retry = retryFailed;
  else if (failed && !here) {
    // It is given again on its own page.
    const place: Record<string, string> = failed.kind === 'answer' ? {read: '1'} : {article: failed.record.articleId};
    retry = () => go('title_abstract', place);
  } else if (!failed && waited) retry = () => send(waited.decision, waited);

  const undo = () =>
    void queue.undo().then((undone) => {
      if (undone && mounted.current) go('title_abstract', {read: '1'});
    });
  // The bar has no Look again at the record it closes.
  const lookAgain =
    lastShown && lastShown.articleId !== articleId
      ? () => go('title_abstract', {...(view === 'queue' ? {read: '1'} : {}), article: lastShown.articleId})
      : undefined;

  let offered: readonly Answer[] | undefined;
  if (mode?.is === 'settle') offered = mode.offered;
  else if (mode?.is === 'read_only') offered = unsaved ? [unsaved] : [];

  const canUndoThis = lastShown?.undo === true && lastShown.articleId === articleId;
  // `U` only where the line names the answer it takes back: here that may be one on another record.
  let undoes = lastShown?.undo === true && !tried;
  if (mode?.is === 'settle') undoes = false;
  else if (mode?.is === 'read_only') undoes = undoes && canUndoThis;

  const {give, waits} = useAnswerKeys({
    subject: read !== null && !saving ? turn : null,
    openView: screen.openView,
    offered,
    keep,
    onAnswer: (decision) => {
      // With a change that failed, Keep takes it back: it may have arrived.
      if (decision === keep && onlyKeeps && !here) back();
      else send(decision);
    },
    onRetry: retry,
    onUndo: undoes ? undo : undefined,
    onLookAgain: lookAgain,
    onBack: back,
    onKeys: screen.toggleKeys,
  });

  let unread;
  if (record.isError && !refused) {
    unread = {text: t('screeningRead', 'recordNotLoaded'), focus: true, onRetry: () => void record.refetch()};
  } else if (records.data === undefined && records.isError) {
    unread = {text: t('screeningHome', 'loadError'), focus: true, onRetry: () => void records.refetch()};
  }

  const settles = read && mode?.is === 'settle' ? <SettleAnswers read={read} /> : null;
  let line: ReactNode = lastShown && (
    <LastRecord
      record={lastShown.name}
      answer={lastShown.answer}
      onLookAgain={lookAgain}
      onUndo={lastShown.undo ? undo : undefined}
    />
  );
  if (settles) line = settles;
  else if (read && row && mode?.is === 'read_only') {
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
        {mode.sentence && <p className="line-clamp-2 leading-5">{mode.sentence}</p>}
        {canUndoThis && (
          <Button type="button" variant="ghost" size="xs" className="shrink-0" onKeyDown={refuseHeldEnter} onClick={undo}>
            {t('screeningRead', 'undo')}
          </Button>
        )}
      </div>
    );
  }

  const takesAnswer = mode !== null && offered?.length !== 0;
  return (
    <RecordFrame
      screen={screen}
      read={read}
      unread={unread}
      turn={turn}
      note={takesAnswer && id ? {id, text: note, closed: saving} : undefined}
      bar={{
        answers: takesAnswer ? {onAnswer: give, offered, keep, unsaved: saving ? undefined : unsaved} : undefined,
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
      decidesOn={settles}
      line={line}
    >
      {read && mode?.is === 'settle' && <SettleNotes read={read} />}
    </RecordFrame>
  );
}
