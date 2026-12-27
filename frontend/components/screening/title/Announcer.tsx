/**
 * The one live region of the title/abstract screens. The tab mounts it once, above every view and
 * loading branch: an answer can be stored, refused or undone after its screen is gone. It hears the
 * queue itself, because a render may miss a notice. The focus reads the record that opens, so this
 * says only what became of another one.
 */
import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';

import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {t} from '@/lib/copy';
import {noticeText} from '@/lib/screening/notices';

import {useRecordGone} from './RecordGone';

export function Announcer({projectId}: {projectId: string}) {
  const {queue, state} = useAnswerQueue(projectId);
  const gone = useRecordGone();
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

  return createPortal(
    // Not atomic: the list that could not be read stands beside a refusal, and neither is read twice.
    <div role="status" aria-atomic="false" className="sr-only">
      {said.text && <p key={said.id}>{said.text}</p>}
      {gone && <p>{t('screeningRead', 'recordGone')}</p>}
      {state.listStale && <p>{t('screeningRead', 'listNotRead')}</p>}
    </div>,
    document.body,
  );
}
