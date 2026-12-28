/**
 * The icon and hue of an answer, in the answer bar, the lists and the last record. Not retrieved,
 * of full text, is neutral. It is silent: the word always stands beside it.
 */
import {Check, FileX, QuestionMark, X} from 'lucide-react';
import {cn} from '@/lib/utils';
import type {ScreeningDecisionCreate} from '@/services/screeningService';

export type Answer = ScreeningDecisionCreate['decision'];

const MARKS = {
  exclude: {Icon: X, hue: 'text-answer-exclude'},
  maybe: {Icon: QuestionMark, hue: 'text-answer-maybe'},
  include: {Icon: Check, hue: 'text-answer-include'},
  not_retrieved: {Icon: FileX, hue: 'text-muted-foreground'},
} as const;

export function AnswerMark({answer}: {answer: Answer}) {
  const {Icon, hue} = MARKS[answer];
  return <Icon aria-hidden="true" strokeWidth={2} className={cn('h-4 w-4 shrink-0', hue)} />;
}
