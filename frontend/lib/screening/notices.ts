/**
 * What became of an answer, in words: the live region, the answer bar and the sign-out question
 * say the same. Each names the record it is about, which is not the open one.
 */
import {t} from '@/lib/copy';
import type {AnswerNotice} from '@/lib/screening/answerQueue';
import {answerErrorMessage} from '@/lib/screening/errors';

const ANSWERS = {
  include: 'decisionInclude',
  exclude: 'decisionExclude',
  maybe: 'decisionMaybe',
  not_retrieved: 'decisionNotRetrieved',
} as const;

const TEXT = {
  saved: 'saidSaved',
  not_saved: 'saidNotSaved',
  refused: 'saidRefused',
  undone: 'saidUndone',
  gone: 'saidGone',
} as const;

export function noticeText(notice: AnswerNotice): string {
  return t('screeningRead', TEXT[notice.kind])
    .replace('{{record}}', () => notice.record.name)
    .replace('{{answer}}', () => (notice.kind === 'saved' ? t('screening', ANSWERS[notice.decision]) : ''))
    .replace('{{reason}}', () => ('error' in notice ? answerErrorMessage(notice.error) : ''));
}
