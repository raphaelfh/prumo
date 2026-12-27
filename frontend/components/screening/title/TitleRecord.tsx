/**
 * The reading screen of title/abstract. Without a record in the address it is the queue: the queue
 * (`useAnswerQueue`) says which record is open and what became of the last ones. With one it is that
 * record (`OpenedRecord`), and `view` is where its Back goes. `RecordFrame` draws both.
 */
import {useEffect, useRef, useState} from 'react';

import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {t} from '@/lib/copy';
import {noticeText} from '@/lib/screening/notices';
import type {ScreeningPlace} from '@/lib/screening/place';

import type {Answer} from './AnswerMark';
import {LastRecord} from './LastRecord';
import {OpenedRecord} from './OpenedRecord';
import {RecordFrame, useRecordScreen, type RecordScreenProps} from './RecordFrame';
import {RECORD_GONE, useRecordGone} from './RecordGone';

type TitleRecordProps = RecordScreenProps & Pick<ScreeningPlace, 'view' | 'record'>;

export function TitleRecord({view, record, ...props}: TitleRecordProps) {
  return record === null ? <QueueRecord {...props} /> : <OpenedRecord key={record} articleId={record} view={view} {...props} />;
}

function QueueRecord(props: RecordScreenProps) {
  const screen = useRecordScreen(props);
  const {queue, state, records, go, lastShown} = screen;
  const {open, turn, failed, notice, notes} = state;
  const note = (open && notes[open.id]) ?? '';
  const record = useQueueRecord(state);
  const read = open && record.data?.id === open.id ? record.data : null;

  // `read` stays, so that its Back returns to the queue.
  const lookAgain = (articleId: string) => go('title_abstract', {read: '1', article: articleId});
  const goHome = () => go('title_abstract');
  useSetHeaderBack({label: t('navigation', 'tabTitleAbstract'), onBack: goHome});

  const gone = useRecordGone();
  // The home says that nothing is left. The empty queue is no place to come back to.
  const done = state.loaded && open === null;
  const leaveDone = useRef(goHome);
  useEffect(() => {
    leaveDone.current = () => go('title_abstract', {}, {replace: true, state: gone ? RECORD_GONE : undefined});
  });
  useEffect(() => {
    if (done) leaveDone.current();
  }, [done]);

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

  const {give, waits} = useAnswerKeys({
    // Nothing is answered while an undo or a Retry is about to open another record.
    subject: read !== null && !state.leaving ? turn : null,
    openView: screen.openView,
    onAnswer: (decision) => {
      if (open) queue.answer(open.id, {decision, note, aiSuggestionId: read?.ai_suggestion?.id});
    },
    onRetry: retry,
    onUndo: undo,
    onNext: () => queue.step(1),
    onPrevious: () => queue.step(-1),
    onLookAgain: lastShown ? () => lookAgain(lastShown.articleId) : undefined,
    onBack: goHome,
    onKeys: screen.toggleKeys,
  });

  let unread;
  if (open !== null && record.isError) {
    unread = {text: t('screeningRead', 'recordNotLoaded'), focus: true, onRetry: () => void record.refetch()};
  } else if (!state.loaded && records.isError) {
    unread = {text: t('screeningHome', 'loadError'), onRetry: () => void records.refetch()};
  }

  return (
    <RecordFrame
      screen={screen}
      read={read}
      unread={unread}
      turn={turn}
      note={open ? {id: open.id, text: note, closed: state.leaving, onTyping: queue.hold} : undefined}
      bar={{
        answers: {onAnswer: give, unsaved: here ? (failed.decision as Answer) : undefined},
        refusal,
        waits,
        saving: state.saving,
      }}
      notSaved={failed ? {record: here ? undefined : failed.record.name, error: failed.error, onRetry: retry} : undefined}
      line={
        lastShown && (
          <LastRecord
            record={lastShown.name}
            answer={lastShown.answer}
            onLookAgain={() => lookAgain(lastShown.articleId)}
            onUndo={lastShown.undo ? undo : undefined}
          />
        )
      }
    />
  );
}
