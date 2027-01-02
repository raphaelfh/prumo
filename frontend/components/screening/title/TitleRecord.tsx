/**
 * The reading screen of a phase. Without a record in the address it is the queue: the queue
 * (`useAnswerQueue`) says which record is open and what became of the last ones. With one it is that
 * record (`OpenedRecord`), and `view` is where its Back goes. `RecordFrame` draws both.
 *
 * At full text an Exclude takes its reason with it, a record without a PDF takes only Not retrieved,
 * and `J` skips: at the end the first one skipped is back.
 */
import {useEffect, useState} from 'react';

import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {useRecordAi} from '@/hooks/screening/useRecordAi';
import {useAiCheck} from '@/hooks/screening/useAiCheck';
import {useAiOrder} from '@/hooks/screening/useScreeningAi';
import {useRecordTerms} from '@/hooks/screening/useRecordTerms';
import {useOwnRedirect} from '@/hooks/useOwnRedirect';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import {noticeText} from '@/lib/screening/notices';
import type {ScreeningPlace} from '@/lib/screening/place';
import {atFullText} from '@/lib/screening/recordMode';
import {listedReasons} from '@/lib/screening/reasons';

import {useFullText} from '../fulltext/useFullText';
import type {Answer} from './AnswerMark';
import {LastInBar} from './LastInBar';
import {YourAnswer} from './LastRecord';
import {OpenedRecord} from './OpenedRecord';
import {RecordFrame, useRecordScreen, type RecordScreenProps} from './RecordFrame';
import {goneText, useRecordGone} from './RecordGone';
import {useLeavesIncluded} from './useLeavesIncluded';

type TitleRecordProps = RecordScreenProps & Pick<ScreeningPlace, 'view' | 'record' | 'show'>;

export function TitleRecord({view, record, show, ...props}: TitleRecordProps) {
  // Each phase has its own queue, failure and turn, and an article may have a record in both.
  if (record === null) return <QueueRecord key={props.phase} {...props} />;
  return <OpenedRecord key={`${props.phase}:${record}`} articleId={record} view={view} show={show} {...props} />;
}

function QueueRecord(props: RecordScreenProps) {
  const {projectId, config} = props;
  const screen = useRecordScreen(props);
  const {phase, queue, state, records, go, lastShown, headingRef} = screen;
  const isFullText = phase === 'full_text';
  const {open, turn, failed, notice, notes} = state;
  const note = (open && notes[open.id]) ?? '';
  const record = useQueueRecord(state);
  const order = useAiOrder(projectId, screen.isFirst);
  const check = useAiCheck(projectId, config, screen.isChecking);
  const isOrderLoading = order.isLoading || check.isLoading;
  // Under AI first the first record is the one by match, and in a random check the first that was drawn. From
  // then on nothing here waits for an order.
  const [isInOrder, setIsInOrder] = useState(!isOrderLoading);
  if (!isInOrder && !isOrderLoading) setIsInOrder(true);
  const read = isInOrder && open && record.data?.id === open.id ? record.data : null;
  const isRead = read !== null;
  useEffect(() => {
    if (isRead) queue.shown();
  }, [isRead, turn, queue]);
  const terms = useRecordTerms({projectId, criteria: screen.criteria, read, ahead: state.ahead});
  const ai = useRecordAi({projectId, config, hasMatch: screen.hasMatch, read, terms, criteria: screen.criteriaPlace, headingRef});

  // `read` stays, so that its Back returns to the queue.
  const lookAgain = (articleId: string) => go(phase, {read: '1', article: articleId});
  const goHome = () => go(phase);
  const home = isFullText ? t('screeningLists', 'fullText') : t('navigation', 'tabTitleAbstract');
  useSetHeaderBack({label: home, onBack: goHome});

  const gone = useRecordGone();
  /** As this screen opened. */
  const [arrived] = useState({notice, turn, open});
  // The list says that nothing is left. The empty queue is no place to come back to. After a record
  // was open here that is known at once. Before, the list may be an older one: its read, on its way
  // since this screen opened, is waited for.
  const hadRecord = arrived.open !== null || turn !== arrived.turn;
  const isListRead = records.isSuccess && records.fetchStatus === 'idle';
  const leaves = state.loaded && open === null && (hadRecord || isListRead);
  useOwnRedirect(leaves, () => go(phase, {}, {replace: true, state: gone}));

  // A record that was not there led here: said until the next step.
  let refusal = notice?.kind === 'refused' || notice?.kind === 'gone' ? noticeText(notice) : null;
  if (gone && notice === arrived.notice && turn === arrived.turn) refusal = goneText(gone);

  const {ask: askToLeave, question: leaveQuestion} = useLeavesIncluded(state);
  const undo = () =>
    void askToLeave(
      records.data?.rows.find((row) => row.article_id === lastShown?.articleId),
      'undo',
      () => void queue.undo(),
    );
  const here = failed !== null && failed.kind === 'answer' && failed.record.id === open?.id;
  let retry: (() => void) | undefined;
  if (failed?.retry) retry = () => void queue.retry();
  // A changed answer is given again on its own page.
  else if (failed && failed.kind !== 'answer') retry = () => lookAgain(failed.record.articleId);

  /** A change or a ruling of another record is not saved: no answer is taken before it is. */
  const isBlocked = failed !== null && !here;
  const articleId = open?.articleId;
  const {hasPdf, titleAnswer, onAddPdf, addPdfRef, dialog} = useFullText({
    projectId,
    isFullText,
    articleId,
    rows: records.data?.rows,
    canAdd: config.can_review,
    headingRef,
  });

  /** The turn at which a reason was refused because of the answers being saved. */
  const [refusedAt, setRefusedAt] = useState<number | null>(null);

  const {give, waits, asked, pick, cancel, askRef} = useAnswerKeys({
    // Nothing is answered while an undo or a Retry is about to open another record.
    subject: read !== null && !state.leaving ? turn : null,
    openView: screen.openView,
    offered: isFullText ? atFullText(hasPdf) : undefined,
    reasons: isFullText ? listedReasons(read?.exclusion_reasons ?? [], []) : undefined,
    refusal,
    isBlocked,
    onAnswer: (decision, exclusionReason) => {
      if (!open) return false;
      const isTaken = queue.answer(open.id, {decision, exclusionReason, note});
      if (!isTaken) setRefusedAt(turn);
      return isTaken;
    },
    // Another view that is open makes room for the question, as Esc does.
    onAsk: () => {
      if (screen.openView !== null) screen.panel.close();
    },
    onRetry: retry,
    // What the line names is what Undo takes back, and a settlement is corrected by a new one.
    onUndo: lastShown?.settled ? undefined : undo,
    onNext: () => (isFullText ? queue.skip() : queue.step(1)),
    onPrevious: () => queue.step(-1),
    onLookAgain: lastShown ? () => lookAgain(lastShown.articleId) : undefined,
    onBack: screen.closeSheet ?? goHome,
    onCriterion: ai.onCriterion,
    onShowNow: ai.onShowNow,
    onMarks: terms.toggleMarks,
    onKeys: screen.toggleKeys,
    onTerms: screen.toggleTerms,
    onLine: screen.openAtLine,
    scrollBox: isFullText ? screen.scrollBox : undefined,
  });

  let noOrder;
  if (order.isMissing) noOrder = {text: t('screeningAi', 'orderFailed'), onRetry: order.refetch};
  else if (check.isMissing) noOrder = {text: t('screeningCheck', 'orderFailed'), onRetry: check.refetch};
  let unread;
  if (isInOrder && open !== null && record.isError) {
    unread = {text: t('screeningRead', 'recordNotLoaded'), focus: true, onRetry: () => void record.refetch()};
  } else if (open === null && !leaves && records.isError) {
    unread = {text: t('screeningHome', 'loadError'), isList: true, onRetry: () => void records.refetch()};
  }

  return (
    <>
      <RecordFrame
        screen={screen}
        read={read}
        unread={unread}
        noOrder={noOrder}
        turn={turn}
        terms={terms}
        ai={ai}
        left={fill(t('screeningHome', 'left'), {n: count(state.left)})}
        fullText={isFullText ? {hasPdf, titleAnswer} : undefined}
        question={
          isFullText
            ? {asked, isRefused: state.saving && refusedAt === turn, onPick: pick, onCancel: cancel}
            : undefined
        }
        note={open ? {id: open.id, text: note, closed: state.leaving, onTyping: queue.hold} : undefined}
        bar={{
          answers: {
            onAnswer: give,
            offered: isFullText ? atFullText(hasPdf) : undefined,
            unsaved: here ? (failed.decision as Answer) : undefined,
            onAddPdf,
            addPdfRef,
          },
          askRef,
          onSkip: isFullText && state.ahead.length > 0 && open ? queue.skip : undefined,
          refusal,
          waits,
          saving: state.saving,
        }}
        notSaved={failed ? {record: here ? undefined : failed.record.name, error: failed.error, onRetry: retry} : undefined}
        decidesOn={
          here && failed.exclusionReason ? (
            <YourAnswer answer={failed.decision as Answer} reason={failed.exclusionReason} />
          ) : undefined
        }
        line={
          (lastShown || screen.isChecking) && (
            <LastInBar
              projectId={projectId}
              config={config}
              isChecking={screen.isChecking}
              last={lastShown}
              hasMatch={screen.hasMatch}
              notice={state.notice}
              hasReason={isFullText}
              onLookAgain={lastShown ? () => lookAgain(lastShown.articleId) : undefined}
              onUndo={lastShown?.undo ? undo : undefined}
            />
          )
        }
      />
      {dialog}
      {leaveQuestion}
    </>
  );
}
