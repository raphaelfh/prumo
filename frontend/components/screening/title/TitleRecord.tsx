/**
 * The reading screen of a phase. Without a record in the address it is the queue: the queue
 * (`useAnswerQueue`) says which record is open and what became of the last ones. With one it is that
 * record (`OpenedRecord`), and `view` is where its Back goes. `RecordFrame` draws both.
 *
 * At full text an Exclude takes its reason with it, a record without a PDF takes only Not retrieved,
 * and `J` skips: at the end the first one skipped is back.
 */
import {useEffect, useRef, useState} from 'react';

import {ArticleFileUploadDialogNew} from '@/components/articles/ArticleFileUploadDialogNew';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useArticleFilesQuery} from '@/hooks/extraction/useArticleFilesQuery';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {t} from '@/lib/copy';
import {noticeText} from '@/lib/screening/notices';
import type {ScreeningPlace} from '@/lib/screening/place';
import {atFullText, hasMainPdf} from '@/lib/screening/recordMode';
import {listedReasons} from '@/lib/screening/reasons';

import type {Answer} from './AnswerMark';
import {LastRecord, YourAnswer} from './LastRecord';
import {OpenedRecord} from './OpenedRecord';
import {RecordFrame, useRecordScreen, type RecordScreenProps} from './RecordFrame';
import {RECORD_GONE, useRecordGone} from './RecordGone';

type TitleRecordProps = RecordScreenProps & Pick<ScreeningPlace, 'view' | 'record'>;

export function TitleRecord({view, record, ...props}: TitleRecordProps) {
  // Each phase has its own queue, failure and turn.
  return record === null ? <QueueRecord key={props.phase} {...props} /> : <OpenedRecord key={record} articleId={record} view={view} {...props} />;
}

function QueueRecord(props: RecordScreenProps) {
  const {projectId, config} = props;
  const screen = useRecordScreen(props);
  const {phase, queue, state, records, go, lastShown, headingRef} = screen;
  const isFullText = phase === 'full_text';
  const {open, turn, failed, notice, notes} = state;
  const note = (open && notes[open.id]) ?? '';
  const record = useQueueRecord(state);
  const read = open && record.data?.id === open.id ? record.data : null;

  // `read` stays, so that its Back returns to the queue.
  const lookAgain = (articleId: string) => go(phase, {read: '1', article: articleId});
  const goHome = () => go(phase);
  const home = isFullText ? t('screeningLists', 'fullText') : t('navigation', 'tabTitleAbstract');
  useSetHeaderBack({label: home, onBack: goHome});

  const gone = useRecordGone();
  const done = state.loaded && open === null;
  // The home of title/abstract says that nothing is left; the one of full text does not yet, so this screen does.
  // The empty queue is no place to come back to.
  const leaves = done && !isFullText;
  const leaveDone = useRef(goHome);
  useEffect(() => {
    leaveDone.current = () => go(phase, {}, {replace: true, state: gone ? RECORD_GONE : undefined});
  });
  useEffect(() => {
    if (leaves) leaveDone.current();
  }, [leaves]);

  // A record that was not there led here: said until the next step.
  const [arrived] = useState({notice, turn});
  let refusal = notice?.kind === 'refused' || notice?.kind === 'gone' ? noticeText(notice) : null;
  if (gone && notice === arrived.notice && turn === arrived.turn) refusal = t('screeningRead', 'recordGone');

  const undo = () => void queue.undo();
  const here = failed !== null && failed.kind === 'answer' && failed.record.id === open?.id;
  let retry: (() => void) | undefined;
  if (failed?.retry) retry = () => void queue.retry();
  // A changed answer is given again on its own page.
  else if (failed && failed.kind !== 'answer') retry = () => lookAgain(failed.record.articleId);

  const articleId = open?.articleId;
  const files = useArticleFilesQuery(isFullText ? articleId : null);
  const isOpenRow = (row: {article_id: string}) => row.article_id === articleId;
  const hasPdf = hasMainPdf(files.data, records.data?.rows.find(isOpenRow) ?? {has_pdf: false});
  const titles = useScreeningRecords(projectId, 'title_abstract', true);
  const titleAnswer = (titles.data?.rows.find(isOpenRow)?.my_decision ?? null) as Answer | null;

  // Its own article: another record may open under the dialog.
  const [upload, setUpload] = useState<{articleId: string; isOpen: boolean; isAdded: boolean} | null>(null);
  const addPdfRef = useRef<HTMLButtonElement>(null);

  /** The turn at which a reason was refused because of the answers being saved. */
  const [refusedAt, setRefusedAt] = useState<number | null>(null);

  const {give, waits, asked, pick, cancel, askRef} = useAnswerKeys({
    // Nothing is answered while an undo or a Retry is about to open another record.
    subject: read !== null && !state.leaving ? turn : null,
    openView: screen.openView,
    offered: isFullText ? atFullText(hasPdf) : undefined,
    reasons: isFullText ? listedReasons(read?.exclusion_reasons ?? [], []) : undefined,
    refusal,
    onAnswer: (decision, exclusionReason) => {
      if (!open) return false;
      const isTaken = queue.answer(open.id, {decision, exclusionReason, note, aiSuggestionId: read?.ai_suggestion?.id});
      if (!isTaken) setRefusedAt(turn);
      return isTaken;
    },
    // Another view that is open makes room for the question, as Esc does.
    onAsk: () => {
      if (screen.openView !== null) screen.panel.close();
    },
    onRetry: retry,
    onUndo: undo,
    onNext: () => (isFullText ? queue.skip() : queue.step(1)),
    onPrevious: () => queue.step(-1),
    onLookAgain: lastShown ? () => lookAgain(lastShown.articleId) : undefined,
    onBack: goHome,
    onKeys: screen.toggleKeys,
    scrollBox: isFullText ? screen.scrollBox : undefined,
  });

  let unread;
  if (open !== null && record.isError) {
    unread = {text: t('screeningRead', 'recordNotLoaded'), focus: true, onRetry: () => void record.refetch()};
  } else if (!state.loaded && records.isError) {
    unread = {text: t('screeningHome', 'loadError'), onRetry: () => void records.refetch()};
  }

  return (
    <>
      <RecordFrame
        screen={screen}
        read={read}
        unread={unread}
        turn={turn}
        ended={done && isFullText ? t('screeningRead', 'nothingLeft') : undefined}
        fullText={isFullText ? {hasPdf, titleAnswer} : undefined}
        question={
          isFullText
            ? {asked, isRefused: state.saving && refusedAt === turn, onPick: pick, onCancel: cancel}
            : undefined
        }
        note={open ? {id: open.id, text: note, closed: state.leaving, onTyping: queue.hold} : undefined}
        bar={{
          answers:
            done && isFullText
              ? undefined
              : {
                  onAnswer: give,
                  offered: isFullText ? atFullText(hasPdf) : undefined,
                  unsaved: here ? (failed.decision as Answer) : undefined,
                  onAddPdf:
                    isFullText && !hasPdf && articleId && config.can_review
                      ? () => setUpload({articleId, isOpen: true, isAdded: false})
                      : undefined,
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
          lastShown && (
            <LastRecord
              record={lastShown.name}
              answer={lastShown.answer}
              reason={isFullText ? lastShown.reason : undefined}
              onLookAgain={() => lookAgain(lastShown.articleId)}
              onUndo={lastShown.undo ? undo : undefined}
            />
          )
        }
      />
      {upload && (
        <ArticleFileUploadDialogNew
          open={upload.isOpen}
          onOpenChange={(isOpen) => setUpload({...upload, isOpen})}
          articleId={upload.articleId}
          projectId={projectId}
          onFileUploaded={() => setUpload({...upload, isOpen: false, isAdded: true})}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const back = upload.isAdded ? null : addPdfRef.current;
            (back ?? headingRef.current)?.focus();
          }}
        />
      )}
    </>
  );
}
