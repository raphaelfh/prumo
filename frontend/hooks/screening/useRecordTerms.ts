/** The key terms of the open record as its screen uses them: what is underlined, and the switch for it. */
import {useAuth} from '@/contexts/AuthContext';
import {useKeyTerms} from '@/hooks/screening/useKeyTerms';
import {abstractTexts} from '@/lib/screening/abstract';
import {termsInRecord} from '@/lib/screening/termMarks';
import {toggleMarks, useMarksShown} from '@/lib/screening/termSettings';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

interface RecordTermsOptions {
  projectId: string;
  /** Null until its text is there. */
  read: ScreeningAssignmentRead | null;
  /** The next records of the queue, whose terms are read ahead. */
  ahead?: readonly {id: string}[];
}

export function useRecordTerms({projectId, read, ahead}: RecordTermsOptions) {
  const {user} = useAuth();
  const userId = user?.id ?? '';
  const shown = useMarksShown(userId);
  const {data} = useKeyTerms(projectId, read, ahead);
  const found =
    read && data ? termsInRecord([read.article.title, ...abstractTexts(read.article.abstract)], data) : null;
  return {
    drawn: found && {marks: found.marks, shown, lit: null},
    toggleMarks: () => toggleMarks(userId),
  };
}

export type RecordTerms = ReturnType<typeof useRecordTerms>;
