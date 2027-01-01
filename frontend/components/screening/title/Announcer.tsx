/**
 * The one live region of the Screening screens. The tab mounts it once, above every view and
 * loading branch: an answer can be stored, refused or undone after its screen is gone. It hears the
 * queues of both phases itself, because a render may miss a notice. The focus reads the record that
 * opens, so this says only what became of another one, and
 * what a key does that nothing else says (`announce`).
 */
import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';

import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {t} from '@/lib/copy';
import {onAnnounced} from '@/lib/screening/announce';
import type {AnswerQueue} from '@/lib/screening/answerQueueTypes';
import {noticeText} from '@/lib/screening/notices';

import {goneText, useRecordGone} from './RecordGone';

export function Announcer({projectId}: {projectId: string}) {
  const titles = useAnswerQueue(projectId, 'title_abstract');
  const texts = useAnswerQueue(projectId, 'full_text');
  const gone = useRecordGone();

  return createPortal(
    // Not atomic: the list that could not be read stands beside a refusal, and neither is read twice.
    <div role="status" aria-atomic="false" className="sr-only">
      <LastNotice queue={titles.queue} />
      <LastNotice queue={texts.queue} />
      <LastSaid />
      {gone && !gone.why && <p>{goneText(gone)}</p>}
      {(titles.state.listStale || texts.state.listStale) && <p>{t('screeningRead', 'listNotRead')}</p>}
    </div>,
    document.body,
  );
}

/** One for each queue: two answers may be stored at the same moment. */
function LastNotice({queue}: {queue: AnswerQueue}) {
  const [said, setSaid] = useState({id: 0, text: ''});

  useEffect(() => {
    let heard = queue.snapshot().notice;
    return queue.subscribe(() => {
      const {notice} = queue.snapshot();
      if (notice === heard) return;
      heard = notice;
      if (notice) setSaid(({id}) => ({id: id + 1, text: noticeText(notice)}));
    });
  }, [queue]);

  return said.text && <p key={said.id}>{said.text}</p>;
}

/** What a key did that answers nothing: the places of a criterion's words, a term that was added. */
function LastSaid() {
  const [said, setSaid] = useState({id: 0, text: ''});
  useEffect(() => onAnnounced((text) => setSaid(({id}) => ({id: id + 1, text}))), []);
  return said.text && <p key={said.id}>{said.text}</p>;
}
