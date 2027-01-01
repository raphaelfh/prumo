/**
 * The last record in the answer bar, with its AI match once the server gives it. The result is asked
 * for only here, while the bar shows the record and its answer is stored: nothing waits for it, and
 * without one the words end after the answer. The one of the newest answer is also said, once.
 * While a random check is open, how far that is stands in the place of the match, also before the first answer.
 */
import {useEffect} from 'react';

import {useAiResults} from '@/hooks/screening/useScreeningAi';
import {resultText, unfitText} from '@/lib/screening/aiView';
import {announce} from '@/lib/screening/announce';
import type {AnswerNotice} from '@/lib/screening/answerQueueTypes';

import type {ScreeningConfigRead} from '@/services/screeningService';

import {CheckLine} from '../ai/CheckLine';
import {LastRecord} from './LastRecord';
import type {lastAnswered} from './RecordFrame';

/** The answers whose match was said. */
const told = new WeakSet<AnswerNotice>();

interface LastInBarProps {
  projectId: string;
  config: ScreeningConfigRead;
  isChecking: boolean;
  last: ReturnType<typeof lastAnswered>;
  /** The AI reads this phase, and its results may be for this person. */
  hasMatch: boolean;
  notice: AnswerNotice | null;
  /** Full text: with the reason. */
  hasReason: boolean;
  onLookAgain?: () => void;
  onUndo?: () => void;
}

export function LastInBar({projectId, config, isChecking, last, hasMatch, notice, hasReason, onLookAgain, onUndo}: LastInBarProps) {
  const stored = last?.stored ?? null;
  const result = useAiResults(projectId, stored ? [stored] : [], hasMatch).get(stored?.id ?? '');
  const match = (result?.state === 'shown' ? result.match : null) ?? null;
  const why = match === null ? null : unfitText(result?.unfit);

  const text = match === null || !last ? null : resultText(last.name, match, why);
  const isNewest = notice?.kind === 'saved' && notice.record.id === stored?.id;
  useEffect(() => {
    if (text === null || !isNewest || !notice || told.has(notice)) return;
    told.add(notice);
    announce(text);
  }, [text, isNewest, notice]);

  const beside = isChecking ? <CheckLine projectId={projectId} config={config} isShort /> : undefined;
  if (!last) return beside;
  return (
    <LastRecord
      record={last.name}
      answer={last.answer}
      settled={last.settled}
      reason={hasReason ? last.reason : undefined}
      ai={hasMatch ? {match, why} : undefined}
      beside={beside}
      onLookAgain={onLookAgain}
      onUndo={onUndo}
    />
  );
}
