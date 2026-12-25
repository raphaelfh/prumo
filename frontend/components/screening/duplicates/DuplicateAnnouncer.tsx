/**
 * The duplicate screen's one live region. It is mounted above every loading, error and
 * empty branch and is empty at first, because a region added with its text is not read.
 * It says how a check ended by itself; what an answer, Undo or Restore did is handed in
 * as `announcement`, a new object for every news, so the same text is read twice.
 * It stands outside the page, which is inert while a side panel view covers it.
 */
import {useState} from 'react';
import {createPortal} from 'react-dom';

import type {DuplicateCheck} from '@/hooks/screening/useDuplicates';
import {t} from '@/lib/copy';
import {checkEnded, checkOnItsWay} from '@/lib/duplicates/check';
import type {DuplicateStatusRead} from '@/services/duplicateGroupsService';

export interface Announcement {
  text: string;
}

type Check = Pick<DuplicateCheck, 'status' | 'requestFailed' | 'stopped'>;

function endNews({check, groups}: DuplicateStatusRead): string {
  if (check.status === 'failed') return t('duplicates', 'checkFailed');
  if (groups === 0) return t('duplicates', 'newsCheckDoneNone');
  if (groups === 1) return t('duplicates', 'newsCheckDoneOne');
  return t('duplicates', 'newsCheckDone').replace('{{n}}', String(groups));
}

/** What became true between two renders, if anything did. */
function newsBetween(before: Check & {announcement?: Announcement | null}, now: Check, announcement?: Announcement | null) {
  if (announcement && announcement !== before.announcement) return announcement.text;
  if (now.stopped && !before.stopped) return t('duplicates', 'checkUnreachable');
  if (now.requestFailed && !before.requestFailed) return t('duplicates', 'checkFailed');
  const [was, is] = [before.status?.check, now.status?.check];
  if (was && is && now.status && !checkOnItsWay(is) && checkEnded(was, is)) return endNews(now.status);
  return null;
}

export function DuplicateAnnouncer({check, announcement}: {check: Check; announcement?: Announcement | null}) {
  const {status, requestFailed, stopped} = check;
  const now = {status, requestFailed, stopped, announcement};
  const [heard, setHeard] = useState({...now, said: {id: 0, text: ''}});
  if (
    status !== heard.status ||
    requestFailed !== heard.requestFailed ||
    stopped !== heard.stopped ||
    announcement !== heard.announcement
  ) {
    const text = newsBetween(heard, now, announcement);
    setHeard({...now, said: text === null ? heard.said : {id: heard.said.id + 1, text}});
  }
  return createPortal(
    <div role="status" className="sr-only">
      {heard.said.text && <span key={heard.said.id}>{heard.said.text}</span>}
    </div>,
    document.body,
  );
}
